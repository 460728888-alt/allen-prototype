"""Test two fixed models on the disclosed December 2013 CSI 500 ETF equity portfolio."""
import argparse
import json
import os
import time
import uuid
from datetime import datetime,timezone
from functools import partial
from pathlib import Path
from urllib.request import Request,urlopen

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data, checked_write, score_day
from workstation_crossmarket_study import total
from workstation_data import PRIVATE
from workstation_direction_history import LONG_CACHE,LONG_PERIOD,archive,ensure_history
from workstation_direction_study import archived_bars,panel
from workstation_early_history import sha
from workstation_early_study import close_tape, verify
from workstation_forecasts import CALENDAR_VERSION
from workstation_forward import FOLDER,create_once,read
from workstation_transfer_universe import REGISTER,index_holdings


ROOT=PRIVATE/"direction-history"/"etf-20131231"
PRICES=ROOT/"prices"
URL="https://static.cninfo.com.cn/finalpage/2014-03-27/63735943.PDF"
DESIGN=ROOT/"design.json"
RECEIPT=ROOT/"prices.json"
WORK=FOLDER/"vintage-etf-2013"
START="2014-04-01"
END="2023-12-15"
VERSIONS=(CALENDAR_VERSION,"neural-breadth-shrink-v1")


def register():
    existing=read(REGISTER)
    neural=FOLDER/VERSIONS[1]/"design.json"
    if not DESIGN.exists():
        ROOT.mkdir(parents=True,exist_ok=True)
        pdf=ROOT/"510500.pdf"
        if not pdf.exists():
            with urlopen(Request(URL,headers={"User-Agent":"Mozilla/5.0"}),timeout=25) as response:
                raw=response.read()
            if not raw.startswith(b"%PDF"):
                raise ValueError("Portfolio publication is not a PDF")
            pdf.write_bytes(raw)
        holdings=index_holdings(pdf,499)
        stock_pool=set(read(neural)["symbols"])
        earlier={s for g in existing["portfolios"].values() for s in g["selected"]}
        selected=sorted(set(holdings)-stock_pool-earlier)
        if not selected:
            raise ValueError("No genuinely disjoint constituents")
        create_once(DESIGN,dict(registered=datetime.now(timezone.utc).isoformat(),publication=URL,published="2014-03-27",
                                pdf=sha(pdf),holdings=holdings,selected=selected,excludedOriginal=len(set(holdings)&stock_pool),
                                excludedPrior=len((set(holdings)-stock_pool)&earlier),prior=sha(REGISTER),models=list(VERSIONS),
                                calendarProtocol=existing["modelProtocolSha256"],neuralDesign=sha(neural),fromDate=START,toDate=END,
                                training="original universe only; strict five-session purge; no retroactive constituent replacement",
                                comparison="separate scores by model and year; identical symbols and origins; half threshold",
                                refit=35,pricePeriod=list(LONG_PERIOD),shaCode=sha(Path(__file__))))
    plan=read(DESIGN)
    if (sha(ROOT/"510500.pdf")!=plan["pdf"] or sha(REGISTER)!=plan["prior"] or sha(neural)!=plan["neuralDesign"]
            or sha(Path(__file__))!=plan["shaCode"]):
        raise ValueError("Registered vintage challenge changed")
    return plan


def sources():
    plan=register()
    if not RECEIPT.exists():
        PRICES.mkdir(exist_ok=True)
        for _ in range(2):
            absent=[s for s in plan["selected"] if not archive(s,PRICES).exists()]
            if not absent:
                break
            print("Requesting historical stock archives",len(absent),flush=True)
            ensure_history(absent,PRICES,LONG_PERIOD)
        files={s:sha(archive(s,PRICES)) for s in plan["selected"] if archive(s,PRICES).is_file()}
        create_once(RECEIPT,dict(design=sha(DESIGN),files=files,missing=sorted(set(plan["selected"])-files.keys())))
    rec=read(RECEIPT)
    if (rec["design"]!=sha(DESIGN) or set(rec["files"]).intersection(rec["missing"])
            or set(rec["files"])|set(rec["missing"])!=set(plan["selected"])
            or any(sha(archive(s,PRICES))!=h for s,h in rec["files"].items())):
        raise ValueError("Pinned vintage inputs differ")
    return plan,rec


def state(fields):
    path=WORK/"status.json"
    tmp=WORK/(uuid.uuid4().hex+".tmp")
    tmp.write_text(json.dumps(dict(**fields,updated=datetime.now(timezone.utc).isoformat())),encoding="utf8")
    os.replace(tmp,path)


