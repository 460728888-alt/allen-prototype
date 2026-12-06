"""Immutable public financial statement rows with conservative availability dates."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from functools import partial
import gzip
import hashlib
import json
import os
import re
import time
from urllib.parse import urlencode
from urllib.request import Request,urlopen
from uuid import uuid4

import numpy as np
from scipy.stats import rankdata
from workstation_data import PRIVATE

ROOT=PRIVATE/"direction-history"/"financial-statements"
ENDPOINT="https://datacenter-web.eastmoney.com/api/data/v1/get"
TABLE="RPT_LICO_FN_CPD"
COLUMNS=("SECUCODE","SECURITY_CODE","REPORTDATE","NOTICE_DATE","UPDATE_DATE","EITIME",
         "WEIGHTAVG_ROE","YSTZ","SJLTZ","MGJYXJJE","BPS","BASIC_EPS")


def groups(symbols,through):
    date.fromisoformat(through)
    if symbols!=sorted(set(symbols)) or not all(re.fullmatch(r"\d{6}\.(SZ|SS)",s) for s in symbols):
        raise ValueError("Unexpected filing universe")
    for i in range(0,len(symbols),8):
        chunk=symbols[i:i+8]
        key=hashlib.sha256(",".join(chunk).encode()).hexdigest()[:24]
        yield ROOT/through/(key+".json.gz"),chunk


def acquire(through,item):
    path,symbols=item
    if path.is_file():
        return path
    codes={s.replace(".SS",".SH") for s in symbols}
    listed=",".join('"'+s+'"' for s in sorted(codes))
    filters=f"(SECUCODE in ({listed}))(REPORTDATE>='2010-01-01')(REPORTDATE<='{through}')"
    rows=[]; pages=1; page=1; count=None
    while page<=pages:
        params=dict(reportName=TABLE,columns=",".join(COLUMNS),filter=filters,sortColumns="SECUCODE,REPORTDATE",
                    sortTypes="1,1",pageNumber=page,pageSize=500)
        url=ENDPOINT+"?"+urlencode(params)
        for attempt in range(3):
            try:
                with urlopen(Request(url,headers={"User-Agent":"Mozilla/5.0","Referer":"https://data.eastmoney.com/"}),
                             timeout=20) as f:
                    doc=json.load(f)
                break
            except (OSError,ValueError):
                if attempt==2:
                    raise
                time.sleep(1+attempt)
        if doc.get("code")==9201 and not rows and page==1:
            count=0
            break
        if not doc.get("success"):
            raise ValueError("Filing service did not return a complete result")
        part=doc["result"]
        if count is not None and (part["count"]!=count or part["pages"]!=pages):
            raise ValueError("Filing pagination changed during download")
        count,pages=part["count"],part["pages"]
        for r in part["data"]:
            if r["SECUCODE"] not in codes or r["SECURITY_CODE"]!=r["SECUCODE"][:6]:
                raise ValueError("Filing identifier changed")
            rows.append([r[k] for k in COLUMNS])
        page+=1
    if len(rows)!=count or len({(r[0],r[2]) for r in rows})!=count:
        raise ValueError("Duplicate or missing filing rows")
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp=path.with_name(uuid4().hex+".tmp")
    try:
        with gzip.open(tmp,"xt",encoding="utf8",compresslevel=4) as f:
            json.dump(dict(table=TABLE,endpoint=ENDPOINT,through=through,symbols=symbols,columns=COLUMNS,
                           fetched=datetime.now(timezone.utc).isoformat(),rows=rows),f,separators=(",",":"),allow_nan=False)
        try:
            os.link(tmp,path)
        except FileExistsError:
            pass
    finally:
        tmp.unlink(missing_ok=True)
    return path


def snapshot(symbols,through):
    items=list(groups(symbols,through))
    with ThreadPoolExecutor(max_workers=3) as workers:
        return list(workers.map(partial(acquire,through),items))


def filing_event(row):
    _,_,period,notice,update,entered,*metrics=row
    if not all(isinstance(x,str) and x for x in (period,notice,update,entered)):
        return None
    p,n,u,e=(date.fromisoformat(x[:10]) for x in (period,notice,update,entered))
    if n<p:
        raise ValueError("Filing predates its reporting period")
    roe,sales,profit,cash,book,eps=np.asarray(metrics,dtype=float)
    if not np.isfinite(book) or book<=0:
        book=np.nan
    values=np.array([roe,sales,profit,cash/book,eps/book])
    values[~np.isfinite(values)]=np.nan
    return max(n,u,e).isoformat(),p.toordinal(),values


def filing_features(days,symbols,through):
    positions={s:i for i,s in enumerate(symbols)}
    events=[]; raw=0
    for path,chunk in groups(symbols,through):
        with gzip.open(path,"rt",encoding="utf8") as f:
            part=json.load(f)
        if (part["table"]!=TABLE or part["columns"]!=list(COLUMNS) or part["symbols"]!=chunk or
                part["through"]!=through or part["endpoint"]!=ENDPOINT):
            raise ValueError("Filing snapshot mismatch")
        for row in part["rows"]:
            raw+=1
            event=filing_event(row)
            if event:
                known,period,values=event
                symbol=row[0].replace(".SH",".SS")
                if symbol not in chunk or symbol[:6]!=row[1]:
                    raise ValueError("Unexpected cached filing")
                events.append((known,period,positions[symbol],values))
    events.sort(key=lambda e:e[:3])
    periods=np.zeros(len(symbols),dtype=int)
    active=np.full((len(symbols),5),np.nan)
    out={}; coverage={}; i=0
    for d in days:
        while i<len(events) and events[i][0]<d.origin:
            _,p,s,values=events[i]
            if p>=periods[s]:
                active[s]=values; periods[s]=p
            i+=1
        recent=(date.fromisoformat(d.origin).toordinal()-periods[d.indices])<=550
        x=active[d.indices].copy()
        x[~recent]=np.nan
        count=np.isfinite(x).sum(axis=0)
        ranks=(rankdata(x,axis=0,nan_policy="omit")-.5)/np.maximum(count,1)-.5
        ranks[:,count<10]=np.nan
        coverage[d.origin]=int(np.isfinite(ranks).any(axis=1).sum())
        out[d.origin]=np.nan_to_num(ranks,nan=0).astype("float32")
    return out,coverage,raw


if __name__=="__main__":
    from workstation_data import active_site
    from workstation_forward import read
    market=read(active_site()/"data/market.json")
    symbols=sorted({s["symbol"] for s in market["stocks"] if s["data"]["state"]=="ok"})
    paths=snapshot(symbols,market["dataThrough"])
    print("Archived",len(paths),"public filing groups for",len(symbols),"stocks")
