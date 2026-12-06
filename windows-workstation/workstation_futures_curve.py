"""Lagged CSI 300 futures term structure from dated CFFEX contract records."""
from bisect import bisect_left
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import csv
import hashlib
import io
import os
import re
from urllib.request import Request,urlopen
from uuid import uuid4
import zipfile
from xml.etree import ElementTree
import numpy as np
from workstation_data import PRIVATE
from workstation_breadth_path import BreadthPathStudy

ROOT=PRIVATE/"direction-history"/"cffex-if"
BASE="http://www.cffex.com.cn/sj/"
PARAMETERS=dict(product="IF",lagSessions=1,changes=[5,20],columns=["frontSpread","farSpread","frontVolume","frontInterest","turnover","settlementMove"],
                additionalTest=["2012-02-08","2013-08-30"])


def fetch(item):
    path,url=item
    if path.exists():
        return path
    path.parent.mkdir(parents=True,exist_ok=True)
    with urlopen(Request(url,headers={"User-Agent":"Mozilla/5.0"}),timeout=20) as f:
        raw=f.read(32*1024*1024+1)
    if len(raw)>32*1024*1024 or (path.suffix==".zip" and not zipfile.is_zipfile(io.BytesIO(raw))):
        raise ValueError("Invalid CFFEX publication "+path.name)
    if path.suffix==".xml" and ElementTree.fromstring(raw).tag!="dailydatas":
        raise ValueError("Unexpected CFFEX daily publication")
    tmp=path.with_name(uuid4().hex+".tmp")
    try:
        tmp.write_bytes(raw)
        try:
            os.link(tmp,path)
        except FileExistsError:
            pass
    finally:
        tmp.unlink(missing_ok=True)
    return path


def publications(through,sessions):
    end=date.fromisoformat(through)
    items=[]; year,month=2010,4
    while (year,month)<(end.year,end.month):
        key=f"{year:04}{month:02}"
        items.append((ROOT/(key+".zip"),BASE+"historysj/"+key+"/zip/"+key+".zip"))
        month+=1
        if month==13:
            year+=1; month=1
    for d in sessions:
        if d[:7]==through[:7] and d<through:
            key=d.replace("-","")
            items.append((ROOT/(key+".xml"),BASE+"hqsj/rtj/"+key[:6]+"/"+key[6:]+"/index.xml"))
    return items


def curve(rows):
    contracts=[]
    for code,settle,previous,volume,interest in rows:
        code=code.strip()
        if re.fullmatch(r"IF\d{4}",code):
            contracts.append((int(code[2:]),*[float(v) for v in (settle,previous,volume,interest)]))
    contracts.sort()
    if len(contracts)<2 or len({c[0] for c in contracts})!=len(contracts):
        raise ValueError("Incomplete or duplicate CSI 300 contracts")
    ids,price,prev,volume,interest=np.array(contracts).T
    if not np.isfinite(contracts).all() or min(price)<=0 or min(prev)<=0 or min(volume)<0 or min(interest)<0 or min(volume.sum(),interest.sum())<=0:
        raise ValueError("Unverified settlement or participation")
    months=(ids//100)*12+ids%100
    spreads=np.log(price[1:]/price[0])/(months[1:]-months[0])
    return np.array([spreads[0],spreads[-1],volume[0]/volume.sum(),interest[0]/interest.sum(),
                     np.log1p(volume.sum()/interest.sum()),np.average(np.log(price/prev),weights=interest)])


def records(path):
    if path.suffix==".xml":
        day=date.fromisoformat(path.stem).isoformat()
        rows=[]
        for r in ElementTree.parse(path).getroot().findall("dailydata"):
            if r.findtext("productid","").strip()!="IF":
                continue
            if r.findtext("tradingday")!=path.stem:
                raise ValueError("Wrong trading date in CFFEX XML")
            rows.append([r.findtext(k) for k in ("instrumentid","settlementprice","presettlementprice","volume","openinterest")])
        yield day,curve(rows)
    else:
        with zipfile.ZipFile(path) as z:
            for info in z.infolist():
                if info.is_dir() or not info.filename.lower().endswith(".csv"):
                    continue
                m=re.fullmatch(r"(\d{8})_1\.csv",info.filename)
                if not m or not m[1].startswith(path.stem) or info.file_size>5*1024*1024:
                    raise ValueError("Unexpected CFFEX daily file: "+info.filename)
                day=date.fromisoformat(m[1]).isoformat()
                reader=csv.DictReader(io.StringIO(z.read(info).decode("gb18030").strip()))
                yield day,curve(([r[k] for k in ("合约代码","今结算","前结算","成交量","持仓量")] for r in reader))


def load_curve(through,sessions):
    items=publications(through,sessions)
    with ThreadPoolExecutor(max_workers=4) as pool:
        paths=list(pool.map(fetch,items))
    values={}
    for path in paths:
        for day,x in records(path):
            if day in values or day>=through:
                raise ValueError("Repeated or future CFFEX observation")
            values[day]=x
    expected={d for d in sessions if "2010-04-16"<=d<through}
    missing=expected-set(values)
    if missing:
        raise ValueError("Missing CFFEX exchange sessions: "+",".join(sorted(missing)[:12]))
    return values,paths


class FuturesCurveStudy(BreadthPathStudy):
    def __init__(self,days,sessions,values):
        super().__init__(days,sessions)
        for d in days:
            i=bisect_left(sessions,d.origin)-1
            now=values.get(sessions[i]) if i>=0 else None
            if now is None:
                extra=np.full(18,np.nan)
            else:
                moves=[now-values[sessions[i-n]] if i>=n and sessions[i-n] in values else np.full(6,np.nan) for n in (5,20)]
                extra=np.concatenate([now,*moves])
            self.states[d.origin]=np.concatenate((self.states[d.origin],extra))
