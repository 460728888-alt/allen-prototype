"""Five-session opportunity model. Rank from information at the signal close only."""
from dataclasses import dataclass
from functools import partial
import math

import lightgbm as lgb
import numpy as np

from workstation_direction_history import LONG_CACHE,LONG_PERIOD
from workstation_direction_study import archived_bars,local_bars,one_day
from workstation_forward import read
from workstation_market_factors import snapshot
from workstation_relative_rank import stock_ranks
from workstation_recent_challenge import ROOT as RECENT, PERIOD
from workstation_early_history import INDICES

VERSION="next-open-watch-five-v1"
RULE=dict(version=VERSION,horizon=5,cap=5,trainingDates=504,calibrationDates=80,
          minTrainingDates=220,samplePerDay=128,refit=35,minProbability=.52,
          roundTripCost=.002,maxPremium=.02,volumeMultiple=1.3,volumeMinutes=5,
          maxQuoteAgeSeconds=90,maxOpeningPremium=.02)


@dataclass
class Day:
    origin:str
    entry:str|None
    due:str|None
    ids:np.ndarray
    close:np.ndarray
    vol:np.ndarray
    x:np.ndarray
    returns:np.ndarray
    terminal:np.ndarray
    sample:np.ndarray


def panel(dates,symbols,loader):
    pos={d:i for i,d in enumerate(dates)}
    cube=np.full((len(dates),len(symbols),5),np.nan)
    for j,symbol in enumerate(symbols):
        for trade_day,bars in loader(symbol):
            i=pos.get(trade_day)
            if i is not None:
                if np.isfinite(cube[i,j,0]):
                    raise ValueError("Duplicate stock bar")
                cube[i,j]=bars
    result=[]
    for i in range(20,len(dates)):
        # Build features with a strictly past-only array, even in historical replay.
        d=one_day(cube[i-20:i+1],None,np.arange(len(symbols)),dates[i],None)
        if d is None:
            continue
        ids=d.indices
        x=np.column_stack((d.equity,stock_ranks(d.equity[:,[0,3,8,9,11]]),
                           np.broadcast_to(d.market,(len(ids),len(d.market))))).astype('float32')
        y=np.full(len(ids),np.nan)
        terminal=y.copy()
        if i+5<len(dates):
            f=cube[i+1:i+6,ids]
            # A single-price or zero-volume entry/exit cannot establish a fill from daily bars.
            good=(np.isfinite(f[:,:,0])&(f[:,:,0]>0)).all(axis=0)
            for end in (f[0],f[-1]):
                good &= np.isfinite(end).all(axis=1)&(end[:,1:]>0).all(axis=1)&(end[:,2]>end[:,3])
            y[good]=f[-1,good,0]/f[0,good,1]-1
            terminal[good]=f[-1,good,0]/d.closes[good]-1
        ok=np.flatnonzero(np.isfinite(y))
        rng=np.random.default_rng(int(d.origin.replace('-',''))+3809)
        sample=rng.choice(ok,min(len(ok),RULE["samplePerDay"]),replace=False)
        result.append(Day(d.origin,dates[i+1] if i+1<len(dates) else None,
                          dates[i+5] if i+5<len(dates) else None,ids,d.closes,d.equity[:,3],x,y,terminal,sample))
    return result


def history(data,market,symbols,calendar):
    # Historical index files exist in the verified fixed archive. The current calendar
    # supplies sessions for the local release; feature/return windows never cross files.
    warm_dates=sorted(set().union(*(set(snapshot(n,"2026-12-04")[0]) for n in ("shanghai","shenzhen"))))
    warm_dates=[d for d in warm_dates if "2021-01-01"<=d<"2024-01-01"]
    recent_dates=sorted({d for s in INDICES for d,_ in archived_bars(s,RECENT/"indices",PERIOD)})
    warm=panel(warm_dates,symbols,partial(archived_bars,folder=LONG_CACHE,period=LONG_PERIOD))
    recent=panel(recent_dates,symbols,partial(archived_bars,folder=RECENT,period=PERIOD))
    local_dates=[d for d in calendar if d<=market['dataThrough']]
    local=panel(local_dates,symbols,lambda s:local_bars(data,s,market))
    if not warm or not recent or not local or local[-1].origin!=market['dataThrough']:
        raise ValueError("Missing evidence for entry study")
    days=[d for d in warm if d.due and d.due<recent[0].origin]
    days.extend(d for d in recent if d.due and d.due<local[0].origin)
    days.extend(local)
    if [d.origin for d in days]!=sorted({d.origin for d in days}):
        raise ValueError("Overlapping input archives")
    return days


