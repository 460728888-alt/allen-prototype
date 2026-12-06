"""Purged market-state and conditional-return experiments for five-session direction."""
from datetime import date
from itertools import combinations
import warnings

import lightgbm as lgb
import numpy as np
from scipy.special import softmax

from workstation_direction_study import nonflat
from workstation_forecasts import REGIME_VERSION, DISTRIBUTION_VERSION, FUND_VERSION, HIT_VERSION, EXPOSURE_VERSION
from workstation_market_factors import known_moves
from workstation_session_factors import session_tape,asof


METHODS = {
    REGIME_VERSION: ("state_domestic","state_global","state_relative","seasonal","ensemble"),
    DISTRIBUTION_VERSION: ("dist_unconditional","dist_domestic","dist_global","dist_market","ensemble"),
    FUND_VERSION: ("state_domestic","state_funds","funds_relative","seasonal","ensemble"),
    HIT_VERSION: ("state_domestic","state_global","state_relative","seasonal","up_control","down_control","ensemble"),
}
METHODS[EXPOSURE_VERSION]=METHODS[DISTRIBUTION_VERSION]
QUANTILES = (.1,.3,.5,.7,.9)
GRID = np.linspace(-6,6,121)


def calendar_features(origin):
    day=date.fromisoformat(origin)
    phase=np.array([day.weekday()/5, (day.day-1)/31, (day.timetuple().tm_yday-1)/365.25])*2*np.pi
    return np.r_[np.sin(phase),np.cos(phase)]


def normalize_train(values):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore",RuntimeWarning)
        center=np.nan_to_num(np.nanmedian(values,axis=0))
        scale=np.nan_to_num(np.nanmedian(np.abs(values-center),axis=0))*1.4826
        spread=np.nan_to_num(np.nanstd(values,axis=0))
    return center,np.maximum(np.maximum(scale,.2*spread),.0001)


def standard(x, norm):
    z=(x-norm[0])/norm[1]
    return np.clip(np.nan_to_num(z,nan=0),-4,4)


def ridge(x,y,w):
    center=np.average(x,axis=0,weights=w)
    base=np.average(y,weights=w)
    z=x-center
    coef=np.linalg.solve((z.T*w)@z+.35*w.sum()*np.eye(x.shape[1]),z.T@(w*(y-base)))
    return center,base,coef


def linear(model,x):
    center,base,coef=model
    return base+(x-center)@coef


def regime_weights(x,centers):
    return softmax(-np.mean((x[:,None,:]-centers[None,:,:])**2,axis=2)/.45,axis=1)


def regime_fit(x,y,w):
    # Fit unsupervised centers on training feature rows; labels enter only the
    # subsequent conditional regressions. No state smoothing from future rows.
    order=np.argsort(x[:,0])
    centers=x[order[(np.linspace(.15,.85,4)*len(x)).astype(int)]].copy()
    for _ in range(12):
        group=np.argmin(np.mean((x[:,None,:]-centers[None,:,:])**2,axis=2),axis=1)
        for i in range(4):
            if np.any(group==i):
                centers[i]=np.mean(x[group==i],axis=0)
    posterior=regime_weights(x,centers)
    return centers,[ridge(x,y,w*(.05+posterior[:,i])) for i in range(4)]


def regime_score(model,x):
    centers,models=model
    return regime_weights(x[None,:],centers)[0] @ [linear(m,x) for m in models]


def stock_features(day):
    x=day.equity
    v=np.column_stack((x[:,-4:]-.5,np.tanh(x[:,8]/.03),np.tanh(x[:,9]/.03),
                       x[:,11]-.5,np.tanh(x[:,7]/.1)))
    v=np.nan_to_num(v,nan=0.)
    return v-v.mean(axis=0)


def quantile_trees(x,y,w):
    train=lgb.Dataset(x,label=np.asarray(y,dtype=float),weight=w)
    return [lgb.train(dict(objective="quantile",alpha=q,num_leaves=6,min_data_in_leaf=60,
                           learning_rate=.05,verbosity=-1,num_threads=3,seed=121,deterministic=True,
                           force_col_wise=True),train,num_boost_round=65) for q in QUANTILES]


