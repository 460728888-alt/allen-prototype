"""Predict future market breadth from its observed path and marginalize stock probabilities."""
from collections import deque
from dataclasses import dataclass
import lightgbm as lgb
import numpy as np
from scipy.optimize import minimize
from scipy.special import softmax, logsumexp

from workstation_direction_study import nonflat
from workstation_forecasts import PATH_METHODS
from workstation_transition_study import TransitionStudy

PROTOCOL=dict(bounds=[.35,.65],rolling=[5,20],ridge=.08,treeRounds=45,leaves=5,minLeaf=45,
              lookback=1250,halfLife=504,pseudoDates=20,linearShare=.5,controlShare=.5,
              historicalYears=[2009,2010,2011],refit=35,threshold=.5)


def path_states(days,predictors,sessions):
    positions={s:i for i,s in enumerate(sessions)}
    context={}; previous=-2; tail=deque(maxlen=20)
    for d in days:
        i=positions[d.origin]
        if i!=previous+1:
            tail.clear()
        previous=i
        current=predictors[d.origin][0]
        # Every rolling input uses only observed days up to and including this close.
        selected=current[[0,1,2,3,5,6,7,8]]
        tail.append(selected)
        tape=np.stack(tail)
        def average(n):
            if len(tape)<n:
                return np.full(len(selected),np.nan)
            x=tape[-n:]; valid=np.isfinite(x); count=valid.sum(axis=0)
            return np.divide(np.nansum(x,axis=0),count,out=np.full(len(selected),np.nan),where=count>0)
        week,month=average(5),average(20)
        context[d.origin]=np.r_[current,week,month,selected-week,week-month]
    return context


def regime_logit(x,y,w):
    z=np.column_stack((np.ones(len(x)),x)); weights=w/w.sum()
    encoded=np.eye(3)[y]
    def loss(flat):
        b=flat.reshape(z.shape[1],3); scores=z@b
        p=softmax(scores,axis=1)
        # Weak symmetric intercept prior also supports an absent regime in early training.
        penalty=np.full(z.shape[1],PROTOCOL["ridge"]); penalty[0]=.001
        reg=b*penalty[:,None]
        value=weights@(logsumexp(scores,axis=1)-scores[np.arange(len(y)),y])+.5*np.sum(b*reg)
        return value,(z.T@((p-encoded)*weights[:,None])+reg).ravel()
    fit=minimize(loss,np.zeros(z.shape[1]*3),jac=True,method="L-BFGS-B",options={"maxiter":160,"ftol":1e-10})
    if not fit.success:
        raise ValueError("Historical regime probability fit did not converge")
    return fit.x.reshape(z.shape[1],3)


@dataclass
class Fit:
    control:object
    center:np.ndarray
    scale:np.ndarray
    linear:np.ndarray
    tree:object
    rates:np.ndarray
    deltas:np.ndarray


class BreadthPathStudy(TransitionStudy):
    names=PATH_METHODS

    def __init__(self,days,sessions):
        super().__init__(days)
        self.states=path_states(days,self.predictors,sessions)

    def fit_outer(self,days,cutoff,combine):
        control,_,_,latest,majority=super().fit_outer(days,cutoff,combine)
        history=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20][-PROTOCOL["lookback"]:]
        x=np.stack([self.states[d.origin] for d in history])
        center=np.nan_to_num(np.nanmedian(x,axis=0)); scale=np.diff(np.nanquantile(x,[.25,.75],axis=0),axis=0)[0]
        scale=np.where(np.isfinite(scale)&(scale>1e-6),scale,np.inf)
        z=np.clip((np.where(np.isfinite(x),x,center)-center)/scale,-4,4)
        share,delta=control.shares,control.cell_delta
        y=np.where(share<.35,0,np.where(share>.65,2,1))
        w=control.time
        linear=regime_logit(z,y,w)
        tree=lgb.train(dict(objective="multiclass",num_class=3,min_data_in_leaf=PROTOCOL["minLeaf"],num_leaves=PROTOCOL["leaves"],
                       num_threads=2,deterministic=True,force_col_wise=True,learning_rate=.045,verbosity=-1,seed=381),
                       lgb.Dataset(z,label=y,weight=w),num_boost_round=PROTOCOL["treeRounds"])
        prior=PROTOCOL["pseudoDates"]
        global_rate=np.average(share,weights=w); global_delta=np.average(delta,weights=w,axis=0)
        rates=[]; deltas=[]
        for group in range(3):
            wg=w*(y==group)
            rates.append((wg@share+prior*global_rate)/(wg.sum()+prior))
            deltas.append((wg@delta+prior*global_delta)/(wg.sum()+prior))
        return Fit(control,center,scale,linear,tree,np.array(rates),np.stack(deltas)),np.array([.5,0.,.5]),[],latest,majority

    def components(self,fit,d):
        control=super().components(fit.control,d)[:,1]
        state=self.states[d.origin]
        z=np.clip((np.where(np.isfinite(state),state,fit.center)-fit.center)/fit.scale,-4,4)
        regime=.5*softmax(np.r_[1,z]@fit.linear)+.5*fit.tree.predict(z[None,:],num_threads=1)[0]
        base=regime@fit.rates
        cells=self.predictors[d.origin][1]
        corrected=base+(regime@fit.deltas)[cells]
        return np.clip(np.column_stack((control,np.full(len(cells),base),corrected)),.01,.99)