def sampled(days):
    return tuple(np.concatenate([getattr(d,k)[d.sample] for d in days]) for k in ('x','returns','terminal'))


def moments(y,terminal):
    return np.stack((y>0,y<0,np.maximum(y,0),np.maximum(-y,0),terminal),axis=1)


def fit(days,cutoff):
    past=[d for d in days if d.due and d.due<cutoff and len(d.sample)>=20]
    cal=past[-RULE['calibrationDates']:]
    train=[d for d in past if d.due<cal[0].origin][-RULE['trainingDates']:] if cal else []
    if len(train)<RULE['minTrainingDates'] or len(cal)!=RULE['calibrationDates']:
        raise ValueError("Insufficient matured entry history")
    x,y,_=sampled(train)
    booster=lgb.train(dict(objective='binary',num_threads=3,deterministic=True,force_col_wise=True,
                           verbosity=-1,num_leaves=9,min_data_in_leaf=160,max_bin=63,learning_rate=.045,seed=3809),
                      lgb.Dataset(x,label=(y>0).astype(float)),num_boost_round=60)
    x,y,terminal=sampled(cal)
    scores=booster.predict(x,num_threads=3)
    values=moments(y,terminal)
    centers=[]; estimates=[]
    for group in np.array_split(np.argsort(scores,kind="stable"),12):
        centers.append(scores[group].mean())
        estimates.append((values[group].sum(axis=0)+320*values.mean(axis=0))/(len(group)+320))
    centers,idx=np.unique(centers,return_index=True)
    return booster,centers,np.asarray(estimates)[idx],dict(trainThrough=train[-1].due,calibrationFrom=cal[0].origin,
                                                          calibrationThrough=cal[-1].due,cutoff=cutoff)


def shortlist(model,day,symbols,permitted=None):
    booster,centers,estimates,_=model
    raw=booster.predict(day.x,num_threads=3)
    up,down,gain,loss,terminal=np.stack([np.interp(raw,centers,col) for col in estimates.T])
    cost=RULE['roundTripCost']
    net=gain-loss-cost
    selected=[]
    order=np.lexsort((day.ids,-raw,-net))
    for i in order:
        s=symbols[day.ids[i]]
        close=float(day.close[i])
        if permitted is not None and (s not in permitted or abs(close-permitted[s])>.005):
            continue
        if up[i]<RULE['minProbability'] or net[i]<=0:
            continue
        # Prices on the scoring tape may be adjusted. Live prices have an independent raw-close match.
        trigger=math.ceil((close-1e-8)*100)/100
        cap=math.floor((min(close*(1+RULE['maxPremium']),close*(1+terminal[i])/(1+cost))+1e-8)*100)/100
        invalid=math.floor(close*(1-np.clip(1.5*day.vol[i],.01,.06))*100)/100
        if cap<=trigger or not 0<invalid<trigger:
            continue
        selected.append((int(i),dict(symbol=s,close=close,breakout=trigger,maxAsk=cap,invalidation=invalid,
                                     probability=float(up[i]),avgWin=float(gain[i]/up[i]) if up[i]>0 else None,
                                     avgLoss=float(loss[i]/down[i]) if down[i]>0 else None,expectedNet=float(net[i]))))
        if len(selected)==RULE['cap']:
            break
    return selected
