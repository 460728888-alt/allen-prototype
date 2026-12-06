"""Learn within-date differences in five-session direction, keeping market timing fixed."""
from collections import deque
from dataclasses import dataclass

import numpy as np
from scipy.stats import rankdata

from workstation_direction_study import nonflat
from workstation_forecasts import RANK_METHODS
from workstation_transition_study import TransitionStudy

PROTOCOL=dict(primary="risk_rank",control="transition_control",ridge=.06,pseudoDates=100,
              breadthBoundaries=[.2,.4,.6,.8],riskSessions=60,minRiskSessions=40,
              betaPriorVariance=.000025,maxAdjustment=.25,lookback=1250,halfLife=504,
              freshOrigins=["2007-10-08","2008-12-31"],threshold=.5,refitOrigins=35)
PRICE_COLS=(0,1,2,3,4,5,8,9,11,12,13)
BASE_WIDTH=len(PRICE_COLS)+5


def stock_ranks(values):
    valid=np.isfinite(values)
    ranks=rankdata(np.where(valid,values,np.nan),axis=0,nan_policy="omit")
    scaled=(ranks-.5)*2/np.maximum(1,valid.sum(axis=0))-1
    return np.where(valid,scaled,0.)


def design(days,sessions,size):
    """Rolling, shrinkage-adjusted stock betas from available one-day closes."""
    position={d:i for i,d in enumerate(sessions)}
    sums=np.zeros((6,size)); queue=deque(); prior_day=None; result={}
    for d in days:
        i=position[d.origin]
        if prior_day is None or i!=prior_day+1:
            sums.fill(0); queue.clear()
        prior_day=i
        x=d.equity; ids=d.indices
        r=np.log1p(x[:,0].astype(float)); market=float(np.median(r))
        addition=np.zeros_like(sums)
        addition[:,ids]=np.stack((np.ones(len(ids)),np.full(len(ids),market),r,np.full(len(ids),market**2),r*market,r**2))
        sums+=addition; queue.append((addition,market))
        if len(queue)>PROTOCOL["riskSessions"]:
            sums-=queue.popleft()[0]
        n,a,b,aa,ab,bb=sums[:,ids]
        var=np.maximum(0,aa/n-(a/n)**2); cov=ab/n-a*b/n**2
        prior=PROTOCOL["betaPriorVariance"]
        beta=np.clip((cov+prior)/(var+prior),-1,4)
        idio=np.sqrt(np.maximum(0,bb/n-(b/n)**2-2*beta*cov+beta**2*var))
        log_market=np.array([m for _,m in queue])
        def excess(col,h):
            if len(queue)<h:
                return np.full(len(ids),np.nan)
            return np.log1p(x[:,col].astype(float))-beta*log_market[-h:].sum()
        risk=np.column_stack((beta,idio,r-beta*market,excess(1,5),excess(2,20)))
        risk[n<PROTOCOL["minRiskSessions"]]=np.nan
        base=stock_ranks(x[:,PRICE_COLS])
        interactions=np.column_stack((base[:,0]*base[:,3],base[:,1]*base[:,9],base[:,2]*base[:,3],
                                       np.abs(base[:,0]),np.abs(base[:,1])))
        features=np.column_stack((base,interactions,stock_ranks(risk)))
        result[d.origin]=(features-features.mean(axis=0)).astype("float32")
    return result


def regime_weights(mass,levels,target):
    """Minimum relative-entropy tilt of the prior to match the predicted breadth."""
    present=mass>0
    levels=levels[present]; prior=mass[present]/mass.sum()
    if len(prior)==1 or np.ptp(levels)<1e-10:
        return mass/mass.sum()
    out=np.zeros_like(mass,dtype=float)
    if target<=levels.min() or target>=levels.max():
        out[np.flatnonzero(present)[np.argmin(levels) if target<=levels.min() else np.argmax(levels)]]=1.
        return out
    def distribution(tilt):
        z=np.log(prior)+tilt*levels
        v=np.exp(z-z.max())
        return v/v.sum()
    lo,hi=-1.,1.
    while distribution(lo)@levels>target:
        lo*=2
    while distribution(hi)@levels<target:
        hi*=2
    for _ in range(35):
        mid=(lo+hi)/2
        if distribution(mid)@levels>target:
            hi=mid
        else:
            lo=mid
    out[present]=distribution((lo+hi)/2)
    return out


@dataclass
class Fit:
    control:object
    simple:np.ndarray
    conditional:np.ndarray
    mass:np.ndarray
    levels:np.ndarray


class RelativeRankStudy(TransitionStudy):
    names=RANK_METHODS

    def __init__(self,days,sessions,size):
        super().__init__(days)
        self.features=design(days,sessions,size)
        self.sufficient={}

    def fit_outer(self,days,cutoff,combine):
        control,_,_,boundary,majority=super().fit_outer(days,cutoff,combine)
        history=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20][-PROTOCOL["lookback"]:]
        for d in history:
            if d.origin in self.sufficient:
                continue
            valid=nonflat(d)
            x=self.features[d.origin][valid].astype(float)
            x-=x.mean(axis=0)
            y=(d.outcome[valid]>0).astype(float)
            self.sufficient[d.origin]=(x.T@x/len(y),x.T@(y-y.mean())/len(y))
        grams,cross=map(np.asarray,zip(*(self.sufficient[d.origin] for d in history),strict=True))
        w=control.time
        gram=np.average(grams,weights=w,axis=0); target=np.average(cross,weights=w,axis=0)
        penalty=np.eye(len(target))*PROTOCOL["ridge"]
        simple=np.linalg.solve((gram+penalty)[:BASE_WIDTH,:BASE_WIDTH],target[:BASE_WIDTH])
        group=np.digitize(control.shares,PROTOCOL["breadthBoundaries"]); mass=[];levels=[];coeff=[]
        for g in range(5):
            weights=w*(group==g); size=weights.sum(); prior=PROTOCOL["pseudoDates"]
            mass.append(size)
            levels.append(weights@control.shares/size if size else 0.)
            local_gram=np.einsum("i,ijk->jk",weights,grams)
            coeff.append(np.linalg.solve(local_gram+prior*gram+(size+prior)*penalty,weights@cross+prior*target))
        return Fit(control,simple,np.stack(coeff),np.array(mass),np.array(levels)),np.array([0.,0.,1.]),[],boundary,majority

    def components(self,fit,d):
        previous=super().components(fit.control,d)
        market=previous[0,0]
        weights=regime_weights(fit.mass,fit.levels,market)
        x=self.features[d.origin]
        def adjust(delta):
            bound=PROTOCOL["maxAdjustment"]
            delta=np.clip(delta,-bound,bound)
            return np.clip(market+delta-delta.mean(),.01,.99)
        return np.column_stack((previous[:,1],adjust(x[:,:BASE_WIDTH]@fit.simple),adjust(x@(weights@fit.conditional))))
