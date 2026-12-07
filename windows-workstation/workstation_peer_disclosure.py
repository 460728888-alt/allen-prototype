"""Nonlinear five-session market and stock forecasts from price peers and dated public filings."""
from collections import deque
from pathlib import Path

import lightgbm as lgb
import numpy as np

from workstation_calendar_breadth import market_design
from workstation_crossmarket_study import context
from workstation_direction_study import nonflat
from workstation_filing_history import filing_features
from workstation_margin_factors import known_margin, snapshot as margin_snapshot
from workstation_market_factors import FACTORS, snapshot
from workstation_relative_rank import design, stock_ranks


VERSION="peer-disclosure-bag-v1"
PROTOCOL=dict(refit=35,horizon=5,threshold=.5,history=1250,minDates=370,halfLife=504,
              correlationSessions=96,minPaired=70,peers=16,dailyStockSample=120,bagBlock=20,
              blockFraction=.8,marketRounds=96,stockRounds=120,marketBlend=.35,stockBlend=.35,
              maxMarketChange=.10,maxStockChange=.12,seedStart=10891,maxMembers=24,
              stop="largest prefix of complete passes across all registered folds before time limit",
              gate="60% over the complete historical denominator plus independent settled evidence",
              data="published filings available strictly before origin; US and HK previous close; two-session lag on margin")


def neighbors(tape):
    # Pearson correlation on pair-specific overlapping observations, after subtracting the market each date.
    v=np.array(tape,dtype=np.float32).T
    seen=np.isfinite(v).astype(np.float32)
    z=np.nan_to_num(v)
    n=seen@seen.T
    mean=z@seen.T/np.maximum(n,1)
    var=(z*z)@seen.T/np.maximum(n,1)-mean*mean
    cov=z@z.T/np.maximum(n,1)-mean*mean.T
    den=np.sqrt(np.maximum(0,var)*np.maximum(0,var.T))
    cor=np.divide(cov,den,out=np.full_like(cov,-np.inf),where=(n>=PROTOCOL["minPaired"])&(den>1e-8))
    np.fill_diagonal(cor,-np.inf)
    k=min(PROTOCOL["peers"],len(v))
    ids=np.argsort(-cor,axis=1,kind="stable")[:,:k]
    w=np.maximum(0,np.take_along_axis(cor,ids,axis=1))
    return ids,w


def peer_features(days,sessions,size):
    pos={d:i for i,d in enumerate(sessions)}
    history=deque(maxlen=PROTOCOL["correlationSessions"])
    last=None;month=None;graph=None;result={}
    columns=(0,1,2,3,8,9,12)
    for d in days:
        i=pos[d.origin]
        if last is None or i!=last+1:
            history.clear();graph=None;month=None
        if month!=d.origin[:7] and len(history)>=PROTOCOL["minPaired"]:
            graph=neighbors(history)
            month=d.origin[:7]
        x=d.equity[:,columns]
        peer=np.full_like(x,np.nan)
        degree=np.zeros(len(x),dtype=np.float32)
        if graph is not None:
            ids,weights=(part[d.indices] for part in graph)
            rows=np.full((size,len(columns)),np.nan,dtype=np.float32)
            rows[d.indices]=x
            others=rows[ids]
            valid=np.isfinite(others)
            mass=(weights[:,:,None]*valid).sum(axis=1)
            sums=(np.nan_to_num(others)*weights[:,:,None]).sum(axis=1)
            peer=np.divide(sums,mass,out=peer,where=mass>0)
            degree=(weights>0).mean(axis=1).astype(np.float32)
        result[d.origin]=np.column_stack((stock_ranks(peer),stock_ranks(x-peer),degree)).astype(np.float32)
        r=np.full(size,np.nan,dtype=np.float32)
        r[d.indices]=np.clip(d.equity[:,0]-np.median(d.equity[:,0]),-.2,.2)
        history.append(r);last=i
    return result


