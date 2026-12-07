"""Collect source-addressed, private findings for a completed local research window."""
import argparse
from datetime import datetime,timezone
import time

from workstation_calendar_challenge import checked_write
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION,direction_path
from workstation_forward import FOLDER,read


def collect(start,end,code):
    inputs={}
    def source(name):
        p=FOLDER/name
        if not p.is_file():
            return None
        inputs[name]=sha(p)
        return read(p)
    joint=source("joint-model-validation/results.json")
    protocol=source("peer-disclosure-bag-v1/design.json")
    calendar_file=direction_path(protocol["batch"],CALENDAR_VERSION)
    market_through=read(calendar_file)["origin"]
    inputs[calendar_file.name]=sha(calendar_file)
    rows=joint["rows"];common={};recent={}
    for name,m in joint["models"].items():
        common[name]=dict(hits=m["hits"],rows=rows,upCalls=m["upCalls"],upHits=m["upHits"])
    for group,out in (("common",common),("recent",recent)):
        stable=source("stable-peer-disclosure-v2/"+group+"-results.json")
        temporal=source("temporal-multihorizon-breadth-v1/"+group+"-results.json")
        if stable:
            out["stablePeer"]=stable["control"]
        if temporal:
            out["temporal"]=temporal
    cadence=source("calendar-refit-frequency-v1/results.json")
    cadenceStatus=source("calendar-refit-frequency-v1/status.json")
    if cadence:
        for group,out in (("common",common),("recent",recent)):
            v=cadence["groups"].get(group,{})
            if v.get("windows")==v.get("planned") and "daily" in v:
                out.update(daily=v["daily"],weekly=v["weekly"])
    if any(p["rows"]!=rows for p in common.values()):
        raise ValueError("Would compare models on different primary denominators")
    best=max((k for k in common if k!="rank"),key=lambda k:common[k]["hits"])
    cal=source("matured-signal-calibration-v1/results.json")
    if cal:
        recent["calibration"]=cal["groups"]["recent"]["precision"]
    peer=source("peer-disclosure-bag-v1/results.json")
    recent["peer"]=peer["scores"]["recent"]
    bolt=source("chronos-bolt-direction-v1/status.json")
    expanded=source("reconciled-etf-transfer/results.json")
    stable_transfer=source("stable-peer-etf-transfer/results.json")
    annual={}
    for label,folder,models in (("original","disclosed-universe-study",[CALENDAR_VERSION,"neural-breadth-shrink-v1","calendar-daily"]),
                                 ("reconciled","reconciled-multiplicative-universe",[CALENDAR_VERSION,"neural-breadth-shrink-v1"])):
        annual[label]={}
        for name in models:
            p=source(folder+"/"+name+"/results.json")
            if p:
                annual[label][name]=p
    factor=FOLDER.parent/"direction-history/missing-price-reconciliation/sina-multiplicative/receipt-v2.json"
    native=factor.parent.parent/"receipt.json"
    prices={}
    for name,p in (("native",native),("multiplicative",factor)):
        if p.is_file():
            results=read(p)["outcomes"];controls=["000001.SZ","600036.SS","600519.SS"]
            prices[name]=dict(controlsPassed=sum(results[s]["accepted"] for s in controls),controls=len(controls),
                              missingPassed=sum(v["accepted"] for s,v in results.items() if s not in controls),
                              missing=len(results)-len(controls),receiptSha256=sha(p))
    training={}
    for name,pattern,expected in (("dailyRefits","calendar-refit-frequency-v1/2*.json",3124),
                                  ("annualDaily","disclosed-universe-study/calendar-daily/2*.calls.json",77),
                                  ("temporalCommon","temporal-multihorizon-breadth-v1/common-2*.json",90),
                                  ("temporalAnnual","temporal-multihorizon-breadth-v1/annual-2*.json",77),
                                  ("recoveredCalendar","reconciled-multiplicative-universe/"+CALENDAR_VERSION+"/2*.json",77),
                                  ("recoveredNeural","reconciled-multiplicative-universe/neural-breadth-shrink-v1/2*.json",77)):
        training[name]=dict(checkpoints=sum(1 for _ in FOLDER.glob(pattern)),planned=expected)
    forward={}
    for name,prefix in (("calendar","paired-calendar-five-"),("neural","paired-neural-five-"),("stablePeer","paired-stable-peer-five-")):
        stats=[read(p) for p in FOLDER.glob(prefix+"????-??-??.json")]
        forward[name]=dict(pairedBatches=len(stats),scored=sum(v["rows"] for v in stats))
    stable_runtime=source("stable-peer-disclosure-v2/cross-runtime.json")
    vintage=source("vintage-etf-2013/summary.json")
    early=source("historical-"+CALENDAR_VERSION+".json")
    temporal_annual=source("temporal-multihorizon-breadth-v1/annual-results.json")
    temporal_warmup=source("temporal-multihorizon-breadth-v1/cold-start-sources.json")
    return dict(startUTC=datetime.fromtimestamp(start,timezone.utc).isoformat(),endUTC=datetime.fromtimestamp(end,timezone.utc).isoformat(),
                windowSeconds=end-start,codeBackup=code,marketThrough=market_through,horizon=5,upDecisionThreshold=.5,targetAccuracy=.60,
                primary=dict(windows=joint["windows"],origins=joint["origins"],rows=rows,methods=common,best=best,
                             reachesTarget=common[best]["hits"]*5>=rows*3),
                recent=recent,chronos=bolt,external=expanded["cohorts"] if expanded else None,
                externalStablePeer=stable_transfer["cohorts"] if stable_transfer else None,annual=annual,prices=prices,
                independentHistorical=early.get("precision") if early else None,vintage2013=vintage,
                temporalAnnual=temporal_annual,temporalColdStart=temporal_warmup,
                comparableUncertainty=joint["models"],crossRuntimeFolds=len(stable_runtime["folds"]) if stable_runtime else 0,
                cadenceState=(cadenceStatus or {}).get("state"),training=training,prospective=forward,sources=inputs)


if __name__=="__main__":
    cli=argparse.ArgumentParser();cli.add_argument("--start",type=int,required=True);cli.add_argument("--end",type=int,required=True)
    cli.add_argument("--code",required=True);cli.add_argument("--final",action="store_true");args=cli.parse_args()
    if args.end<=args.start or args.final and time.time()<args.end:
        raise ValueError("Invalid or still active time window")
    r=collect(args.start,args.end,args.code)
    if args.final:
        dest=FOLDER/("two-hour-upgrade-"+datetime.fromtimestamp(args.end,timezone.utc).strftime("%Y%m%dT%H%M%SZ")+".json")
        checked_write(dest,r);print(dest)
    best=r["primary"]["best"];m=r["primary"]["methods"][best]
    print(best,m["hits"],m["rows"],r["training"],r["prospective"])
