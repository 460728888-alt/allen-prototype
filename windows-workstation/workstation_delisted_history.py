"""Recover missing historical A-share series from two independent quote providers."""
import gzip
import json
import math
import os
import socket
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request,urlopen
from uuid import uuid4

import numpy as np

from workstation_data import PRIVATE
from workstation_early_history import sha
from workstation_forward import create_once,read
from workstation_disclosed_universe import INPUTS,PERIOD
from workstation_transfer_universe import RECEIPT as RECENT
from workstation_vintage_challenge import RECEIPT as OLD


ROOT=PRIVATE/"direction-history"/"missing-price-reconciliation"
DESIGN=ROOT/"design-v2.json"
RECEIPT=ROOT/"receipt.json"
FIELDS="date,code,open,high,low,close,volume,adjustflag,tradestatus"
CONTROL=["000001.SZ","600036.SS","600519.SS"]
RULE=dict(minShared=30,minCoverage=.9,rawTolerance=.011,rawAgreement=.995,
          minimumMaterialReturn=.002,directionAgreement=.97,returnTolerance=.008,returnAgreement=.99)


def seal():
    ROOT.mkdir(exist_ok=True,parents=True)
    required=set()
    for p in (INPUTS,RECENT,OLD):
        required.update(read(p)["missing"])
    plan=dict(symbols=sorted(required|set(CONTROL)),missing=sorted(required),controls=CONTROL,
              sources={p.parent.name:sha(p) for p in (INPUTS,RECENT,OLD)},period=list(PERIOD),quality=RULE,
              providers=["BaoStock adjusted and raw daily OHLCV with tradestatus","Tencent raw and adjusted daily prices"],
              noImputation=True,script=sha(Path(__file__)))
    initial=ROOT/"design.json"
    if initial.is_file():
        prior=read(initial)
        if any(plan[k]!=prior[k] for k in ("symbols","quality","period","sources","providers","controls","noImputation")):
            raise ValueError("Data quality rules differ from the original enrollment")
        plan["priorAcquisition"]=sha(initial)
    create_once(DESIGN,plan)
    if read(DESIGN)!=plan:
        raise ValueError("Missing-price reconciliation was already registered with different inputs")
    return plan


def document(folder,symbol):
    return ROOT/folder/(symbol+".json.gz")


def write_gz(path,doc):
    path.parent.mkdir(exist_ok=True,parents=True)
    tmp=path.parent/(uuid4().hex+".tmp")
    with gzip.open(tmp,"wt",encoding="utf8",compresslevel=3) as f:
        json.dump(doc,f,allow_nan=False,separators=(",",":"))
    os.replace(tmp,path)


def read_gz(path):
    with gzip.open(path,"rt",encoding="utf8") as f:
        return json.load(f)


def fetch_bao(symbols):
    import baostock as bs
    socket.setdefaulttimeout(12)
    missing=[s for s in symbols if not document("baostock",s).is_file()]
    if not missing:
        return
    if bs.login().error_code!="0":
        raise RuntimeError("Public BaoStock feed unavailable")
    def records(query):
        body=[]
        while query.error_code=="0" and query.next():
            body.append(query.get_row_data())
        if query.error_code!="0":
            raise RuntimeError("BaoStock request failed: "+query.error_msg)
        return body
    def acquire(s):
        code=("sh." if s.endswith("SS") else "sz.")+s[:6]
        basic=bs.query_stock_basic(code=code)
        listings=[dict(zip(basic.fields,row,strict=True)) for row in records(basic)]
        if any(r["code"]!=code for r in listings):
            raise ValueError("Listing identity changed")
        series={}
        start=max(PERIOD[0],listings[0].get("ipoDate") or PERIOD[0]) if listings else PERIOD[0]
        end=min("2026-12-04",listings[0].get("outDate") or "2026-12-04") if listings else "2026-12-04"
        for name,flag in (("raw","3"),("adjusted","2")):
            rows=[]
            for year in range(int(start[:4]),int(end[:4])+1):
                a=max(start,f"{year}-01-01");b=min(end,f"{year}-12-31")
                q=bs.query_history_k_data_plus(code,FIELDS,start_date=a,end_date=b,frequency="d",adjustflag=flag)
                rows.extend(records(q))
            if any(r[1]!=code or r[7]!=flag or not PERIOD[0]<=r[0]<PERIOD[1] for r in rows):
                raise ValueError("Wrong BaoStock security or adjustment basis")
            if [r[0] for r in rows]!=sorted({r[0] for r in rows}):
                raise ValueError("Duplicate BaoStock quote")
            series[name]=rows
        write_gz(document("baostock",s),dict(symbol=s,fields=FIELDS,listings=listings,
                 fetched=datetime.now(timezone.utc).isoformat(),**series))
    try:
        for i,s in enumerate(missing):
            for attempt in range(2):
                try:
                    acquire(s)
                    break
                except (OSError,RuntimeError,AttributeError,TypeError) as exc:
                    print("Incomplete provider response",s,type(exc).__name__,flush=True)
                    if attempt:
                        write_gz(document("baostock",s),dict(symbol=s,fields=FIELDS,listings=[],raw=[],adjusted=[],
                                 fetched=datetime.now(timezone.utc).isoformat(),sourceError=str(exc)[:180]))
                    time.sleep(1)
                    bs.login()
            if (i+1)%10==0:
                print("BaoStock series",i+1,"/",len(missing),flush=True)
    finally:
        bs.logout()


