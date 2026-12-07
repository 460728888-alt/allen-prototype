"""Compare daily, weekly and 35-origin refits of exactly the same frozen calendar model."""
import argparse
import json
import os
import time
import uuid
from datetime import datetime,timezone
from pathlib import Path

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,broad_panel,checked_write
from workstation_crossmarket_study import historical_precision,pack_mask
from workstation_direction_study import nonflat
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION,direction_path
from workstation_forward import FOLDER,read
from workstation_neural_challenge import replay_bytes


VERSION="calendar-refit-frequency-v1"
WORK=FOLDER/VERSION
DESIGN=WORK/"design.json"
REPORT=WORK/"results.json"


def status(**fields):
    tmp=WORK/(uuid.uuid4().hex+".tmp")
    tmp.write_text(json.dumps({**fields,"model":VERSION,"updated":datetime.now(timezone.utc).isoformat()}),encoding="utf8")
    os.replace(tmp,WORK/"status.json")


def register(plan,symbols,source):
    reference=direction_path(plan["batch"],CALENDAR_VERSION)
    report=read(reference)
    exclude={p["start"] for p in report["transitionComparison"]["extraPeriods"]}
    groups=[("recent",p) for p in report["folds"]]+[("common",p) for p in report["holdouts"] if p["start"] not in exclude]
    folds=[];expected={}
    for group,period in groups:
        for part in period.get("refits",[period]):
            rows=[d for d in period["days"] if part["start"]<=d["origin"]<=part["end"]]
            if any(d["origin"] in expected for d in rows):
                raise ValueError("Frequency experiment repeats a date")
            expected.update({r["origin"]:r for r in rows})
            folds.append(dict(start=part["start"],end=part["end"],through=part["trainThrough"],group=group,
                              period=period["start"],dates=[d["origin"] for d in rows]))
    design=dict(version=VERSION,registeredModel=plan["modelProtocolSha256"],batch=plan["batch"],source=source,
                reference=sha(reference),symbols=symbols,folds=folds,sourceCode=sha(Path(__file__)),
                cadences=[1,5,35],primary=1,control=35,secondary=5,target=.60,
                rule="Reset cadences at each pre-existing fold boundary. Train only on outcomes due before origin.",
                partialRule="Only complete calendar windows may be summarized; 60% target requires every window")
    checked_write(DESIGN,design)
    return folds,expected


def count(call,name,size):
    subset={**call,"upCalls":{"ensemble":call["upCalls"][name],"rank_control":call["upCalls"]["frozen"]}}
    return replay_bytes(subset,size)["ensemble"]


def summarize(folds,expected,size):
    groups={};complete_dates=0
    for f in folds:
        g=groups.setdefault((f["group"],f["period"]),dict(requested=[],daily=[],weekly=[],frozen=[]))
        g["requested"].extend(f["dates"])
        for i,s in enumerate(f["dates"]):
            path=WORK/(s+".json")
            if not path.is_file():
                continue
            call=read(path)
            if (call["origin"]!=s or call["fold"]!=f["start"] or call["trained"]["daily"]>=s
                    or call["trained"]["weekly"]>=f["dates"][i-i%5] or call["trained"]["frozen"]!=f["through"]
                    or call["trained"]["frozen"]>=f["start"]):
                raise ValueError("Stored frequency forecast uses an invalid cutoff")
            for name in ("frozen","weekly","daily"):
                out=count(call,name,size)
                if name=="frozen" and any(expected[s][k]!=v for k,v in out.items()):
                    raise ValueError("Baseline differs from original calendar report")
                g[name].append(dict(origin=s,**out))
            complete_dates+=1
    stats={}
    for name in ("recent","common"):
        cohort=[p for (label,_),p in groups.items() if label==name]
        full=[p for p in cohort if p["requested"]==[d["origin"] for d in p["daily"]]]
        def periods(method):
            return dict(holdouts=[dict(start=p["requested"][0],end=p["requested"][-1],days=p[method]) for p in full])
        stats[name]=dict(windows=len(full),planned=len(cohort))
        if full:
            for method in ("daily","weekly"):
                stats[name][method]=historical_precision(periods(method),periods("frozen"))
    return dict(completedDates=complete_dates,totalDates=len(expected),groups=stats)


