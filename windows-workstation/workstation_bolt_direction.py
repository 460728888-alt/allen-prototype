"""Adapt the final Chronos-Bolt encoder block to five-session A-share direction."""
import os
os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG",":4096:8")

import hashlib
import time
from pathlib import Path

import numpy as np
import torch
from chronos.chronos_bolt import ChronosBoltModelForForecasting
from torch import nn
from torch.nn import functional as F

from workstation_data import CHRONOS_REVISION, ROOT
from workstation_direction_study import nonflat
from workstation_early_history import sha


VERSION="chronos-bolt-direction-v1"
PROTOCOL=dict(contexts=[64,192],seeds=[1589,4327],steps=800,datesPerStep=8,stocksPerDate=32,
              lookbackDates=1250,halfLife=504,minDates=370,threshold=.5,horizon=5,
              encoderRate=.000025,headRate=.0006,weightDecay=.025,blend=.3,maxChange=.12,
              trainable="last encoder block, final encoder norm, market and relative direction heads",
              control="calendar-breadth-bag-v1",firstTestDate="2025-01-01",revision=CHRONOS_REVISION,
              releaseRevision="6904c2c38d12fb281d38cbf589c9171bfc050066",
              weights="75068728d376d2bec670379eeef4bfb4d24c0cfe24d957451f8d19b447030a32",
              configGitBlob="d57acc2ef40d0a0d71be5ecdeeec067256b59cc8")


def checkpoint():
    path=ROOT/"runtime/huggingface/hub/models--amazon--chronos-bolt-tiny/snapshots"/CHRONOS_REVISION
    cfg=(path/"config.json").read_bytes()
    if sha(path/"model.safetensors")!=PROTOCOL["weights"] or hashlib.sha1(b"blob "+str(len(cfg)).encode()+b"\0"+cfg).hexdigest()!=PROTOCOL["configGitBlob"]:
        raise ValueError("Local weights or configuration differ from the 2024 release")
    return path


class Adapted(nn.Module):
    def __init__(self,path):
        super().__init__()
        self.bolt=ChronosBoltModelForForecasting.from_pretrained(str(path),local_files_only=True,use_safetensors=True).eval()
        self.bolt.requires_grad_(False)
        self.bolt.encoder.block[-1].requires_grad_(True)
        self.bolt.encoder.final_layer_norm.requires_grad_(True)
        h=self.bolt.config.d_model
        self.market=nn.Sequential(nn.LayerNorm(h),nn.Linear(h,32),nn.SiLU(),nn.Linear(32,1))
        self.stock=nn.Sequential(nn.LayerNorm(2*h),nn.Linear(2*h,48),nn.SiLU(),nn.Linear(48,1))

    def forward(self,m,x):
        dates,stocks,length=x.shape
        inputs=torch.cat((m,x.reshape(-1,length)),dim=0)
        hidden=self.bolt.encode(inputs)[0][:,-1]
        states=hidden[:dates]
        equities=hidden[dates:].reshape(dates,stocks,-1)
        logits=self.stock(torch.cat((equities,states[:,None,:].expand_as(equities)),dim=-1)).squeeze(-1)
        return self.market(states).flatten(),logits


