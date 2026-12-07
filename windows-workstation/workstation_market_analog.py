"""Five-session direction from historical market states with comparable overnight and intraday pressure."""
from dataclasses import dataclass

import numpy as np
from scipy.stats import rankdata

from workstation_direction_study import nonflat


VERSION="market-analog-pressure-v1"
PROTOCOL=dict(horizon=5,threshold=.5,trainingOrigins=1250,minimumOrigins=370,block=10,
              neighbors=48,halfLife=504,distanceFloor=.20,marketBlend=.40,maxMarketShift=.10,
              relativeBlend=.30,maxRelativeShift=.08,bucketPrior=20,minValidPerDate=20,
              group="Within-day intraday-minus-overnight ranks (five bins) crossed with relative volume ranks (three bins)",
              training="At most one nearest observation per ten-origin block; all outcomes mature before the refit date.")


def pressure(day):
    x=day.equity
    ret,inside,gap,volume=x[:,0],x[:,8],x[:,9],x[:,12]
    valid=np.isfinite(ret)&np.isfinite(inside)&np.isfinite(gap)&np.isfinite(volume)&(volume>0)
    bucket=np.full(len(ret),-1,dtype=np.int8)
    if valid.sum()<PROTOCOL["minValidPerDate"]:
        return np.full(23,np.nan),bucket
    r,i,g,v=ret[valid],inside[valid],gap[valid],volume[valid]
    def quantile_bins(values,count):
        return np.minimum(count-1,((rankdata(values)-.5)*count/len(values)).astype(int))
    bucket[valid]=3*quantile_bins(i-g,5)+quantile_bins(v,3)
    state=np.array([*day.market[:9],
                    *np.quantile(g,[.1,.5,.9]),*np.quantile(i,[.1,.5,.9]),
                    np.mean((i>0)&(g<0)),np.mean((i<0)&(g>0)),
                    np.mean(r>.045),np.mean(r<-.045),np.mean(r>.095),np.mean(r<-.095),
                    np.mean((v>1.5)&(r>0)),np.mean((v>1.5)&(r<0))])
    return state,bucket


@dataclass
class AnalogFit:
    states:np.ndarray
    scale:np.ndarray
    centers:np.ndarray
    shares:np.ndarray
    residuals:np.ndarray
    through:str


class MarketAnalog:
    def __init__(self,history):
        self.days=history
        self.state={};self.bucket={};self.target={}
        for day in history:
            state,bucket=pressure(day)
            self.state[day.origin]=state
            self.bucket[day.origin]=bucket
            valid=nonflat(day)
            if not day.due or valid.sum()<PROTOCOL["minValidPerDate"] or not np.isfinite(state).any():
                continue
            y=(day.outcome[valid]>0).astype(float)
            share=y.mean()
            ids=bucket[valid]
            known=ids>=0
            totals=np.bincount(ids[known],minlength=15)
            successes=np.bincount(ids[known],weights=y[known],minlength=15)
            residuals=(successes-totals*share)/(totals+PROTOCOL["bucketPrior"])
            self.target[day.origin]=(share,residuals)

    def fit(self,cutoff):
        train=[d for d in self.days if d.due and d.due<cutoff and d.origin in self.target][-PROTOCOL["trainingOrigins"]:]
        if len(train)<PROTOCOL["minimumOrigins"]:
            raise ValueError("Insufficient matured market analog observations")
        x=np.stack([self.state[d.origin] for d in train])
        centers=np.nanmedian(x,axis=0)
        q1,q3=np.nanquantile(x,[.25,.75],axis=0)
        scale=np.maximum(q3-q1,.01)
        states=np.clip(np.nan_to_num((x-centers)/scale),-6,6)
        shares,residuals=zip(*(self.target[d.origin] for d in train),strict=True)
        return AnalogFit(states,scale,centers,np.array(shares),np.stack(residuals),train[-1].due)

    def predict(self,fit,day,control):
        x=self.state[day.origin]
        if not np.isfinite(x).any():
            return control.copy()
        query=np.clip(np.nan_to_num((x-fit.centers)/fit.scale),-6,6)
        distances=np.mean((fit.states-query)**2,axis=1)
        length=PROTOCOL["block"]
        first=len(distances)%length
        starts=([0] if first else [])+list(range(first,len(distances),length))
        ends=starts[1:]+[len(distances)]
        nearest=np.array([a+np.argmin(distances[a:b]) for a,b in zip(starts,ends,strict=True)])
        best=nearest[np.argsort(distances[nearest],kind="stable")[:PROTOCOL["neighbors"]]]
        weights=np.exp2((best+1-len(distances))/PROTOCOL["halfLife"])/(distances[best]+PROTOCOL["distanceFloor"])
        broad=np.average(fit.shares[best],weights=weights)
        curve=np.average(fit.residuals[best],axis=0,weights=weights)
        ids=self.bucket[day.origin]
        relative=np.where(ids>=0,curve[np.maximum(0,ids)],0.)
        shift=np.clip(PROTOCOL["marketBlend"]*(broad-control.mean()),-PROTOCOL["maxMarketShift"],PROTOCOL["maxMarketShift"])
        tilt=PROTOCOL["relativeBlend"]*(relative-relative.mean()-control+control.mean())
        return np.clip(control+shift+np.clip(tilt,-PROTOCOL["maxRelativeShift"],PROTOCOL["maxRelativeShift"]),.01,.99)