def run(deadline,verify_only=False):
    WORK.mkdir(exist_ok=True,parents=True)
    plan,symbols,data,market,sessions,source=baseline_data()
    folds,expected=register(plan,symbols,source)
    digest=sha(DESIGN)
    if verify_only:
        out=summarize(folds,expected,len(symbols))
        if REPORT.exists() and read(REPORT)!={**out,"design":digest}:
            raise ValueError("Published frequency report differs from replay")
        return out
    status(state="preparing",deadline=deadline,totalDates=len(expected))
    history=broad_panel(symbols,data,market,sessions)
    by_date={d.origin:d for d in history}
    model=CalendarBreadthStudy(history,sessions,len(symbols))
    processed=0;limited=False
    for f in folds:
        if all((WORK/(s+".json")).is_file() for s in f["dates"]):
            processed+=len(f["dates"])
            continue
        frozen=None;weekly=None;week_origin=None
        for i,s in enumerate(f["dates"]):
            path=WORK/(s+".json")
            if path.is_file():
                processed+=1
                continue
            if time.time()>=deadline-35:
                limited=True
                break
            if i%5==0 or frozen is None:
                status(state="training",deadline=deadline,totalDates=len(expected),completedDates=processed,origin=s)
            if frozen is None:
                fit,_,_,through,_=model.fit_outer(history,f["start"],None)
                if through!=f["through"]:
                    raise ValueError("Cadence control cutoff differs")
                frozen=(fit,through)
            week=f["dates"][i-i%5]
            if week_origin!=week:
                if week==f["start"]:
                    weekly=frozen
                else:
                    fit,_,_,through,_=model.fit_outer(history,week,None)
                    weekly=fit,through
                week_origin=week
            if s==week:
                daily=weekly
            else:
                fit,_,_,through,_=model.fit_outer(history,s,None)
                daily=fit,through
            d=by_date[s];mask=nonflat(d);y=d.outcome[mask]>0;idx=d.indices[mask]
            calls={};cache={}
            for name,(fit,cutoff) in (("frozen",frozen),("weekly",weekly),("daily",daily)):
                if cutoff>=s:
                    raise ValueError("Unsettled labels available to refit")
                if cutoff not in cache:
                    p=model.components(fit,d)[:,-1]
                    if not np.isfinite(p).all():
                        raise ValueError("Nonfinite refit probabilities")
                    cache[cutoff]=pack_mask(len(symbols),idx[p[mask]>=.5])
                calls[name]=cache[cutoff]
            row=dict(origin=s,due=d.due,fold=f["start"],eligible=pack_mask(len(symbols),idx),
                     actualUp=pack_mask(len(symbols),idx[y]),upCalls=calls,
                     trained=dict(frozen=frozen[1],weekly=weekly[1],daily=daily[1]))
            if any(expected[s][k]!=v for k,v in count(row,"frozen",len(symbols)).items()):
                raise ValueError("Mismatched stock counts under the 35-origin control")
            checked_write(path,row)
            processed+=1
        if limited:
            break
        print("All dates through",f["end"],"checked",processed,"of",len(expected),flush=True)
    out=summarize(folds,expected,len(symbols))
    checked_write(REPORT,{**out,"design":digest})
    status(state="time_limit" if limited else "complete",deadline=deadline,**out)
    return out


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--until",type=float,required=True)
    cli.add_argument("--verify",action="store_true")
    args=cli.parse_args()
    try:
        print(run(args.until,args.verify))
    except Exception as exc:
        if not args.verify:
            status(state="failed",error=type(exc).__name__,deadline=args.until)
        raise
