"""A separate long-horizon market-timing estimate applied to a fixed stock ordering."""
from bisect import bisect_right
from dataclasses import dataclass

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit,logit

from workstation_direction_study import nonflat
from workstation_forecasts import TREND_METHODS
from workstation_relative_rank import RelativeRankStudy
from workstation_transition_study import TransitionStudy

PROTOCOL=dict(freshOrigins=["2004-01-01","2005-12-31"],horizons=[5,63,126,252],volatilitySessions=63,
              timingWeight=.5,halfLife=252,ridge=.08,refitOrigins=35,threshold=.5,primary="trend_rank")


def index_state(dates,price,day):
    i=bisect_right(dates,day)-1
    if i<252 or dates[i]!=day:
        return np.full(7,np.nan)
    v=np.log(np.asarray(price[i-252:i+1],dtype=float))
    if not np.isfinite(v).all():
        raise ValueError("Invalid index close")
    sigma=max(.004,np.std(np.diff(v[-64:])))
    momenta=[(v[-1]-v[-1-n])/(sigma*np.sqrt(n)) for n in PROTOCOL["horizons"]]
    drawdown=[(v[-1]-np.max(v[-n:]))/(sigma*np.sqrt(n)) for n in (126,252)]
    return np.clip([*momenta,*drawdown,momenta[0]*np.tanh(momenta[-1])],-4,4)


@dataclass
class Fit:
    rank:object
    center:np.ndarray
    scale:np.ndarray
    market:np.ndarray


class IndexTrendStudy(RelativeRankStudy):
    names=TREND_METHODS

    def __init__(self,days,sessions,size,index_series):
        super().__init__(days,sessions,size)
        self.trends={}
        for d in days:
            a,b=[index_state(*index_series[name],d.origin) for name in ("shanghai","shenzhen")]
            self.trends[d.origin]=np.r_[(a+b)/2,(a-b)/2]

    def fit_outer(self,days,cutoff,combine):
        rank,_,_,boundary,majority=super().fit_outer(days,cutoff,combine)
        history=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20][-1250:]
        x=np.stack([self.trends[d.origin] for d in history])
        good=np.isfinite(x).all(axis=1)
        if good.sum()<60:
            raise ValueError("Insufficient observed index history")
        w=np.exp2((np.arange(len(x))+1-len(x))/PROTOCOL["halfLife"])[good];w/=w.sum()
        x=x[good]
        y=rank.control.shares[good]
        center=np.average(x,weights=w,axis=0)
        scale=np.maximum(.1,np.sqrt(np.average((x-center)**2,weights=w,axis=0)))
        z=np.column_stack((np.ones(len(x)),np.clip((x-center)/scale,-4,4)))
        penalty=np.full(z.shape[1],PROTOCOL["ridge"]);penalty[0]=.001
        def loss(b):
            linear=z@b
            return w@(np.logaddexp(0,linear)-y*linear)+.5*penalty@(b*b),z.T@(w*(expit(linear)-y))+penalty*b
        fit=minimize(loss,np.zeros(z.shape[1]),method="L-BFGS-B",jac=True,options={"ftol":1e-11,"maxiter":150})
        if not fit.success:
            raise ValueError("Index trend fit did not converge")
        return Fit(rank,center,scale,fit.x),np.array([0.,0.,1.]),[],boundary,majority

    def components(self,fit,d):
        previous=super().components(fit.rank,d)[:,2]
        anchor=TransitionStudy.components(self,fit.rank.control,d)[0,0]
        x=self.trends[d.origin]
        trend=float(expit(np.r_[1,np.clip((x-fit.center)/fit.scale,-4,4)]@fit.market)) if np.isfinite(x).all() else anchor
        shift=PROTOCOL["timingWeight"]*(logit(np.clip(trend,.01,.99))-logit(anchor))
        return np.column_stack((previous,np.full(len(previous),trend),expit(logit(previous)+shift)))
