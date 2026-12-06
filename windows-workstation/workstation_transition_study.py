"""Walk-forward estimates of five-session direction conditional on breadth and stock state."""
from dataclasses import dataclass
import numpy as np
from scipy.stats import rankdata

from workstation_direction_study import nonflat
from workstation_forecasts import TRANSITION_METHODS

PROTOCOL=dict(neighbors=96,priorShare=.20,halfLife=504,lookback=1250,cellShrink=20,
              axes=["five-session return","overnight gap","relative volume"],cells=27,primary="observed_groups")


def terciles(values):
    good=np.isfinite(values)
    bins=np.ones(len(values),dtype=int)
    if good.any():
        ranks=(rankdata(values[good])-.5)/good.sum()
        bins[good]=np.minimum(2,(ranks*3).astype(int))
    return bins


def predictors(day):
    eq=day.equity
    cells=9*terciles(eq[:,1])+3*terciles(eq[:,9])+terciles(eq[:,12])
    def share(x,threshold):
        valid=x[np.isfinite(x)]
        return np.mean(valid>threshold) if len(valid) else np.nan
    state=np.array([*day.market[[3,4,5,6,7]],share(eq[:,8],0),share(eq[:,9],0),
                    share(eq[:,0],.05),share(-eq[:,0],.05),share(eq[:,11],.8),share(-eq[:,11],-.2),
                    share(eq[:,12],1.5)])
    return state,cells


@dataclass
class Training:
    states:np.ndarray
    medians:np.ndarray
    scales:np.ndarray
    time:np.ndarray
    shares:np.ndarray
    cell_delta:np.ndarray


class TransitionStudy:
    names=TRANSITION_METHODS

    def __init__(self,days):
        self.predictors={d.origin:predictors(d) for d in days}
        self.outcomes={}

    def outcome(self,d):
        if d.origin not in self.outcomes:
            ok=nonflat(d)
            cells=self.predictors[d.origin][1][ok]
            up=(d.outcome[ok]>0)
            n=np.bincount(cells,minlength=27)
            hits=np.bincount(cells,weights=up,minlength=27)
            share=np.mean(up)
            self.outcomes[d.origin]=(share,(hits-share*n)/(n+PROTOCOL["cellShrink"]),len(cells),int(up.sum()))
        return self.outcomes[d.origin]

    def fit_outer(self,days,cutoff,combine):
        history=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20][-PROTOCOL["lookback"]:]
        if len(history)<370:
            raise ValueError("Insufficient matured history for breadth transitions")
        states=np.stack([self.predictors[d.origin][0] for d in history])
        center=np.nan_to_num(np.nanmedian(states,axis=0))
        scale=np.diff(np.nanquantile(states,[.25,.75],axis=0),axis=0)[0]
        # A feature with zero or missing training dispersion contributes no distance.
        scale=np.where(np.isfinite(scale)&(scale>1e-6),scale,np.inf)
        states=np.clip((np.where(np.isfinite(states),states,center)-center)/scale,-4,4)
        shares,cell_delta,rows,hits=zip(*(self.outcome(d) for d in history),strict=True)
        time=np.exp2((np.arange(len(history))+1-len(history))/PROTOCOL["halfLife"])
        fit=Training(states,center,scale,time,np.array(shares),np.stack(cell_delta))
        return fit,np.array([0.,1.]),[],history[-1].due,1 if 2*sum(hits)>=sum(rows) else -1

    def components(self,fit,d):
        state,cells=self.predictors[d.origin]
        z=np.clip((np.where(np.isfinite(state),state,fit.medians)-fit.medians)/fit.scales,-4,4)
        distance=np.square(fit.states-z).mean(axis=1)
        nearest=np.argsort(distance,kind="stable")[:PROTOCOL["neighbors"]]
        local=fit.time[nearest]*np.exp(-distance[nearest]/max(1e-6,distance[nearest[-1]]))
        prior=PROTOCOL["priorShare"]
        weights=prior*fit.time/fit.time.sum()
        weights[nearest]+=(1-prior)*local/local.sum()
        market=weights@fit.shares
        delta=weights@fit.cell_delta
        return np.clip(np.column_stack((np.full(len(cells),market),market+delta[cells])),.01,.99)
