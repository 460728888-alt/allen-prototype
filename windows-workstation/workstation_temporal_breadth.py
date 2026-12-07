"""Causal multi-horizon market breadth learned from sequences of daily cross-sections."""
import os
os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG",":4096:8")

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from workstation_direction_study import nonflat
from workstation_market_analog import pressure


VERSION="temporal-multihorizon-breadth-v1"
PROTOCOL=dict(horizons=[1,3,5],context=32,lookback=1250,minimum=365,halfLife=504,seeds=[7591,20261,38047],
              steps=320,batch=32,channels=16,kernel=3,dilations=[1,2,4,8],learningRate=.001,
              weightDecay=.02,lossWeights=[.2,.3,.5],blend=.40,maxShift=.09,threshold=.5,
              labels="Fraction of observed non-flat changes at each horizon. All five sessions must mature before training.")


class TemporalModel(nn.Module):
    def __init__(self,features):
        super().__init__()
        n=PROTOCOL["channels"]
        self.embed=nn.Linear(features,n)
        self.convs=nn.ModuleList(nn.Conv1d(n,n,PROTOCOL["kernel"],dilation=d) for d in PROTOCOL["dilations"])
        self.norms=nn.ModuleList(nn.LayerNorm(n) for _ in self.convs)
        self.out=nn.Linear(2*n,3)

    def forward(self,x):
        x=self.embed(x)
        for conv,norm in zip(self.convs,self.norms,strict=True):
            left=(conv.kernel_size[0]-1)*conv.dilation[0]
            update=conv(F.pad(x.transpose(1,2),(left,0))).transpose(1,2)
            x=norm(x+F.gelu(update))
        return self.out(torch.cat((x[:,-1],x.mean(dim=1)),dim=1))


class TemporalBreadth:
    def __init__(self,history,sessions):
        if not torch.cuda.is_available():
            raise RuntimeError("The temporal model requires the registered CUDA runtime")
        torch.use_deterministic_algorithms(True)
        torch.backends.cuda.matmul.allow_tf32=False
        torch.backends.cudnn.allow_tf32=False
        torch.set_num_threads(2)
        self.history=history
        self.pos={s:i for i,s in enumerate(sessions)}
        self.rows={d.origin:i for i,d in enumerate(history)}
        features=np.stack([pressure(d)[0] for d in history]).astype(np.float32)
        self.windows=np.full((len(history),PROTOCOL["context"],features.shape[1]),np.nan,dtype=np.float32)
        self.targets={}
        for i,d in enumerate(history):
            j=self.pos[d.origin]
            previous=i-PROTOCOL["context"]+1
            if previous<0 or self.pos[history[previous].origin]!=j-PROTOCOL["context"]+1:
                continue
            self.windows[i]=features[previous:i+1]
            if not d.due or j+5>=len(sessions) or d.due!=sessions[j+5] or nonflat(d).sum()<20:
                continue
            ys=[]
            for horizon in (1,3):
                back=d;ids=d.indices;closes=d.closes
                for k in range(1,horizon+1):
                    idx=self.rows.get(sessions[j+k])
                    if idx is None:
                        ids=ids[:0];break
                    back=history[idx]
                    ids,old,new=np.intersect1d(ids,back.indices,assume_unique=True,return_indices=True)
                    closes=closes[old]
                    keep=np.isfinite(back.closes[new])&(back.closes[new]>0)
                    ids,closes=ids[keep],closes[keep]
                if len(ids)<20:
                    break
                end=back.closes[np.searchsorted(back.indices,ids)]
                moved=end!=closes
                if moved.sum()<20:
                    break
                ys.append(float(np.mean(end[moved]>closes[moved])))
            if len(ys)==2:
                ys.append(float(np.mean(d.outcome[nonflat(d)]>0)))
                self.targets[d.origin]=ys

    def fit(self,cutoff):
        days=[d for d in self.history if d.origin in self.targets and d.due<cutoff][-PROTOCOL["lookback"]:]
        if len(days)<PROTOCOL["minimum"]:
            raise ValueError("Not enough fully mature historical observations")
        ids=[self.rows[d.origin] for d in days]
        raw=self.windows[ids]
        center=np.nan_to_num(np.nanmedian(raw[:,-1],axis=0))
        q1,q3=np.nanquantile(raw[:,-1],[.25,.75],axis=0)
        scale=np.maximum(np.nan_to_num(q3-q1),.01).astype(np.float32)
        x=torch.as_tensor(self.transform(raw,center,scale),device="cuda")
        y=torch.as_tensor(np.array([self.targets[d.origin] for d in days],np.float32),device="cuda")
        weights=torch.tensor(PROTOCOL["lossWeights"],device="cuda")
        time_weight=np.exp2((np.arange(len(ids))+1-len(ids))/PROTOCOL["halfLife"])
        models=[]
        for seed in PROTOCOL["seeds"]:
            torch.manual_seed(seed)
            net=TemporalModel(x.shape[-1]).cuda()
            opt=torch.optim.AdamW(net.parameters(),lr=PROTOCOL["learningRate"],weight_decay=PROTOCOL["weightDecay"])
            rng=np.random.default_rng(seed)
            batches=torch.as_tensor(rng.choice(len(ids),(PROTOCOL["steps"],PROTOCOL["batch"]),
                                               p=time_weight/time_weight.sum()),device="cuda")
            for ix in batches:
                logits=net(x[ix])
                losses=F.binary_cross_entropy_with_logits(logits,y[ix],reduction="none")
                loss=(losses*weights).sum(dim=1).mean()
                opt.zero_grad(set_to_none=True);loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(),2.)
                opt.step()
            models.append(net.eval())
        return models,center,scale,days[-1].due

    @staticmethod
    def transform(raw,center,scale):
        return np.clip(np.nan_to_num((raw-center)/scale),-6,6).astype(np.float32)

    @torch.inference_mode()
    def breadth(self,fit,origins):
        models,center,scale,_=fit
        raw=self.windows[[self.rows[s] for s in origins]]
        valid=np.isfinite(raw).any(axis=(1,2))
        x=torch.as_tensor(self.transform(raw,center,scale),device="cuda")
        p=torch.stack([net(x).sigmoid()[:,-1] for net in models]).mean(dim=0).cpu().numpy()
        return np.where(valid,p,np.nan)

    @staticmethod
    def predict(breadth,control):
        if not np.isfinite(breadth):
            return control.copy()
        change=np.clip(PROTOCOL["blend"]*(breadth-control.mean()),-PROTOCOL["maxShift"],PROTOCOL["maxShift"])
        return np.clip(control+change,.01,.99)
