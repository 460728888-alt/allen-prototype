"""Separate market probability and within-session stock selection for the opening target."""
import math
import lightgbm as lgb
import numpy as np
from workstation_entry_model import RULE as BASE_RULE,moments,sampled

VERSION="next-open-relative-watch-five-v2"
RULE={**BASE_RULE,"version":VERSION,"withinDateWeight":.75,"positiveRelativeScore":True,
      "tieAtCapacity":"omit tied group","costScenario":"0.20% round trip"}


def fit(days,cutoff):
    history=[d for d in days if d.due and d.due<cutoff and len(d.sample)>=20]
    cal=history[-RULE['calibrationDates']:]
    train=[d for d in history if d.due<cal[0].origin][-RULE['trainingDates']:] if cal else []
    if len(train)<RULE['minTrainingDates'] or len(cal)!=RULE['calibrationDates']:
        raise ValueError("Missing purged entry history")
    x,y,_=sampled(train)
    pars=dict(num_threads=3,deterministic=True,force_col_wise=True,verbosity=-1,num_leaves=9,
              min_data_in_leaf=160,max_bin=63,learning_rate=.045,seed=3809)
    def train_tree(features,labels,objective):
        return lgb.train({**pars,'objective':objective},lgb.Dataset(features,label=labels),num_boost_round=60)
    market=train_tree(x,y>0,'binary')
    centered=np.concatenate([(d.returns[d.sample]>0).astype(float)-(d.returns[np.isfinite(d.returns)]>0).mean() for d in train])
    stock=train_tree(x[:,:-10],centered,'regression')
    scores=[]; all_values=[]
    for d in cal:
        s,_=score(market,stock,d)
        scores.append(s[d.sample]);all_values.append(moments(d.returns[d.sample],d.terminal[d.sample]))
    scores=np.concatenate(scores);values=np.concatenate(all_values)
    centers=[]; estimates=[]
    for group in np.array_split(np.argsort(scores,kind='stable'),12):
        centers.append(scores[group].mean())
        estimates.append((values[group].sum(axis=0)+320*values.mean(axis=0))/(len(group)+320))
    centers,idx=np.unique(centers,return_index=True)
    audit=dict(trainThrough=train[-1].due,calibrationFrom=cal[0].origin,calibrationThrough=cal[-1].due,cutoff=cutoff)
    return (market,stock),centers,np.asarray(estimates)[idx],audit


def score(market,stock,day):
    relative=stock.predict(day.x[:,:-10],num_threads=3)
    relative-=relative.mean()
    return market.predict(day.x,num_threads=3)+RULE['withinDateWeight']*relative,relative


def top(rows,cap):
    ordered=sorted(rows,key=lambda r:(-r[0],-r[1]))
    if len(ordered)>cap and ordered[cap-1][:2]==ordered[cap][:2]:
        cutoff=ordered[cap][:2]
        ordered=[r for r in ordered[:cap] if r[:2]!=cutoff]
    return [(i,p) for _,_,i,p in ordered[:cap]]


def shortlist(model,day,symbols,permitted=None):
    trees,centers,estimates,_=model
    raw,relative=score(*trees,day)
    up,down,gain,loss,terminal=np.stack([np.interp(raw,centers,col) for col in estimates.T])
    cost=RULE['roundTripCost']
    net=gain-loss-cost
    rows=[]
    for i in np.flatnonzero((up>=RULE['minProbability'])&(net>0)&(relative>0)):
        s=symbols[day.ids[i]];close=float(day.close[i])
        if permitted is not None and (s not in permitted or abs(close-permitted[s])>.005):
            continue
        trigger=math.ceil((close-1e-8)*100)/100
        cap=math.floor((min(close*(1+RULE['maxPremium']),close*(1+terminal[i])/(1+cost))+1e-8)*100)/100
        invalid=math.floor(close*(1-np.clip(1.5*day.vol[i],.01,.06))*100)/100
        if cap>trigger and 0<invalid<trigger:
            rows.append((float(net[i]),float(raw[i]),int(i),
                         dict(symbol=s,close=close,breakout=trigger,maxAsk=cap,invalidation=invalid,
                              probability=float(up[i]),avgWin=float(gain[i]/up[i]),avgLoss=float(loss[i]/down[i]) if down[i] else None,
                              expectedNet=float(net[i]))))
    return top(rows,RULE['cap'])
