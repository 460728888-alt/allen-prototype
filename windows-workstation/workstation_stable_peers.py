"""Price peers with reproducible integer sufficient statistics across native BLAS thread counts."""
from collections import deque

import numpy as np

from workstation_calendar_breadth import market_design
from workstation_crossmarket_study import context
from workstation_direction_study import nonflat
from workstation_filing_history import filing_features
from workstation_margin_factors import known_margin,snapshot as margin_snapshot
from workstation_market_factors import FACTORS,snapshot
from workstation_peer_disclosure import PROTOCOL as PARENT,PeerDisclosure
from workstation_relative_rank import design,stock_ranks


VERSION="stable-peer-disclosure-v2"
PROTOCOL=dict(parent=PARENT,members=8,quantization=10000,correlationGrid=1000000,
              selection="First eight registered seeds; no seed selection. Rank ties by ordered stock index.",
              invariance="Integer-valued float64 dot products stay below 2**53. Round correlations to one part per million.")


def neighbors(tape):
    raw=np.asarray(tape,dtype=np.float64).T
    observed=np.isfinite(raw).astype(np.float64)
    if np.any(np.abs(raw[np.isfinite(raw)])>.20001):
        raise ValueError("Residual return outside the fixed graph bounds")
    z=np.rint(np.nan_to_num(raw)*PROTOCOL["quantization"])
    count=observed@observed.T
    sums=z@observed.T
    squares=(z*z)@observed.T
    cov=count*(z@z.T)-sums*sums.T
    var=np.maximum(0,count*squares-sums*sums)
    scale=np.sqrt(var*var.T)
    valid=(count>=PARENT["minPaired"])&(scale>0)
    cor=np.divide(cov,scale,out=np.zeros_like(cov),where=valid)
    # Make both ordering and weights independent of insignificant floating-point variations.
    grid=np.rint(np.clip(cor,-1,1)*PROTOCOL["correlationGrid"]).astype(np.int32)
    grid[~valid]=-2*PROTOCOL["correlationGrid"];np.fill_diagonal(grid,-2*PROTOCOL["correlationGrid"])
    k=min(PARENT["peers"],len(raw))
    ids=np.argsort(-grid,axis=1,kind="stable")[:,:k]
    w=np.maximum(0,np.take_along_axis(grid,ids,axis=1)).astype(np.float32)/PROTOCOL["correlationGrid"]
    return ids,w.astype(np.float32)


def add_peer_features(days,sessions,size,ranks,filings):
    positions={s:i for i,s in enumerate(sessions)}
    history=deque(maxlen=PARENT["correlationSessions"]);result={}
    prior=None;month=None;graph=None
    for d in days:
        i=positions[d.origin]
        if prior is None or i!=prior+1:
            history.clear();month=None;graph=None
        if month!=d.origin[:7] and len(history)>=PARENT["minPaired"]:
            graph=neighbors(history);month=d.origin[:7]
        x=d.equity[:,(0,1,2,3,8,9,12)]
        peers=np.full_like(x,np.nan);degree=np.zeros(len(x),dtype=np.float32)
        if graph is not None:
            ids,w=(v[d.indices] for v in graph)
            values=np.full((size,x.shape[1]),np.nan,dtype=np.float32)
            values[d.indices]=x;others=values[ids]
            mass=(np.isfinite(others)*w[:,:,None]).sum(axis=1)
            total=(np.nan_to_num(others)*w[:,:,None]).sum(axis=1)
            peers=np.divide(total,mass,out=peers,where=mass>0)
            degree=(w>0).mean(axis=1)
        result[d.origin]=np.column_stack((ranks.pop(d.origin),stock_ranks(peers),stock_ranks(x-peers),
                                         degree,filings.pop(d.origin))).astype(np.float32)
        residual=np.full(size,np.nan,dtype=np.float32)
        residual[d.indices]=np.clip(d.equity[:,0]-np.median(d.equity[:,0]),-.2,.2)
        history.append(residual);prior=i
    return result


class StablePeerDisclosure(PeerDisclosure):
    def __init__(self,days,sessions,symbols,today):
        self.days=days
        filings,self.coverage,_=filing_features(days,symbols,today)
        ranks=design(days,sessions,len(symbols))
        self.equity=add_peer_features(days,sessions,len(symbols),ranks,filings)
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
            self.market[d.origin]=np.concatenate((self.market[d.origin],foreign[d.origin],known_margin(margin,sessions,d.origin))).astype(np.float32)
