"""Index gap, session pressure and participation known at an A-share close."""
from bisect import bisect_left, bisect_right
from datetime import date, datetime, timedelta, timezone
import gzip
import json

import numpy as np

from workstation_market_factors import FACTORDIR, FACTORS, MAINLAND, SOURCES


def session_tape(name, through):
    with gzip.open(FACTORDIR / (through+"-"+name+".json.gz"), "rt", encoding="utf8") as f:
        chart = json.load(f)["chart"]
    symbol,currency,zone = SOURCES[name]
    if (chart["meta"]["symbol"],chart["meta"]["currency"],chart["meta"]["exchangeTimezoneName"]) != (symbol,currency,zone):
        raise ValueError("Index source mismatch")
    tz = timezone(timedelta(hours=8)) if zone in ("Asia/Shanghai","Asia/Hong_Kong") else timezone.utc
    dates = [datetime.fromtimestamp(t,tz).date().isoformat() for t in chart["timestamp"]]
    if dates!=sorted(set(dates)):
        raise ValueError("Duplicate or unordered index session")
    q=chart["indicators"]["quote"][0]
    op,hi,lo,cl,vol=[np.array(q[k],dtype=float) for k in ("open","high","low","close","volume")]
    if not all(len(col)==len(dates) for col in (op,hi,lo,cl,vol)):
        raise ValueError("Index series length differs")
    valid=(lo>0)&(lo<=np.minimum(op,cl))&(hi>=np.maximum(op,cl))
    cl=np.where(valid,cl,np.nan)
    with np.errstate(invalid="ignore",divide="ignore"):
        gap=np.log(op/np.r_[np.nan,cl[:-1]])
        inside=np.log(cl/op)
        pressure=np.divide(2*cl-hi-lo,hi-lo,out=np.zeros(len(cl)),where=hi>lo)
        ranges=np.log(hi/lo)
    values=np.column_stack((gap,inside,pressure,ranges,vol))
    values[~valid]=np.nan
    values[(vol<=0)|~np.isfinite(vol),4]=np.nan
    # Each summary ends on the observed session, including the current session's
    # volume only in the numerator of the volume surprise.
    vector=np.full((len(dates),8),np.nan)
    for j in range(20,len(dates)):
        v=values[j]
        if np.isfinite(v[:4]).all():
            vector[j,:4]=v[:4]
        wk=values[j-4:j+1,:3]
        vector[j,4:7]=wk.mean(axis=0)
        history=values[j-20:j,4]
        if np.isfinite(v[4]) and np.isfinite(history).sum()>=15:
            vector[j,7]=np.log(v[4]/np.nanmedian(history))
    return dates,vector


def asof(tape, origin, mainland):
    dates,values=tape
    j=(bisect_right if mainland else bisect_left)(dates,origin)-1
    if j<0 or (date.fromisoformat(origin)-date.fromisoformat(dates[j])).days>12:
        return np.full(values.shape[1],np.nan)
    return values[j]


def add_session_factors(days, context, n_local, through):
    tapes={n:session_tape(n,through) for n in FACTORS}
    for d in days:
        local=[]; foreign=[]
        for n,tape in tapes.items():
            (local if n in MAINLAND else foreign).extend(asof(tape,d.origin,n in MAINLAND))
        # Stock returns on open-to-close versus overnight, using only price bars at origin.
        x=d.equity
        for col in (8,9):
            v=x[np.isfinite(x[:,col]),col]
            local.extend((np.median(v),np.mean(v>0),np.mean(v<-.025)) if len(v) else (np.nan,)*3)
        z=context[d.origin]
        context[d.origin]=np.r_[z[:n_local],local,z[n_local:],foreign]
    return n_local+len(local)
