"""Evaluate the original, externally trained calendar model on the now reconciled ETF constituents."""
import argparse
from pathlib import Path
import time

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,broad_panel,checked_write,score_day
from workstation_crossmarket_study import historical_precision
from workstation_direction_study import archived_bars
from workstation_disclosed_challenge import label_masks,panel_for_members
from workstation_early_history import sha
from workstation_early_study import close_tape
from workstation_factor_reconciliation import CONTROL,RECEIPT,run as factor_inputs
from workstation_forecasts import CALENDAR_VERSION
from workstation_forward import FOLDER,read
from workstation_recovered_challenge import bits,counts,fill_recovered
from workstation_transfer_universe import PERIOD,PRICES,RECEIPT as OLD_INPUTS,prepare


WORK=FOLDER/"reconciled-etf-transfer"
DESIGN=WORK/"design.json"


def run(deadline,verify_only=False):
    plan,inputs=prepare()
    _,r=factor_inputs()
    if not all(r["outcomes"][s]["accepted"] for s in CONTROL):
        raise ValueError("Historical quote controls failed")
    _,syms,data,market,sessions,price_source=baseline_data()
    dates=[s for s in sessions if PERIOD[0]<=s<PERIOD[1]];pos={s:i for i,s in enumerate(dates)}
    path=FOLDER/("transfer-"+CALENDAR_VERSION+".json");prior=read(path)
    previous_calls=path.with_suffix(".settled-calls.json")
    if sha(previous_calls)!=prior["callsSha256"]:
        raise ValueError("External transfer reference changed")
    old=read(previous_calls)
    enrolled={k:v["selected"] for k,v in plan["portfolios"].items()}
    all_stocks=[s for pool in enrolled.values() for s in pool]
    if len(set(all_stocks))!=len(all_stocks) or set(all_stocks)&set(syms):
        raise ValueError("Overlapping research and external cohorts")
    WORK.mkdir(exist_ok=True)
    checked_write(DESIGN,dict(factor=sha(RECEIPT),primary=sha(OLD_INPUTS),prior=sha(path),priceSource=price_source,
                             models=[CALENDAR_VERSION],symbols=enrolled,code=sha(Path(__file__)),
                             rule="Same externally trained calendar and rank models; score every newly available mature stock-origin and verify every old label independently."))
    digest=sha(DESIGN);external={};labels={};previous={}
    for name,stocks in enrolled.items():
        ds={row["origin"]:row for row in old[name]["days"]};previous[name]=ds
        common=set(stocks)&inputs["files"].keys()
        added=sorted(s for s in set(stocks)-common if r["outcomes"][s]["accepted"])
        prices=close_tape(stocks,common,dates,PRICES)
        cube=np.full((len(dates),len(stocks),5),np.nan)
        for j,s in enumerate(stocks):
            if s in common:
                for dt,bar in archived_bars(s,PRICES,PERIOD):
                    if dt in pos:
                        cube[pos[dt],j]=bar
        fill_recovered(cube,prices,dates,stocks,added)
        idx=np.arange(len(stocks));labels[name]={s:label_masks(prices,pos[s],idx) for s in ds}
        if not verify_only:
            tape=panel_for_members(cube,dates,dict.fromkeys(dates,idx))
            external[name]=(CalendarBreadthStudy(tape,dates,len(stocks)),{d.origin:d for d in tape})
    if not verify_only:
        history=broad_panel(syms,data,market,sessions)
        trainer=CalendarBreadthStudy(history,sessions,len(syms))
    folds=next(iter(prior["cohorts"].values()))["years"]
    results={}
    for year in folds:
        for f in year["refits"]:
            start=f["start"];dest=WORK/(start+".json")
            if dest.exists() or verify_only:
                continue
            if time.time()>deadline-45:
                break
            fit,_,_,through,majority=trainer.fit_outer(history,start,None)
            if through!=f["trainThrough"] or through>=start:
                raise ValueError("External training cutoff changed")
            rows={}
            for name,stocks in enrolled.items():
                model,days=external[name]
                rows[name]=[score_day(days[s],fit,model,len(stocks),majority)[0]
                            for s in sorted(previous[name]) if start<=s<=f["end"]]
            checked_write(dest,dict(design=digest,through=through,cohorts=rows));print(start,flush=True)
    for name,stocks in enrolled.items():
        groups={};distinct=0
        for year in folds:
            expected=[s for s in previous[name] if year["start"]<=s<=year["end"]]
            tape={k:[] for k in ("all","rank","added","addedRank","common","former")}
            for f in year["refits"]:
                dest=WORK/(f["start"]+".json")
                if not dest.exists():
                    continue
                doc=read(dest)
                if doc["design"]!=digest or doc["through"]!=f["trainThrough"] or doc["through"]>=f["start"]:
                    raise ValueError("Wrong settlement vintage")
                for row in doc["cohorts"][name]:
                    s=row["origin"];old_row=previous[name][s];mask,actual,*_=labels[name][s]
                    if (row["eligible"]!=mask or row["actualUp"]!=actual or row["due"]!=old_row["due"]
                            or row["due"]!=dates[pos[s]+5]):
                        raise ValueError("External labels differ from independent price tape")
                    yes=bits(actual);ok=bits(mask);former=bits(old_row["eligible"]);add=ok&~former
                    if former&~ok or yes&former!=bits(old_row["actualUp"]):
                        raise ValueError("Original ETF labels changed")
                    a=bits(row["upCalls"]["ensemble"]);b=bits(row["upCalls"]["rank_control"])
                    c=bits(old_row["upCalls"]["ensemble"]);distinct|=ok
                    if (a|b)&~ok:
                        raise ValueError("Unexpected ETF direction outside scoring set")
                    for key,subset,call in (("all",ok,a),("rank",ok,b),("added",add,a),("addedRank",add,b),
                                             ("common",former,a),("former",former,c)):
                        tape[key].append(dict(origin=s,**counts(subset,yes,call)))
            if [r["origin"] for r in tape["all"]]==expected:
                groups[year["start"]]=tape
        if len(groups)!=len(folds):
            continue
        def series(key):
            return dict(holdouts=[dict(start=v[key][0]["origin"],end=v[key][-1]["origin"],days=v[key]) for v in groups.values()])
        metrics={"overall":historical_precision(series("all"),series("rank")),
                 "commonVsPrevious":historical_precision(series("common"),series("former"))}
        if all(sum(r["rows"] for r in v["added"]) for v in groups.values()):
            metrics["added"]=historical_precision(series("added"),series("addedRank"))
        results[name]=dict(selected=len(stocks),priorCoverage=len(set(stocks)&inputs["files"].keys()),
                           covered=len(set(stocks)&inputs["files"].keys())+sum(r["outcomes"][s]["accepted"] for s in set(stocks)-inputs["files"].keys()),
                           everScored=distinct.bit_count(),metrics=metrics)
    if len(results)==len(enrolled):
        checked_write(WORK/"results.json",dict(design=digest,pendingOrigins=prior["pendingOrigins"],cohorts=results))
    return results


if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--until",type=float,required=True);p.add_argument("--verify",action="store_true")
    a=p.parse_args();print(run(a.until,a.verify))
