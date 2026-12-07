"""Collect source-addressed, private findings for a completed local research window."""
import argparse
from datetime import datetime,timezone
import time

from workstation_calendar_challenge import checked_write
from workstation_crossmarket_study import historical_precision
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION,direction_path
from workstation_forward import FOLDER,read
from workstation_signal_calibration import bits


def matched_leader(name,protocol,expected,baseline):
    groups={};positive=correct=0
    peer={}
    calibration={}
    if name in ("calendar","peer"):
        peer={row["origin"]:row for row in read(FOLDER/"peer-disclosure-bag-v1"/"ensemble-024.calls.json")["days"]}
    if name=="calibration":
        calibration={row["origin"]:row for row in read(FOLDER/"matured-signal-calibration-v1"/"calls.json")["days"]}
    for f in protocol["folds"]:
        if f["group"]!="common":
            continue
        start=f["start"];g=groups.setdefault(f["period"],dict(leader=[],control=[]))
        rank=read(FOLDER/"neural-breadth-shrink-v1"/(start+".json"))["calls"]
        if name in ("calendar","peer"):
            chosen=[peer[s] for s in f["origins"]]
        elif name=="calibration":
            chosen=[calibration[s] for s in f["origins"]]
        elif name in ("daily","weekly"):
            chosen=[read(FOLDER/"calendar-refit-frequency-v1"/(s+".json")) for s in f["origins"]]
        elif name=="neural":
            chosen=rank
        else:
            folder,prefix={"stablePeer":("stable-peer-disclosure-v2",""),"temporal":("temporal-multihorizon-breadth-v1","common-"),
                           "analog":("market-analog-pressure-v1","common-")}[name]
            chosen=read(FOLDER/folder/(prefix+start+".json"))["days"]
        key={"calendar":"rank_control","daily":"daily","weekly":"weekly"}.get(name,"ensemble")
        for x,y,s in zip(chosen,rank,f["origins"],strict=True):
            if x["origin"]!=s or any(x[k]!=y[k] for k in ("origin","due","eligible","actualUp")):
                raise ValueError("Winning model does not match the original stock-level baseline")
            mask,up,call=bits(x["eligible"]),bits(x["actualUp"]),bits(x["upCalls"][key])
            old=bits(y["upCalls"]["rank_control"])
            if (call|old|up)&~mask:
                raise ValueError("Out-of-cohort prediction in primary result")
            positive+=call.bit_count();correct+=(up&call).bit_count()
            for label,c in (("leader",call),("control",old)):
                g[label].append(dict(origin=s,rows=mask.bit_count(),up=up.bit_count(),hits=(mask&~(up^c)).bit_count()))
    def series(k):
        return dict(holdouts=[dict(start=g[k][0]["origin"],end=g[k][-1]["origin"],days=g[k]) for g in groups.values()])
    measured=historical_precision(series("leader"),series("control"))
    if (measured["rows"],measured["hits"],measured["hits"]-measured["netHits"])!=(expected["rows"],expected["hits"],baseline["hits"]):
        raise ValueError("Primary result could not be independently reproduced")
    return dict(**measured,upCalls=positive,upHits=correct)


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
    leader=matched_leader(best,protocol,common[best],common["rank"])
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
                primary=dict(windows=joint["windows"],origins=joint["origins"],rows=rows,methods=common,best=best,leaderVsOriginal=leader,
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