def tencent(s):
    path=document("tencent",s)
    if path.exists():
        return
    raw=read_gz(document("baostock",s))
    dates={r[0] for r in raw["raw"] if r[-1]=="1"}
    ticker=("sh" if s.endswith("SS") else "sz")+s[:6]
    out={"raw":{},"adjusted":{}}
    urls=[];errors=[]
    for year in sorted({d[:4] for d in dates}):
        for key,flag in (("raw",""),("adjusted","qfq")):
            end=min(year+"-12-31","2026-12-04")
            param=",".join((ticker,"day",year+"-01-01",end,"600",flag))
            url="https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?"+urlencode({"param":param})
            urls.append(url)
            for attempt in range(3):
                try:
                    with urlopen(Request(url,headers={"User-Agent":"Mozilla/5.0","Referer":"https://gu.qq.com/"}),timeout=12) as response:
                        payload=json.load(response)
                    if payload.get("code")!=0 or not isinstance(payload.get("data"),dict) or ticker not in payload["data"]:
                        raise ValueError("No quote")
                    q=payload["data"][ticker];identity=q.get("qt",{}).get(ticker)
                    if identity and identity[2]!=s[:6]:
                        raise ValueError("Wrong security")
                    rows=q.get(flag+"day",q.get("day",[]))
                    if not rows:
                        raise ValueError("No daily rows")
                    values={r[0]:float(r[2]) for r in rows}
                    if len(values)!=len(rows) or any(not year+"-01-01"<=d<=end or not math.isfinite(c) or c<=0 for d,c in values.items()):
                        raise ValueError("Invalid daily quote")
                    out[key].update(values)
                    break
                except (OSError,ValueError,TypeError,KeyError,IndexError) as exc:
                    if attempt<2:
                        time.sleep(.5*2**attempt)
                    else:
                        errors.append([year,key,type(exc).__name__])
    write_gz(path,dict(symbol=s,urls=urls,errors=errors,fetched=datetime.now(timezone.utc).isoformat(),**out))


def qualify(bao,qq,sessions):
    if bao["symbol"]!=qq["symbol"]:
        raise ValueError("Provider identities differ")
    a={r[0]:float(r[5]) for r in bao["raw"] if r[-1]=="1" and r[5] and float(r[5])>0}
    b={r[0]:float(r[5]) for r in bao["adjusted"] if r[-1]=="1" and r[5] and float(r[5])>0}
    common=set(a)&qq["raw"].keys()
    shared=len(common)
    raw_hits=sum(abs(a[d]-qq["raw"][d])<=RULE["rawTolerance"] for d in common)
    material=agree=returns=near=0
    for i in range(5,len(sessions)):
        first,last=sessions[i-5],sessions[i]
        # Tencent's adjusted quotes are requested by calendar year. Avoid vendor adjustment-vintage seams.
        if first[:4]!=last[:4] or not all(d in b and d in qq["adjusted"] for d in sessions[i-5:i+1]):
            continue
        x=b[last]/b[first]-1;y=qq["adjusted"][last]/qq["adjusted"][first]-1
        returns+=1;near+=int(abs(x-y)<=RULE["returnTolerance"])
        if min(abs(x),abs(y))>=RULE["minimumMaterialReturn"]:
            material+=1;agree+=int((x>0)==(y>0))
    ok=(shared>=RULE["minShared"] and shared>=len(a)*RULE["minCoverage"] and raw_hits>=RULE["rawAgreement"]*shared
        and material>=RULE["minShared"] and agree>=material*RULE["directionAgreement"] and near>=returns*RULE["returnAgreement"])
    return dict(accepted=bool(ok),baoActive=len(a),sharedRaw=shared,rawMatches=raw_hits,returnPairs=returns,
                returnMatches=near,materialPairs=material,directionMatches=agree,
                listing=bao["listings"][0].get("ipoDate") if bao["listings"] else None,
                exitDate=bao["listings"][0].get("outDate") if bao["listings"] else None)


def run():
    from workstation_calendar_challenge import baseline_data
    plan=seal()
    if not RECEIPT.exists():
        fetch_bao(plan["symbols"])
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(tencent,plan["symbols"]))
        _,_,_,_,sessions,_=baseline_data()
        outcomes={};files={}
        for s in plan["symbols"]:
            p,q=document("baostock",s),document("tencent",s)
            outcomes[s]=qualify(read_gz(p),read_gz(q),sessions)
            files[s]=[sha(p),sha(q)]
        create_once(RECEIPT,dict(design=sha(DESIGN),files=files,outcomes=outcomes))
    result=read(RECEIPT)
    if (result["design"]!=sha(DESIGN) or set(result["files"])!=set(plan["symbols"])
            or any([sha(document("baostock",s)),sha(document("tencent",s))]!=h for s,h in result["files"].items())):
        raise ValueError("Recovered price inputs changed")
    return plan,result


if __name__=="__main__":
    p,r=run()
    print("Coverage controls:",{s:r["outcomes"][s]["accepted"] for s in CONTROL})
    print("Recovered",sum(r["outcomes"][s]["accepted"] for s in p["missing"]),"of",len(p["missing"]))
