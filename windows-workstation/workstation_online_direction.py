"""Prequential market and cross-sectional regressions with separate label clocks."""
from collections import deque

import numpy as np
from scipy.stats import rankdata

from workstation_direction_study import nonflat

NAMES = ("online_fast","online_slow","online_analogue","online_short","online_prior","ensemble")


class DiscountedRidge:
    def __init__(self, size, half_life):
        self.decay = 2 ** (-1/half_life)
        self.gram = np.zeros((size,size))
        self.cross = np.zeros(size)
        self.mass = 0.

    def observe(self, gram, cross):
        self.gram = self.decay*self.gram + gram
        self.cross = self.decay*self.cross + cross
        self.mass = self.decay*self.mass + 1

    def coef(self, penalty):
        k = max(1,self.mass)
        return np.linalg.solve(self.gram + (penalty*k+1e-5)*np.eye(len(self.cross)),self.cross)


def ranked(x):
    counts = np.isfinite(x).sum(axis=0)
    r = (rankdata(x,axis=0,nan_policy="omit")-.5)/np.maximum(1,counts)
    return np.nan_to_num(r-.5)


def predict_all(days, features, sessions):
    prior_context = deque(maxlen=252)
    pending = deque()
    analogues = deque(maxlen=750)
    predictions = {}
    pos = {d:i for i,d in enumerate(sessions)}
    previous = short = None
    width = len(next(iter(features.values())))+1
    market_models = [DiscountedRidge(width,h) for h in (63,378)]
    relative_models = [DiscountedRidge(days[0].equity.shape[1],h) for h in (63,378)]
    one_day = DiscountedRidge(width,126)
    prior = .5
    for d in days:
        while pending and pending[0][0].due < d.origin:
            old,z,equity = pending.popleft()
            ok = nonflat(old)
            if ok.sum()<20:
                continue
            y = (old.outcome[ok]>0).astype(float)
            share = y.mean()
            for m in market_models:
                m.observe(np.outer(z,z),z*(share-.5))
            x = equity[ok]
            x = x-x.mean(axis=0)
            for m in relative_models:
                m.observe(x.T@x/len(y),x.T@(y-share)/len(y))
            prior = .965*prior+.035*share
            analogues.append((z,share))
        if short is not None:
            due,z,y = short
            if due >= d.origin:
                raise ValueError("Short-horizon label is not yet known")
            one_day.observe(np.outer(z,z),z*(y-.5))
        short = None
        raw = features[d.origin]
        if len(prior_context) >= 30:
            ref=np.asarray(prior_context)
            finite=np.isfinite(ref)
            count=finite.sum(axis=0)
            mean=np.nansum(ref,axis=0)/np.maximum(count,1)
            scale=np.sqrt(np.nansum((ref-mean)**2,axis=0)/np.maximum(count,1))
            z=np.clip(np.where(np.isfinite(raw),raw-mean,0)/np.maximum(scale,.0001),-4,4)
        else:
            z=np.zeros_like(raw)
        z=np.r_[1.,z]
        prior_context.append(raw)
        equity=ranked(d.equity)
        relative=[equity@m.coef(.06) for m in relative_models]
        broad=[.5+z@m.coef(.3) for m in market_models]
        if analogues:
            memory=np.array([v[0] for v in analogues])
            shares=np.array([v[1] for v in analogues])
            distance=np.mean((memory-z)**2,axis=1)
            k=min(45,len(memory))
            match=np.argpartition(distance,k-1)[:k]
            analogue=np.average(shares[match],weights=1/(.25+distance[match]))
        else:
            analogue=.5
        # sqrt(5) is fixed before testing. The one-day model forecasts only the
        # market component. Every candidate is scored on the original five-day sign.
        short_est=.5+np.sqrt(5)*(z@one_day.coef(.4))
        p=np.column_stack((broad[0]+relative[0],broad[1]+relative[1],
                           analogue+relative[1],short_est+relative[0],prior+relative[0]))
        predictions[d.origin]=np.clip(p,.01,.99).astype("float32")
        if d.due:
            pending.append((d,z,equity))
        if previous is not None:
            old,old_z=previous
            if pos[d.origin] == pos[old.origin]+1:
                _,_,cur=np.intersect1d(old.indices,d.indices,assume_unique=True,return_indices=True)
                returns=d.equity[cur,0]
                valid=np.isfinite(returns)&(returns!=0)
                if valid.sum()>=20:
                    short=(d.origin,old_z,np.mean(returns[valid]>0))
        previous=d,z
    return predictions


def outer_weights(days, predictions, start, fit_weights):
    history=[d for d in days if d.due and d.due<start and nonflat(d).sum()>=20]
    if len(history)<370:
        raise ValueError("Too few matured training origins")
    gram=np.zeros((5,5))
    cross=np.zeros(5)
    blocks=[]
    for block in (history[-120:-60],history[-60:]):
        last_fit=max(d.due for d in history if d.due<block[0].origin)
        blocks.append(dict(start=block[0].origin,end=block[-1].origin,trainThrough=last_fit,lastOutcome=block[-1].due))
        for d in block:
            ok=nonflat(d)
            p=predictions[d.origin][ok].astype(float)
            y=(d.outcome[ok]>0).astype(float)
            gram+=p.T@p/len(y)
            cross+=p.T@y/len(y)
    up=sum(np.sum(d.outcome[nonflat(d)]>0) for d in history)
    count=sum(nonflat(d).sum() for d in history)
    return fit_weights(gram/120,cross/120),blocks,history[-1].due,1 if 2*up>=count else -1