class PeerDisclosure:
    def __init__(self,days,sessions,symbols,today):
        self.days=days
        ranks=design(days,sessions,len(symbols))
        peers=peer_features(days,sessions,len(symbols))
        filings,self.coverage,_=filing_features(days,symbols,today)
        self.equity={d.origin:np.column_stack((ranks[d.origin],peers[d.origin],filings[d.origin])).astype(np.float32)
                     for d in days}
        self.labeled={}
        for d in days:
            ok=nonflat(d)
            if ok.sum()>=20:
                up=(d.outcome[ok]>0).astype(np.float32)
                self.labeled[d.origin]=(np.flatnonzero(ok),up,float(up.mean()))
        self.market=market_design(days,sessions)
        foreign,_=context(days,{name:snapshot(name,today) for name in FACTORS})
        margin=margin_snapshot(today)
        for d in days:
            self.market[d.origin]=np.concatenate((self.market[d.origin],foreign[d.origin],
                                                 known_margin(margin,sessions,d.origin))).astype(np.float32)

    def fit(self,cutoff,seed):
        p=PROTOCOL
        history=[d for d in self.days if d.due and d.due<cutoff and d.origin in self.labeled][-p["history"]:]
        if len(history)<p["minDates"] or history[-1].due>=cutoff:
            raise ValueError("Not enough matured dates")
        rng=np.random.default_rng(seed)
        group=(np.arange(len(history))+rng.integers(p["bagBlock"]))//p["bagBlock"]
        blocks=np.unique(group)
        selected=rng.choice(blocks,round(p["blockFraction"]*len(blocks)),replace=False)
        dates=np.flatnonzero(np.isin(group,selected))
        x_market=[];y_market=[];w_market=[];x_stock=[];y_stock=[];w_stock=[]
        for i in dates:
            d=history[i];ok,up,share=self.labeled[d.origin]
            picked=rng.choice(len(ok),min(p["dailyStockSample"],len(ok)),replace=False)
            w=2**((i+1-len(history))/p["halfLife"])
            m=self.market[d.origin]
            x_market.append(m);y_market.append(share);w_market.append(w)
            stock=self.equity[d.origin][ok[picked]]
            # Interactions can condition on broad contemporaneous price action without using the future breadth label.
            state=np.broadcast_to(d.market[[3,4,5,6,7]],(len(stock),5))
            x_stock.append(np.column_stack((stock,state)));y_stock.append(up[picked]-share)
            w_stock.append(np.full(len(picked),w*p["dailyStockSample"]/len(picked)))
        params=dict(objective="regression",metric="None",learning_rate=.035,verbosity=-1,num_threads=4,
                    deterministic=True,force_col_wise=True,lambda_l2=8.,feature_fraction=.7,max_bin=63,seed=seed)
        mar=lgb.train(dict(params,num_leaves=6,min_data_in_leaf=32),
                      lgb.Dataset(np.stack(x_market),label=y_market,weight=w_market),num_boost_round=p["marketRounds"])
        stk=lgb.train(dict(params,num_leaves=15,min_data_in_leaf=160),
                      lgb.Dataset(np.concatenate(x_stock),label=np.concatenate(y_stock),weight=np.concatenate(w_stock)),
                      num_boost_round=p["stockRounds"])
        return mar,stk,history[-1].due

    def predict(self,fit,day,control):
        market=float(fit[0].predict(self.market[day.origin][None,:],num_threads=1)[0])
        s=self.equity[day.origin]
        state=np.broadcast_to(day.market[[3,4,5,6,7]],(len(s),5))
        rel=fit[1].predict(np.column_stack((s,state)),num_threads=1)
        m=np.clip(PROTOCOL["marketBlend"]*(market-control.mean()),-PROTOCOL["maxMarketChange"],PROTOCOL["maxMarketChange"])
        r=np.clip(PROTOCOL["stockBlend"]*(rel-rel.mean()-control+control.mean()),-PROTOCOL["maxStockChange"],PROTOCOL["maxStockChange"])
        return np.clip(control+m+r,.01,.99)