class History:
    def __init__(self,days,sessions,size):
        self.days={d.origin:d for d in days}
        self.index={s:i for i,s in enumerate(sessions)}
        max_context=max(PROTOCOL["contexts"])
        prices=np.full((len(sessions)+max_context,size),np.nan,dtype=np.float32)
        broad=np.full(len(prices),np.nan,dtype=np.float32)
        start=np.zeros_like(prices,dtype=np.int32)
        market_start=np.zeros(len(prices),dtype=np.int32)
        self.offset=max_context
        for day in days:
            i=self.index[day.origin]+max_context
            prices[i,day.indices]=day.closes
            # Context stops at the most recent missing eligible close, including any price-vintage seam.
            start[i]=np.where(np.isfinite(prices[i-1]),start[i-1],i)
            market_start[i]=market_start[i-1] if np.isfinite(broad[i-1]) else i
            broad[i]=(broad[i-1] if np.isfinite(broad[i-1]) else 1.)*(1+np.median(day.equity[:,0]))
        self.prices=torch.as_tensor(prices,device="cuda")
        self.broad=torch.as_tensor(broad,device="cuda")
        self.starts=torch.as_tensor(start,device="cuda")
        self.market_starts=torch.as_tensor(market_start,device="cuda")

    def inputs(self,rows,stocks,length):
        ticks=rows[:,None]+torch.arange(1-length,1,device="cuda")[None,:]
        m=self.broad[ticks].masked_fill(ticks<self.market_starts[rows,None],float("nan"))
        x=self.prices[ticks[:,None,:],stocks[:,:,None]]
        first=self.starts[rows[:,None],stocks]
        return m,x.masked_fill(ticks[:,None,:]<first[:,:,None],float("nan"))

    def training_set(self,cutoff):
        rows=[d for d in self.days.values() if d.due and d.due<cutoff and nonflat(d).sum()>=20][-PROTOCOL["lookbackDates"]:]
        if len(rows)<PROTOCOL["minDates"] or rows[-1].due>=cutoff:
            raise ValueError("Not enough strictly settled training dates")
        valid=[nonflat(d) for d in rows]
        counts=np.array([ok.sum() for ok in valid],dtype=np.int64)
        labels=[(d.outcome[ok]>0).astype(np.float32) for d,ok in zip(rows,valid,strict=True)]
        def tensor(arr):
            return torch.as_tensor(arr,device="cuda")
        return dict(through=rows[-1].due,positions=tensor([self.index[d.origin]+self.offset for d in rows]),
                    starts=tensor(np.cumsum(counts)-counts),sizes=tensor(counts),
                    stocks=tensor(np.concatenate([d.indices[ok] for d,ok in zip(rows,valid,strict=True)])),
                    labels=tensor(np.concatenate(labels)),breadth=tensor(np.array([y.mean() for y in labels],dtype=np.float32)))


def fit_member(history,data,path,seed,length,deadline):
    rng=np.random.default_rng(seed)
    torch.manual_seed(seed)
    model=Adapted(path).to("cuda")
    encoder=[p for p in model.bolt.parameters() if p.requires_grad]
    opt=torch.optim.AdamW([dict(params=encoder,lr=PROTOCOL["encoderRate"]),
                           dict(params=[*model.stock.parameters(),*model.market.parameters()],lr=PROTOCOL["headRate"])],
                          weight_decay=PROTOCOL["weightDecay"])
    n=len(data["sizes"])
    weights=np.exp2((np.arange(n)+1-n)/PROTOCOL["halfLife"])
    width=PROTOCOL["datesPerStep"]
    picks=torch.as_tensor(rng.choice(n,size=(PROTOCOL["steps"],width),p=weights/weights.sum()),device="cuda")
    for i,idx in enumerate(picks):
        if i%8==0 and time.time()>=deadline-2:
            raise TimeoutError("Two-hour budget reached")
        ids=data["starts"][idx,None]+(torch.rand((width,PROTOCOL["stocksPerDate"]),device="cuda")*data["sizes"][idx,None]).long()
        m,x=history.inputs(data["positions"][idx],data["stocks"][ids],length)
        broad,raw=model(m,x)
        relative=raw-raw.mean(dim=1,keepdim=True)
        loss=F.binary_cross_entropy_with_logits(broad,data["breadth"][idx])
        loss+=F.binary_cross_entropy_with_logits(broad.detach()[:,None]+relative,data["labels"][ids])
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_([*encoder,*model.stock.parameters(),*model.market.parameters()],1.)
        opt.step()
    return model.eval()


@torch.inference_mode()
def prob(model,history,day,length):
    idx=torch.tensor([history.index[day.origin]+history.offset],device="cuda")
    stocks=torch.as_tensor(day.indices,device="cuda")
    pieces=[]
    # Center once over the whole origin, so the prediction is independent of inference batch size.
    for part in stocks.split(128):
        m,x=history.inputs(idx,part[None,:],length)
        broad,raw=model(m,x)
        pieces.append(raw[0])
    logits=torch.cat(pieces)
    p=(broad+logits-logits.mean()).sigmoid().cpu().numpy()
    if not np.isfinite(p).all():
        raise ValueError("Invalid adapted Chronos probabilities")
    return p
