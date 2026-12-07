"""Independently compare multiplicative returns using Tencent raw closes and Sina's dated factors."""
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import date,datetime,timezone
import base64
import json
import math
from pathlib import Path
import re
from urllib.request import Request,urlopen

from workstation_calendar_challenge import baseline_data,checked_write
from workstation_delisted_history import CONTROL,DESIGN as PRIMARY_DESIGN,RECEIPT as PRIMARY,ROOT as QUOTES,RULE,document,qualify,read_gz,write_gz
from workstation_early_history import sha
from workstation_forward import read


ROOT=QUOTES/"sina-multiplicative"
FIRST_DESIGN=ROOT/"design.json"
FIRST_RECEIPT=ROOT/"receipt.json"
DESIGN=ROOT/"design-v2.json"
RECEIPT=ROOT/"receipt-v2.json"


def source(symbol):
    if not re.fullmatch(r"\d{6}\.(SS|SZ)",symbol):
        raise ValueError("Unexpected market symbol")
    ticker=("sh" if symbol.endswith(".SS") else "sz")+symbol[:6]
    return ticker,"https://finance.sina.com.cn/realstock/company/"+ticker+"/qfq.js"


def parse(symbol,raw):
    ticker,_=source(symbol)
    text=raw.decode("utf-8-sig").strip().rstrip(";").strip()
    variable,payload=text.split("=",1)
    if variable.strip()!="var "+ticker+"qfq":
        raise ValueError("Wrong Sina stock identity")
    payload=payload.lstrip()
    data,end=json.JSONDecoder().raw_decode(payload)
    if not re.fullmatch(r"\s*;?\s*(?:/\*[^*]*\*/)?\s*",payload[end:]):
        raise ValueError("Unexpected non-comment content after factor schedule")
    if not data["data"] or int(data["total"])!=len(data["data"]):
        raise ValueError("Missing or incomplete factor schedule")
    result={}
    for row in data["data"]:
        d=date.fromisoformat(row["d"]).isoformat();f=float(row["f"])
        if d in result or not math.isfinite(f) or f<=0:
            raise ValueError("Invalid factor date or value")
        result[d]=f
    return result


def acquire(symbol):
    target=ROOT/(symbol+".json.gz")
    if target.exists():
        return
    _,url=source(symbol);raw=b"";error=None
    for _ in range(2):
        try:
            with urlopen(Request(url,headers={"User-Agent":"Mozilla/5.0","Referer":"https://finance.sina.com.cn/"}),timeout=10) as response:
                raw=response.read(250000)
            parse(symbol,raw);error=None;break
        except (OSError,KeyError,TypeError,ValueError) as exc:
            error=type(exc).__name__+": "+str(exc)[:130]
    write_gz(target,dict(symbol=symbol,url=url,utc=datetime.now(timezone.utc).isoformat(),
                         payload=base64.b64encode(raw).decode(),error=error))


def run():
    ROOT.mkdir(exist_ok=True)
    plan=read(PRIMARY_DESIGN)
    checked_write(DESIGN,dict(previousDesign=sha(PRIMARY_DESIGN),symbols=plan["symbols"],controls=CONTROL,
                             quality=RULE,minReturnWindowCoverage=.90,code=sha(Path(__file__)),
                             firstAcquisition=sha(FIRST_DESIGN) if FIRST_DESIGN.is_file() else None,
                             firstParse=sha(FIRST_RECEIPT) if FIRST_RECEIPT.is_file() else None,
                             source="Tencent unadjusted native closes divided by Sina's last effective qfq factor, with no previous-factor extrapolation. Compare against BaoStock adjusted returns.",
                             handling="Keep the prior native-provider comparison. This second protocol additionally requires 90 percent coverage of eligible complete BaoStock five-session spans; no weakening of numerical tolerances."))
    if not RECEIPT.exists():
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(acquire,plan["symbols"]))
        if not PRIMARY.is_file():
            raise RuntimeError("Native Tencent/BaoStock receipt has not been sealed")
        native=read(PRIMARY)
        if native["design"]!=sha(PRIMARY_DESIGN):
            raise ValueError("Mismatched raw-history receipt")
        _,_,_,_,sessions,_=baseline_data();outcomes={};files={}
        for s in plan["symbols"]:
            path=ROOT/(s+".json.gz");stored=read_gz(path)
            if stored["symbol"]!=s or stored["url"]!=source(s)[1]:
                raise ValueError("Mismatched factor archive")
            p,q=document("baostock",s),document("tencent",s)
            if [sha(p),sha(q)]!=native["files"][s]:
                raise ValueError("Raw quote source changed")
            b=read_gz(p);qq=read_gz(q);factors={}
            parse_error=None
            try:
                factors=parse(s,base64.b64decode(stored["payload"],validate=True))
            except (KeyError,TypeError,ValueError) as exc:
                parse_error=type(exc).__name__
            dates=sorted(factors);adjusted={}
            for d,v in qq["raw"].items():
                i=bisect_right(dates,d)-1
                if i>=0 and math.isfinite(v) and v>0:
                    adjusted[d]=v/factors[dates[i]]
            outcome=qualify(b,dict(symbol=s,raw=qq["raw"],adjusted=adjusted),sessions)
            active={r[0] for r in b["adjusted"] if r[-1]=="1" and float(r[5])>0}
            possible=sum(1 for i in range(5,len(sessions)) if sessions[i-5][:4]==sessions[i][:4]
                         and all(d in active for d in sessions[i-5:i+1]))
            outcome.update(factors=len(dates),possibleReturnPairs=possible,parseError=parse_error)
            outcome["accepted"]=bool(outcome["accepted"] and possible and outcome["returnPairs"]>=.90*possible)
            outcomes[s]=outcome;files[s]=sha(path)
        checked_write(RECEIPT,dict(design=sha(DESIGN),originalReceipt=sha(PRIMARY),files=files,outcomes=outcomes))
    r=read(RECEIPT)
    if r["design"]!=sha(DESIGN) or r["originalReceipt"]!=sha(PRIMARY) or any(sha(ROOT/(s+".json.gz"))!=h for s,h in r["files"].items()):
        raise ValueError("Supplementary reconciliation changed")
    return plan,r


if __name__=="__main__":
    p,r=run()
    print("controls",{s:r["outcomes"][s]["accepted"] for s in CONTROL},"missing accepted",
          sum(r["outcomes"][s]["accepted"] for s in p["missing"]),"of",len(p["missing"]))