def quantile_curve(models,x):
    return np.sort([m.predict(x[None,:],num_threads=1)[0] for m in models])


def volatility(day):
    raw=day.equity[:,3].astype(float)
    vol=np.where(np.isfinite(raw),raw,.025)
    return np.maximum(vol,.004)*np.sqrt(5),np.digitize(vol,[.015,.025,.04])


def fit_residual_distribution(days,market_returns,size):
    ids=[]; actual=[]; common=[]; scale=[]; group=[]
    for d,m in zip(days,market_returns,strict=True):
        ok=nonflat(d)
        vol,bucket=volatility(d)
        ids.append(d.indices[ok]); actual.append(np.log1p(d.outcome[ok]))
        common.append(np.full(ok.sum(),m)); scale.append(vol[ok]); group.append(bucket[ok])
    ids=np.concatenate(ids); y=np.concatenate(actual); m=np.concatenate(common)
    scale=np.concatenate(scale); group=np.concatenate(group)
    def sums(weights):
        return np.bincount(ids,weights=weights,minlength=size)
    n=sums(None)
    # Shrink each stock towards unit market exposure and zero idiosyncratic drift.
    mx=sums(m)/np.maximum(1,n)
    my=sums(y)/np.maximum(1,n)
    shrink=100*max(np.var(m),1e-6)
    beta=np.clip((sums((m-mx[ids])*(y-my[ids]))+shrink)/(sums((m-mx[ids])**2)+shrink),0,3)
    alpha=np.clip((my-beta*mx)*n/(n+200),-.025,.025)
    residual=(y-alpha[ids]-beta[ids]*m)/scale
    # Fit four empirical CDFs and shrink thin buckets to the pooled distribution.
    def cdf(values):
        return np.searchsorted(np.sort(values),GRID,side="right")/max(1,len(values))
    pooled=cdf(residual)
    curves=[]
    for k in range(4):
        values=residual[group==k]
        curves.append((len(values)*cdf(values)+200*pooled)/(len(values)+200))
    return alpha,beta,np.stack(curves)


def integrate(curve,residuals,day,market_only=False):
    a,b,cdf=residuals
    scale,bucket=volatility(day)
    loc=np.broadcast_to(curve,(len(day.indices),len(curve))) if market_only else a[day.indices,None]+b[day.indices,None]*curve
    output=np.empty(len(day.indices))
    for k in range(4):
        ix=bucket==k
        threshold=-loc[ix]/scale[ix,None]
        output[ix]=1-np.interp(threshold,GRID,cdf[k],left=0,right=1).mean(axis=1)
    return output


def portfolios(size):
    base=np.eye(size)
    return np.stack([*base,*[(a+b)/2 for a,b in combinations(base,2)],np.full(size,1/size)])


def choose_direction_weights(weights, hits, counts, errors):
    # Maximize the worse of the two disjoint validation-block accuracies.
    # Break ties by pooled accuracy, probability error, then fixed ordering.
    worst=(hits/counts[:,None]).min(axis=0)
    best=max(range(len(weights)),key=lambda i:(worst[i],hits[:,i].sum(),-errors[i]))
    return weights[best]


