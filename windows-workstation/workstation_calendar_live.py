"""Seal the calendar challenger and its matched control promptly after a verified close."""
from datetime import datetime
from pathlib import Path

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import broad_panel
from workstation_crossmarket_study import prospective_cutoff
from workstation_data import active_site
from workstation_direction_history import CACHE,LONG_CACHE,LONG_PERIOD,PERIOD,archive,ensure_history
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION,CROSS_VERSION,RANK_VERSION,direction_path
from workstation_forward import CHINA,FOLDER,create_once,freeze_direction,read,verified_close
from workstation_market_factors import MAINLAND,observed_sessions,snapshot
from workstation_relative_rank import RelativeRankStudy


def seal_window(sessions,origin,now):
    i=sessions.index(origin)
    if i+5>=len(sessions):
        return False
    close=datetime.fromisoformat(origin+"T15:05:00+08:00")
    next_open=datetime.fromisoformat(sessions[i+1]+"T09:15:00+08:00")
    return close<=now<next_open


def load_panel(data,status,calendar):
    today=status["dataThrough"]
    market=read(data/"market.json")
    if (market["generatedAt"]!=status["generatedAt"] or market["dataThrough"]!=today
            or status.get("closingCheck",{}).get("date")!=today):
        raise ValueError("Unverified close or mismatched market release")
    symbols=sorted({r["symbol"] for r in market["stocks"] if r["data"]["state"]=="ok"})
    factors={n:snapshot(n,today) for n in MAINLAND}
    long_dates,_=observed_sessions(factors,calendar,today)
    sessions=long_dates+[d for d in calendar if long_dates[-1]<d<=today]
    reference=direction_path(status["generatedAt"],CROSS_VERSION).with_suffix(".sources.json")
    if not reference.is_file():
        for folder,period in ((LONG_CACHE,LONG_PERIOD),(CACHE,PERIOD)):
            missing=[s for s in symbols if not archive(s,folder).exists()]
            if missing:
                ensure_history(missing,folder,period)
    days=broad_panel(symbols,data,market,sessions)
    latest=days[-1]
    if latest.origin!=today:
        raise ValueError("Current eligible equity panel is missing")
    return market,symbols,sessions,days


def build(data,status,calendar):
    today=status["dataThrough"]
    market,symbols,sessions,days=load_panel(data,status,calendar)
    latest=days[-1]
    study=CalendarBreadthStudy(days,sessions,len(symbols))
    cutoff=prospective_cutoff(calendar,today)
    fit,_,_,through,majority=study.fit_outer(days,cutoff,None)
    primary=study.components(fit,latest)
    rank=RelativeRankStudy.components(study,fit.parent,latest)
    if through>=cutoff or not np.array_equal(primary[:,0],rank[:,-1]) or not np.isfinite(primary).all():
        raise ValueError("Invalid prospective score or unmatched frozen control")
    verified={r["symbol"]:r["price"] for r in market["stocks"] if verified_close(r,market)}
    records={v:[] for v in (CALENDAR_VERSION,RANK_VERSION)}
    for i,idx in enumerate(latest.indices):
        s=symbols[idx]
        if s not in verified or abs(verified[s]-latest.closes[i])>.005:
            continue
        for v,score in ((CALENDAR_VERSION,primary[i,-1]),(RANK_VERSION,rank[i,-1])):
            row=dict(symbol=s,close=verified[s],direction=1 if score>=.5 else -1)
            if v==RANK_VERSION:
                row.update(rankScore=float(score),controlScore=float(rank[i,0]))
            records[v].append(row)
    if not records[CALENDAR_VERSION]:
        raise ValueError("No checked prices available for prospective scoring")
    base=dict(origin=today,batch=status["generatedAt"],fitThrough=through,benchmark=majority)
    return {v:dict(**base,version=v,predictions=rows) for v,rows in records.items()},symbols


def compare(report,stored):
    if any(stored.get(k)!=report.get(k) for k in ("version","origin","batch","fitThrough","benchmark","predictions")):
        raise ValueError("Fast close run differs from the full rolling comparison: "+report["version"])


def verify_sealed(report):
    if report["version"] not in (RANK_VERSION,CALENDAR_VERSION):
        return
    file=FOLDER/f"forward-{report['version']}-{report['origin']}.json"
    if file.exists():
        ledger=read(file)
        if ledger["marketGeneratedAt"]==report["batch"] and (
                ledger["benchmark"]!=report["benchmark"] or ledger["predictions"]!=report["predictions"]):
            raise ValueError("Original sealed calls differ from the later full fit")


def run(data=None,replay=False):
    data=(active_site()/"data") if data is None else Path(data)
    status=read(data/"status.json")
    today=status["dataThrough"]
    sessions=read(data/"calendar.json")["sessions"]
    versions=(RANK_VERSION,CALENDAR_VERSION)
    if not replay:
        if not seal_window(sessions,today,datetime.now(CHINA)):
            return "outside forecast window"
        if all((FOLDER/f"forward-{v}-{today}.json").is_file() for v in versions):
            return "already sealed"
    reports,symbols=build(data,status,sessions)
    if replay:
        for v,r in reports.items():
            compare(r,read(direction_path(status["generatedAt"],v)))
        return {v:len(r["predictions"]) for v,r in reports.items()}
    now=datetime.now(CHINA)
    if (not seal_window(sessions,today,now) or data.resolve()!=(active_site()/"data").resolve()
            or read(data/"status.json")!=status):
        return "release superseded or sealing window closed"
    proof=FOLDER/("close-inputs-"+CALENDAR_VERSION+"-"+today+"-"+direction_path(status["generatedAt"],CALENDAR_VERSION).stem[-64:]+".json")
    create_once(proof,dict(batch=status["generatedAt"],origin=today,fitThrough=reports[CALENDAR_VERSION]["fitThrough"],
                           marketSha256=sha(data/"market.json"),calendarSha256=sha(data/"calendar.json"),
                           model=sha(Path(__file__).with_name("workstation_calendar_breadth.py")),universe=len(symbols)))
    for v in versions:
        freeze_direction({**reports[v],"created":now.isoformat()},status,sessions,datetime.now(CHINA))
    return {v:len(read(FOLDER/f"forward-{v}-{today}.json")["predictions"]) for v in versions}


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--compare",action="store_true")
    print(run(replay=parser.parse_args().compare))
