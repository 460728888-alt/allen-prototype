"""Five-session forecasts from block-bagged market breadth and stock-relative returns."""
from calendar import monthrange
from dataclasses import dataclass
from datetime import date

import lightgbm as lgb
import numpy as np

from workstation_direction_study import nonflat
from workstation_forecasts import CALENDAR_METHODS
from workstation_relative_rank import RelativeRankStudy


PROTOCOL = dict(primary="calendar_stock", control="rank_control", horizon=5, threshold=.5,
                refitOrigins=35, history=1250, halfLife=504, minimumDates=370,
                block=20, blockFraction=.75, marketMembers=16, stockMembers=8,
                stockDrawsPerDate=96, marketRounds=64, stockRounds=56,
                marketBlend=.4, stockBlend=.35, maxMarketChange=.10,
                seed=31207, newHistoricalWindows=[["2012-03-01","2013-08-30"]],
                marketTarget="fraction up per origin", stockTarget="up minus same-origin fraction up")


def origin_calendar(day, previous):
    here=date.fromisoformat(day)
    end=monthrange(here.year,here.month)[1]
    # Calendar features are known at the close, including the gap since the preceding session.
    return [np.sin(2*np.pi*here.weekday()/5),np.cos(2*np.pi*here.weekday()/5),
            np.sin(2*np.pi*(here.month-1)/12),np.cos(2*np.pi*(here.month-1)/12),
            here.day/end, min(7,end-here.day),min(7,here.day-1),
            min(14,(here-date.fromisoformat(previous)).days) if previous else np.nan]


def market_design(days, sessions):
    position={s:i for i,s in enumerate(sessions)}
    tape={}
    result={}
    for d in days:
        i=position[d.origin]
        x=d.equity
        breadth=np.array([*d.market[3:6],np.median(x[:,0]),np.median(x[:,3]),
                          np.mean(x[:,0]>.05),np.mean(x[:,0]<-.05)])
        tape[i]=breadth
        averages=[]
        for length in (5,20):
            history=[tape[j] for j in range(i-length+1,i+1) if j in tape]
            averages.extend(np.mean(history,axis=0) if len(history)==length else np.full(len(breadth),np.nan))
        result[d.origin]=np.array([*d.market,*breadth,*averages,
                                    *origin_calendar(d.origin,sessions[i-1] if i else None)],dtype=np.float32)
    return result


def block_sample(n, rng):
    block=PROTOCOL["block"]
    # A shifted partition lets successive bags omit different contiguous stretches of origins.
    groups=(np.arange(n)+rng.integers(block))//block
    distinct=np.unique(groups)
    keep=rng.choice(distinct,size=max(1,round(len(distinct)*PROTOCOL["blockFraction"])),replace=False)
    return np.flatnonzero(np.isin(groups,keep))


def tree(x,y,weights,seed,stock):
    params=dict(objective="regression",metric="None",verbosity=-1,learning_rate=.045,
                num_leaves=11 if stock else 5,min_data_in_leaf=160 if stock else 32,
                feature_fraction=.8,max_bin=31,lambda_l2=6.,deterministic=True,
                force_col_wise=True,num_threads=3,seed=seed)
    data=lgb.Dataset(x,label=y,weight=weights)
    return lgb.train(params,data,num_boost_round=PROTOCOL["stockRounds" if stock else "marketRounds"])


@dataclass
class Fit:
    parent: object
    market: list
    stock: list


class CalendarBreadthStudy(RelativeRankStudy):
    names=CALENDAR_METHODS

    def __init__(self,days,sessions,size):
        super().__init__(days,sessions,size)
        self.market_features=market_design(days,sessions)
        self.examples={}

    def example(self,d):
        if d.origin not in self.examples:
            valid=np.flatnonzero(nonflat(d))
            up=(d.outcome[valid]>0).astype(np.float32)
            self.examples[d.origin]=(valid,up,float(up.mean()))
        return self.examples[d.origin]

    def fit_outer(self,days,cutoff,combine):
        parent,_,_,boundary,majority=super().fit_outer(days,cutoff,combine)
        history=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20][-PROTOCOL["history"]:]
        if len(history)<PROTOCOL["minimumDates"] or max(d.due for d in history)>=cutoff:
            raise ValueError("Insufficient purged dates")
        x=np.stack([self.market_features[d.origin] for d in history])
        observed=[self.example(d) for d in history]
        shares=np.array([row[2] for row in observed])
        time=np.exp2((np.arange(len(history))+1-len(history))/PROTOCOL["halfLife"])
        market=[];stock=[]
        for m in range(PROTOCOL["marketMembers"]):
            seed=PROTOCOL["seed"]+m
            rng=np.random.default_rng(seed)
            subset=block_sample(len(history),rng)
            market.append(tree(x[subset],shares[subset],time[subset],seed,False))
            if m>=PROTOCOL["stockMembers"]:
                continue
            fx=[];fy=[];fw=[]
            for j in subset:
                valid,up,share=observed[j]
                chosen=rng.choice(len(valid),min(len(valid),PROTOCOL["stockDrawsPerDate"]),replace=False)
                values=self.features[history[j].origin][valid[chosen]]
                fx.append(values);fy.append(up[chosen]-share)
                fw.append(np.full(len(chosen),time[j]*PROTOCOL["stockDrawsPerDate"]/len(chosen)))
            stock.append(tree(np.concatenate(fx),np.concatenate(fy),np.concatenate(fw),seed,True))
        audit=dict(dates=len(history),through=boundary,marketMembers=len(market),stockMembers=len(stock))
        return Fit(parent,market,stock),np.array([0.,0.,1.]),[audit],boundary,majority

    def components(self,fit,d):
        control=super().components(fit.parent,d)[:,-1]
        x=self.market_features[d.origin][None,:]
        breadth=float(np.mean([m.predict(x,num_threads=1)[0] for m in fit.market]))
        shift=np.clip(PROTOCOL["marketBlend"]*(breadth-control.mean()),
                      -PROTOCOL["maxMarketChange"],PROTOCOL["maxMarketChange"])
        timed=control+shift
        residual=np.mean([m.predict(self.features[d.origin],num_threads=1) for m in fit.stock],axis=0)
        adjustment=residual-residual.mean()-(control-control.mean())
        result=timed+PROTOCOL["stockBlend"]*adjustment
        return np.column_stack((control,np.clip(timed,.01,.99),np.clip(result,.01,.99)))