def run(deadline,verify_only=False):
    from workstation_neural_breadth import NeuralBreadthStudy
    plan,receipt=sources()
    old_plan,symbols,_,_,sessions,source=baseline_data()
    selected=plan["selected"]
    if set(selected)&set(symbols):
        raise ValueError("Historical external holdings are present in training")
    WORK.mkdir(exist_ok=True,parents=True)
    dates=[d for d in sessions if LONG_PERIOD[0]<=d<LONG_PERIOD[1]]
    origins=[s for s in dates if START<=s<=END]
    all_years=sorted({s[:4] for s in origins})
    splits=[]
    for year in all_years:
        part=[s for s in origins if s[:4]==year]
        splits.extend((year,part[i:i+35]) for i in range(0,len(part),35))
    size=len(selected)
    closes=close_tape(selected,set(receipt["files"]),dates,PRICES)
    actual_hash=sha(RECEIPT)
    summary={}
    for version,kind in zip(VERSIONS,(CalendarBreadthStudy,NeuralBreadthStudy),strict=True):
        folder=WORK/version
        folder.mkdir(exist_ok=True)
        saved=folder/"results.json"
        calls=folder/"calls.json"
        if not saved.exists():
            if verify_only:
                raise FileNotFoundError(saved)
            raw=panel(dates,symbols,partial(archived_bars,folder=LONG_CACHE,period=LONG_PERIOD))
            test=panel(dates,selected,lambda s:archived_bars(s,PRICES,LONG_PERIOD) if s in receipt["files"] else ())
            base=kind(raw,dates,len(symbols));external=kind(test,dates,size)
            pred={d.origin:d for d in test}
            for i,(year,chunk) in enumerate(splits):
                path=folder/(chunk[0]+".json")
                if path.exists():
                    continue
                if time.time()>=deadline-45:
                    state(dict(state="time_limit",model=version,completed=i,total=len(splits)))
                    return summary
                state(dict(state="training",model=version,completed=i,total=len(splits),origin=chunk[0]))
                result=base.fit_outer(raw,chunk[0],None)
                fit,through,majority=(result[0],result[-2],result[-1])
                if through>=chunk[0]:
                    raise ValueError("Historical fit reached a test date")
                rows=[];metrics={k:[] for k in ("ensemble","rank_control")}
                for origin in chunk:
                    row,stats=score_day(pred[origin],fit,external,size,majority)
                    rows.append(row)
                    for k in metrics:
                        metrics[k].append(stats[k])
                checked_write(path,dict(version=version,input=actual_hash,design=sha(DESIGN),trainingSource=source,
                                        origin=chunk[0],through=through,calls=rows,daily=metrics))
            del pred,raw,test,base,external
            years=[];evidence=[]
            for year in all_years:
                daily={k:[] for k in ("ensemble","rank_control")};refits=[]
                for _,chunk in (s for s in splits if s[0]==year):
                    part=read(folder/(chunk[0]+".json"))
                    if (part["version"]!=version or part["input"]!=actual_hash or part["design"]!=sha(DESIGN)
                            or part["trainingSource"]!=source or [r["origin"] for r in part["calls"]]!=chunk):
                        raise ValueError("Invalid historical checkpoint")
                    evidence.extend(part["calls"])
                    refits.append(dict(start=chunk[0],end=chunk[-1],trainThrough=part["through"]))
                    for k in daily:
                        daily[k].extend(part["daily"][k])
                years.append(dict(start=daily["ensemble"][0]["origin"],end=daily["ensemble"][-1]["origin"],
                                  refits=refits,days=daily["ensemble"],methods={k:total(v) for k,v in daily.items()}))
            tape=dict(version=version,symbols=selected,batch=old_plan["batch"],bitOrder="little",days=evidence)
            result=dict(version=version,batch=old_plan["batch"],years=years,design=sha(DESIGN),inputs=actual_hash,
                        trainingSource=source,selected=size,archived=len(receipt["files"]),missing=len(receipt["missing"]))
            result["precision"]=verify(tape,result,closes,dates,selected,origins,"rank_control")
            checked_write(calls,tape)
            result["callsSha256"]=sha(calls)
            checked_write(saved,result)
        result=read(saved)
        if (result["design"]!=sha(DESIGN) or result["trainingSource"]!=source or result["inputs"]!=actual_hash
                or result["callsSha256"]!=sha(calls)
                or result["precision"]!=verify(read(calls),result,closes,dates,selected,origins,"rank_control")):
            raise ValueError("Vintage replay failed")
        summary[version]=dict(precision=result["precision"],selected=size,archived=len(receipt["files"]),origins=len(origins))
    checked_write(WORK/"summary.json",summary)
    if not verify_only:
        state(dict(state="complete",scores=summary))
    return summary


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("mode",choices=("prepare","run","verify"))
    cli.add_argument("--until",type=float,default=0)
    args=cli.parse_args()
    if args.mode=="prepare":
        p,r=sources()
        print(len(p["selected"]),"selected;",len(r["files"]),"archived;",len(r["missing"]),"missing")
    else:
        print(run(args.until,args.mode=="verify"))
