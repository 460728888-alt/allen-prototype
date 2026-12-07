"""Frozen comparison of the market-state analog and calendar breadth on identical observations."""
import argparse
import time
from pathlib import Path

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,broad_panel,checked_write,pack_mask
from workstation_crossmarket_study import historical_precision
from workstation_direction_study import nonflat
from workstation_disclosed_challenge import DESIGN as ANNUAL_DESIGN,WORK as ANNUAL,membership,panel_for_members,price_data
from workstation_disclosed_universe import INPUTS,prepare
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION
from workstation_forward import FOLDER,read
from workstation_market_analog import MarketAnalog,PROTOCOL,VERSION
from workstation_neural_challenge import replay_bytes
from workstation_peer_challenge import DESIGN as COMMON_DESIGN,REPORT as COMMON_RESULT,WORK as COMMON


WORK=FOLDER/VERSION
DESIGN=WORK/"design.json"


def register():
    WORK.mkdir(exist_ok=True)
    frozen=read(COMMON_DESIGN);peer=read(COMMON_RESULT)
    if peer["design"]!=sha(COMMON_DESIGN) or peer["completePasses"]!=24:
        raise ValueError("Original calendar controls are incomplete")
    calendar=read(ANNUAL_DESIGN)
    folds=[dict(group=f["group"],period=f["period"],start=f["start"],dates=f["origins"]) for f in frozen["folds"]]
    dates=calendar["dates"]
    for year in sorted({s[:4] for s in dates}):
        block=[s for s in dates if s[:4]==year]
        for i in range(0,len(block),35):
            chunk=block[i:i+35]
            folds.append(dict(group="annual",period=year,start=chunk[0],dates=chunk))
    plan=dict(version=VERSION,protocol=PROTOCOL,common=sha(COMMON_DESIGN),annual=sha(ANNUAL_DESIGN),
              publicMembership=sha(INPUTS),calendarTape=peer["calls"],folds=folds,
              source={p:sha(Path(__file__).with_name("workstation_"+p+".py")) for p in ("market_analog","analog_challenge","calendar_breadth")},
              primary="All 18 common windows; three recent windows and the historical annual memberships reported separately. No tuning on these groups.")
    checked_write(DESIGN,plan)
    return plan


def run_cohort(plan,annual,deadline,verify):
    _,symbols,data,market,sessions,_=baseline_data()
    folds=[f for f in plan["folds"] if (f["group"]=="annual")==annual]
    if annual:
        holdings,inputs=prepare()
        symbols=inputs["symbols"]
        if not verify:
            cohorts=membership(holdings,symbols,sessions)
            cube,prices=price_data(sessions,symbols,inputs["files"])
            history=panel_for_members(cube,sessions,cohorts)
            del cube,prices
        refs={}
        for f in folds:
            doc=read(ANNUAL/CALENDAR_VERSION/(f["start"]+".calls.json"))
            if doc["design"]!=sha(ANNUAL_DESIGN):
                raise ValueError("Historical membership forecast provenance differs")
            refs.update({row["origin"]:row for row in doc["days"]})
        control_name="ensemble"
    else:
        name="ensemble-%03d.calls.json"%read(COMMON_RESULT)["completePasses"]
        if sha(COMMON/name)!=plan["calendarTape"]:
            raise ValueError("Changed historical calendar reference")
        refs={r["origin"]:r for r in read(COMMON/name)["days"]}
        control_name="rank_control"
        if not verify:
            history=broad_panel(symbols,data,market,sessions)
    if not verify:
        model=MarketAnalog(history)
        days={d.origin:d for d in history}
        if annual:
            calendar=CalendarBreadthStudy(history,sessions,len(symbols))
    groups={};digest=sha(DESIGN)
    for f in folds:
        key=(f["group"],f["period"])
        period=groups.setdefault(key,dict(requested=[],new=[],control=[]))
        period["requested"].extend(f["dates"])
        path=WORK/(f["group"]+"-"+f["start"]+".json")
        if not path.exists() and not verify and time.time()<deadline-45:
            fit=model.fit(f["start"])
            if fit.through>=f["start"]:
                raise ValueError("Unsettled analog training label")
            if annual:
                parent=calendar.fit_outer(history,f["start"],None)
                controls=[calendar.components(parent[0],days[s])[:,-1] for s in f["dates"]]
            else:
                file=COMMON/("control-"+f["start"]+".npz");receipt=read(file.with_suffix(".json"))
                if receipt!=dict(digest=sha(file),design=plan["common"]):
                    raise ValueError("Calendar probability receipt failed")
                with np.load(file,allow_pickle=False) as z:
                    controls=np.split(z["p"],np.cumsum(z["sizes"])[:-1])
            rows=[]
            for s,c in zip(f["dates"],controls,strict=True):
                d=days[s];ok=nonflat(d);idx=d.indices[ok]
                p=model.predict(fit,d,c)
                if not np.isfinite(p).all() or len(p)!=len(d.indices):
                    raise ValueError("Missing analog forecast")
                rows.append(dict(origin=s,due=d.due,eligible=pack_mask(len(symbols),idx),
                            actualUp=pack_mask(len(symbols),idx[d.outcome[ok]>0]),upCalls={
                                "rank_control":pack_mask(len(symbols),idx[c[ok]>=.5]),
                                "ensemble":pack_mask(len(symbols),idx[p[ok]>=.5])}))
            checked_write(path,dict(design=digest,trained=fit.through,days=rows))
            print(f["group"],f["start"],len(rows),flush=True)
        if not path.exists():
            continue
        chunk=read(path)
        if (chunk["design"]!=digest or chunk["trained"]>=f["start"]
                or [r["origin"] for r in chunk["days"]]!=f["dates"]):
            raise ValueError("Forecast file or dates changed")
        for row in chunk["days"]:
            s=row["origin"];ref=refs[s]
            if any(row[k]!=ref[k] for k in ("due","eligible","actualUp")) or row["upCalls"]["rank_control"]!=ref["upCalls"][control_name]:
                raise ValueError("Original observations or control predictions changed for "+s)
            counts=replay_bytes(row,len(symbols))
            period["new"].append(dict(origin=s,**counts["ensemble"]))
            period["control"].append(dict(origin=s,**counts["rank_control"]))
    summary={}
    for name in sorted({a for a,_ in groups}):
        requested=[v for (g,_),v in groups.items() if g==name]
        complete=[v for v in requested if [r["origin"] for r in v["new"]]==v["requested"]]
        def periods(k):
            return dict(holdouts=[dict(start=v["requested"][0],end=v["requested"][-1],days=v[k]) for v in complete])
        if len(complete)==len(requested):
            result=historical_precision(periods("new"),periods("control"))
            checked_write(WORK/(name+"-results.json"),result)
            summary[name]=result
    return summary


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--until",type=float,required=True)
    cli.add_argument("--verify",action="store_true")
    args=cli.parse_args()
    plan=register()
    for annual in (False,True):
        if args.verify or time.time()<args.until-45:
            print(run_cohort(plan,annual,args.until,args.verify),flush=True)
