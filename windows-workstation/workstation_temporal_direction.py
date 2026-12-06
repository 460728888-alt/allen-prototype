"""Short stock and market sequences for full-coverage five-session classification."""
import os
os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG",":4096:8")
from collections import deque

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from workstation_direction_study import nonflat
from workstation_forecasts import SEQUENCE_METHODS

WINDOW=16


class Network(nn.Module):
    def __init__(self, stock_width, market_width):
        super().__init__()
        def encoder(width):
            return nn.Sequential(nn.Conv1d(width,16,3),nn.GELU(),nn.Conv1d(16,12,3),nn.GELU())
        self.stocks=encoder(stock_width)
        self.market=encoder(market_width)
        self.broad=nn.Linear(24,1)
        self.relative=nn.Linear(24,1)
        self.direct=nn.Sequential(nn.Linear(48,24),nn.GELU(),nn.Linear(24,1))

    def forward(self, stock, market):
        def encode(model,x):
            seq=model(x.transpose(1,2).contiguous())
            return torch.cat((seq[:,:,-1],seq.mean(dim=2)),dim=1)
        a,b=encode(self.stocks,stock),encode(self.market,market)
        broad=self.broad(b)
        return torch.cat((broad,broad+self.relative(a),self.direct(torch.cat((a,b),dim=1))),dim=1)


class SequenceStudy:
    names=SEQUENCE_METHODS
    def __init__(self, days, context, sessions, size):
        torch.use_deterministic_algorithms(True)
        torch.set_num_threads(3)
        torch.backends.cudnn.benchmark=False
        torch.backends.cuda.matmul.allow_tf32=False
        self.device=torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.device_name=torch.cuda.get_device_name(0) if self.device.type=="cuda" else "CPU"
        self.day_index={d.origin:i for i,d in enumerate(days)}
        pos={d:i+WINDOW for i,d in enumerate(sessions)}
        self.position=np.array([pos[d.origin] for d in days])
        T=len(sessions)+WINDOW
        stock=np.zeros((T,size,11),dtype=np.float32)
        market=np.zeros((T,len(next(iter(context.values())))+1),dtype=np.float32)
        trail=deque(maxlen=252)
        self.eligible=[]
        self.labels=[]
        self.shares=[]
        scales=np.array([.03,.07,.14,.035,1,.035,.03,.06,1,1])
        for d,t in zip(days,self.position,strict=True):
            x=d.equity[:,[0,1,2,3,4,8,9,10,11,12]].copy()
            x[:,4]-=.5
            x[:,8]-=.5
            x[:,9]=np.log(np.maximum(x[:,9],.01))
            stock[t,d.indices,:-1]=np.nan_to_num(np.clip(x/scales,-4,4))
            stock[t,d.indices,-1]=1
            raw=context[d.origin]
            if len(trail)>=30:
                ref=np.asarray(trail)
                count=np.maximum(1,np.isfinite(ref).sum(axis=0))
                center=np.nansum(ref,axis=0)/count
                scale=np.sqrt(np.nansum((ref-center)**2,axis=0)/count)
                market[t,:-1]=np.clip(np.where(np.isfinite(raw),raw-center,0)/np.maximum(scale,.0001),-4,4)
            market[t,-1]=1
            trail.append(raw)
            mask=nonflat(d)
            y=(d.outcome[mask]>0).astype("float32")
            self.eligible.append(d.indices[mask])
            self.labels.append(y)
            self.shares.append(float(y.mean()) if len(y) else np.nan)
        self.stock=torch.as_tensor(stock,device=self.device)
        self.market=torch.as_tensor(market,device=self.device)
        self.steps=torch.arange(1-WINDOW,1,device=self.device)

    def inputs(self,t,s):
        idx=t[:,None]+self.steps
        return self.stock[idx,s[:,None]],self.market[idx]

    def fit(self, history):
        # Both tasks see exactly the same purged dates, with equal numbers of
        # draws per date wherever available. No validation labels enter fitting.
        history=history[-1000:]
        torch.manual_seed(611)
        rng=np.random.default_rng(611)
        model=Network(self.stock.shape[-1],self.market.shape[-1]).to(self.device)
        opt=torch.optim.AdamW(model.parameters(),lr=.0015,weight_decay=.015)
        for _ in range(3):
            blocks=[]
            for d in history:
                i=self.day_index[d.origin]
                selected=rng.choice(len(self.labels[i]),min(72,len(self.labels[i])),replace=False)
                blocks.append(np.column_stack((np.full(len(selected),self.position[i]),self.eligible[i][selected],
                                               self.labels[i][selected],np.full(len(selected),self.shares[i]))))
            samples=np.concatenate(blocks)
            for ix in np.array_split(rng.permutation(len(samples)),int(np.ceil(len(samples)/1024))):
                t,s,y,b=samples[ix].T
                inputs=self.inputs(self.tensor(t,torch.long),self.tensor(s,torch.long))
                target=self.tensor(np.column_stack((b,y,y)),torch.float32)
                loss=F.binary_cross_entropy_with_logits(model(*inputs),target)
                opt.zero_grad(set_to_none=True)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(),2.)
                opt.step()
        return model.eval()

    def tensor(self,values,dtype):
        return torch.as_tensor(values,dtype=dtype,device=self.device)

    @torch.inference_mode()
    def components(self,model,d):
        i=self.day_index[d.origin]
        t=torch.full((len(d.indices),),int(self.position[i]),device=self.device,dtype=torch.long)
        p=model(*self.inputs(t,self.tensor(d.indices,torch.long))).sigmoid().cpu().numpy()
        if not np.isfinite(p).all():
            raise ValueError("Nonfinite neural output")
        return p.astype(float)

    def fit_outer(self, days, cutoff, fit_weights):
        hist=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20]
        if len(hist)<370:
            raise ValueError("Insufficient matured history for the sequence study")
        gram=np.zeros((3,3)); cross=np.zeros(3)
        blocks=[]
        for block in (hist[-120:-60],hist[-60:]):
            past=[d for d in hist if d.due<block[0].origin]
            pilot=self.fit(past)
            blocks.append(dict(start=block[0].origin,end=block[-1].origin,trainThrough=past[-1].due,lastOutcome=block[-1].due))
            for d in block:
                mask=nonflat(d)
                y=(d.outcome[mask]>0).astype(float)
                p=self.components(pilot,d)[mask]
                gram+=p.T@p/len(y)
                cross+=p.T@y/len(y)
        weights=fit_weights(gram/120,cross/120)
        count=sum(nonflat(d).sum() for d in hist[-1000:])
        up=sum(np.sum(d.outcome[nonflat(d)]>0) for d in hist[-1000:])
        return self.fit(hist),weights,blocks,hist[-1].due,1 if 2*up>=count else -1