class MacroStudy:
    def __init__(self,days,context,n_local,external,size,version):
        self.version=version
        self.names=METHODS[version]
        self.distribution=version in (DISTRIBUTION_VERSION,EXPOSURE_VERSION)
        self.size=size
        self.n_local=n_local
        self.features={}
        funds=version==FUND_VERSION
        tapes={n:session_tape(n,days[-1].origin) for n in external} if funds else {}
        for d in days:
            moves=[known_moves(tape,d.origin,funds) for tape in external.values()]
            extra=[]
            if funds:
                for tape in tapes.values():
                    candle=asof(tape,d.origin,True)
                    extra.extend(candle[[1,2,3,7]])
            base=context[d.origin][:n_local] if funds else context[d.origin]
            self.features[d.origin]=np.concatenate([base,*moves,extra,calendar_features(d.origin)])
        self.stats={}

    def targets(self,d):
        if d.origin not in self.stats:
            ok=nonflat(d)
            y=(d.outcome[ok]>0).astype(float)
            x=stock_features(d)[ok].astype(float)
            x-=x.mean(axis=0)
            self.stats[d.origin]=(y.mean(),np.median(np.log1p(d.outcome[ok])),
                                  x.T@x/len(y),x.T@(y-y.mean())/len(y))
        return self.stats[d.origin]

    def fit(self,history):
        days=history[-1250:]
        x=np.stack([self.features[d.origin] for d in days])
        norm=normalize_train(x)
        z=standard(x,norm)
        share,med,grams,cross=zip(*(self.targets(d) for d in days),strict=True)
        w=np.exp2((np.arange(len(days))+1-len(days))/504)
        if not self.distribution:
            coef=np.linalg.solve(np.average(grams,axis=0,weights=w)+.08*np.eye(len(cross[0])),
                                 np.average(cross,axis=0,weights=w))
            return norm,regime_fit(z[:,:self.n_local],share,w),regime_fit(z,share,w),ridge(z[:,-6:],share,w),coef
        residual=fit_residual_distribution(days,med,self.size)
        return norm,quantile_trees(z[:,:self.n_local],med,w),quantile_trees(z,med,w),np.quantile(med,QUANTILES),residual

    def components(self,model,d):
        norm,domestic,global_model,reference,stock=model
        z=standard(self.features[d.origin],norm); size=len(d.indices)
        if not self.distribution:
            dom=regime_score(domestic,z[:self.n_local])
            world=regime_score(global_model,z)
            relative=stock_features(d)@stock
            scores=np.column_stack((np.full(size,dom),np.full(size,world),world+relative,
                                    np.full(size,linear(reference,z[-6:]))))
            if self.version==HIT_VERSION:
                scores=np.column_stack((scores,np.full(size,.55),np.full(size,.45)))
        else:
            dom=quantile_curve(domestic,z[:self.n_local])
            world=quantile_curve(global_model,z)
            scores=np.column_stack((integrate(reference,stock,d),integrate(dom,stock,d),
                                    integrate(world,stock,d),integrate(world,stock,d,True)))
        if not np.isfinite(scores).all():
            raise ValueError("Nonfinite conditional direction forecast")
        return np.clip(scores,.01,.99)

    def fit_outer(self,days,cutoff,combine):
        history=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20]
        if len(history)<370:
            raise ValueError("Too few matured origins for macro study")
        width=len(self.names)-1
        gram=np.zeros((width,width)); cross=np.zeros(width)
        candidates=portfolios(width) if self.version==HIT_VERSION else None
        if candidates is not None:
            hits=np.zeros((2,len(candidates)),dtype=np.int64)
            counts=np.zeros(2,dtype=np.int64)
            errors=np.zeros(len(candidates))
        blocks=[]
        for i,block in enumerate((history[-120:-60],history[-60:])):
            past=[d for d in history if d.due<block[0].origin]
            model=self.fit(past)
            blocks.append(dict(start=block[0].origin,end=block[-1].origin,trainThrough=past[-1].due,lastOutcome=block[-1].due))
            for d in block:
                ok=nonflat(d); y=(d.outcome[ok]>0).astype(float)
                p=self.components(model,d)[ok]
                if candidates is None:
                    gram+=p.T@p/len(y)
                    cross+=p.T@y/len(y)
                else:
                    pred=p@candidates.T
                    hits[i]+=np.sum((pred>=.5)==y[:,None],axis=0)
                    counts[i]+=len(y)
                    errors+=np.square(pred-y[:,None]).sum(axis=0)
        if self.version==EXPOSURE_VERSION:
            # Registered after inspecting the parent's candidate table. The
            # exact fourth candidate is replayed and tracked under its own ID.
            weights=np.array([0.,0.,0.,1.])
        else:
            weights=(combine(gram/120,cross/120) if candidates is None else
                     choose_direction_weights(candidates,hits,counts,errors))
        count=sum(nonflat(d).sum() for d in history[-1250:])
        up=sum((d.outcome[nonflat(d)]>0).sum() for d in history[-1250:])
        return self.fit(history),weights,blocks,history[-1].due,1 if 2*up>=count else -1
