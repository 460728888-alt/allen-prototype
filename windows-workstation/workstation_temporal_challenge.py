"""Run the registered sequence model and reproduce each historical stock-level direction call."""
import argparse
import time
from pathlib import Path

import numpy as np

from workstation_analog_challenge import DESIGN as INPUT_PLAN,WORK as CONTROLS
from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,broad_panel,checked_write,pack_mask
from workstation_crossmarket_study import historical_precision
from workstation_direction_study import nonflat
from workstation_disclosed_challenge import membership,panel_for_members,price_data
from workstation_disclosed_universe import prepare
from workstation_early_history import sha
from workstation_forward import FOLDER,read
from workstation_neural_challenge import replay_bytes
from workstation_peer_challenge import WORK as PEER
from workstation_temporal_breadth import PROTOCOL,VERSION,TemporalBreadth


WORK=FOLDER/VERSION
DESIGN=WORK/"design.json"


def enroll():
    reference=read(INPUT_PLAN)
    WORK.mkdir(exist_ok=True)
    design=dict(model=VERSION,protocol=PROTOCOL,folds=reference["folds"],baseline=sha(INPUT_PLAN),
                code={name:sha(Path(__file__).with_name("workstation_"+name+".py")) for name in
                      ("temporal_challenge","temporal_breadth","market_analog","calendar_breadth")},
                rule="Score all stocks with complete nonflat outcomes. Use historical probabilities and the identical calendar control. Evaluate common, recent and disclosed separately.")
    checked_write(DESIGN,design)
    return design


def fit_cohort(folds,annual,deadline):
    _,symbols,data,market,sessions,_=baseline_data()
    if annual:
        holdings,inputs=prepare()
        symbols=inputs["symbols"];cohorts=membership(holdings,symbols,sessions)
        cube,prices=price_data(sessions,symbols,inputs["files"])
        history=panel_for_members(cube,sessions,cohorts)
        del cube,prices
        calendar=CalendarBreadthStudy(history,sessions,len(symbols))
    else:
        history=broad_panel(symbols,data,market,sessions)
    tape={d.origin:d for d in history}
    model=TemporalBreadth(history,sessions)
    digest=sha(DESIGN);durations=[]
    for f in folds:
        file=WORK/(f["group"]+"-"+f["start"]+".json")
        if file.exists():
            continue
        if time.time()>deadline-max(45,max(durations[-3:],default=30)*1.5):
            break
        start=time.monotonic()
        fit=model.fit(f["start"])
        if fit[-1]>=f["start"]:
            raise ValueError("Unsettled outcomes in sequence model")
        broad=model.breadth(fit,f["dates"])
        if annual:
            parent=calendar.fit_outer(history,f["start"],None)
            controls=[calendar.components(parent[0],tape[s])[:,-1] for s in f["dates"]]
        else:
            p=PEER/("control-"+f["start"]+".npz")
            if sha(p)!=read(p.with_suffix(".json"))["digest"]:
                raise ValueError("Calendar control changed")
            with np.load(p,allow_pickle=False) as z:
                controls=np.split(z["p"],np.cumsum(z["sizes"])[:-1])
        rows=[]
        for s,b,c in zip(f["dates"],broad,controls,strict=True):
            d=tape[s];ok=nonflat(d);idx=d.indices[ok]
            p=model.predict(b,c)
            if len(p)!=len(d.indices) or not np.isfinite(p).all():
                raise ValueError("Invalid temporal prediction")
            rows.append(dict(origin=s,due=d.due,eligible=pack_mask(len(symbols),idx),
                             actualUp=pack_mask(len(symbols),idx[d.outcome[ok]>0]),
                             breadth=float(b) if np.isfinite(b) else None,upCalls={
                                 "rank_control":pack_mask(len(symbols),idx[c[ok]>=.5]),
                                 "ensemble":pack_mask(len(symbols),idx[p[ok]>=.5])}))
        checked_write(file,dict(design=digest,trained=fit[-1],stocks=len(symbols),days=rows))
        durations.append(time.monotonic()-start)
        print(f["group"],f["start"],len(rows),round(durations[-1],1),flush=True)


def verify(design):
    digest=sha(DESIGN);out={}
    for group in ("common","recent","annual"):
        periods={}
        for f in design["folds"]:
            if f["group"]!=group:
                continue
            period=periods.setdefault(f["period"],dict(requested=[],new=[],control=[]))
            period["requested"].extend(f["dates"])
            name=group+"-"+f["start"]+".json"
            if not (WORK/name).is_file():
                continue
            chunk=read(WORK/name);ref=read(CONTROLS/name)
            if (chunk["design"]!=digest or chunk["trained"]>=f["start"] or ref["design"]!=design["baseline"]
                    or [r["origin"] for r in chunk["days"]]!=f["dates"]):
                raise ValueError("Historical inputs, dates or training cutoff differ")
            for r,old in zip(chunk["days"],ref["days"],strict=True):
                if any(r[k]!=old[k] for k in ("origin","due","eligible","actualUp")) or r["upCalls"]["rank_control"]!=old["upCalls"]["rank_control"]:
                    raise ValueError("Matched stock-level denominator or control changed")
                counts=replay_bytes(r,chunk["stocks"])
                for k,model in (("new","ensemble"),("control","rank_control")):
                    period[k].append(dict(origin=r["origin"],**counts[model]))
        valid=[p for p in periods.values() if [r["origin"] for r in p["new"]]==p["requested"]]
        def series(k):
            return dict(holdouts=[dict(start=p["requested"][0],end=p["requested"][-1],days=p[k]) for p in valid])
        if len(valid)==len(periods):
            result=historical_precision(series("new"),series("control"))
            checked_write(WORK/(group+"-results.json"),result);out[group]=result
    return out


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--until",type=float,required=True);parser.add_argument("--verify",action="store_true")
    args=parser.parse_args();plan=enroll()
    if not args.verify:
        for annual in (False,True):
            if time.time()<args.until-50:
                fit_cohort([f for f in plan["folds"] if (f["group"]=="annual")==annual],annual,args.until)
                verify(plan)
    print(verify(plan),flush=True)
