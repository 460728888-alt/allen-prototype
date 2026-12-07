"""Complete the temporal study's oldest cold-start fold using an already sealed prior price archive."""
import argparse
import time
from pathlib import Path

import numpy as np

from workstation_calendar_challenge import baseline_data,broad_panel,checked_write,pack_mask
from workstation_direction_study import archived_bars,nonflat,panel
from workstation_early_history import FOLDER as EARLY,INDICES,PERIOD,prepare,sha
from workstation_forward import read
from workstation_temporal_breadth import PROTOCOL,TemporalBreadth
from workstation_temporal_challenge import DESIGN,PEER,WORK,enroll,fit_cohort,verify


def warm_fold(plan,fold):
    _,symbols,data,market,sessions,_=baseline_data()
    receipt,source=prepare(symbols)
    marker=WORK/"cold-start-sources.json"
    checked_write(marker,dict(design=sha(DESIGN),sources=sha(receipt),cutoff=fold["start"],
                  sourceCode=sha(Path(__file__)),rule="Attach only already sealed earlier observations for the oldest insufficient fold. Keep the registered minimum and every evaluation date."))
    history=broad_panel(symbols,data,market,sessions)
    earliest=sessions[0]
    prior_dates=sorted({d for s in INDICES for d,_ in archived_bars(s,EARLY/"indices",PERIOD) if d<earliest})
    included=set(source["included"])
    prior=panel(prior_dates,symbols,lambda s:archived_bars(s,EARLY,PERIOD) if s in included else ())
    # Keep the immutable source boundary separate, including the five-session label.
    earlier=[d for d in prior if d.due and d.due<earliest]
    if not earlier or prior_dates[-1]>=earliest:
        raise ValueError("Historical warm-up dates overlap the main dataset")
    tape={d.origin:d for d in history}
    model=TemporalBreadth(earlier+history,prior_dates+sessions)
    fit=model.fit(fold["start"])
    if fit[-1]>=fold["start"]:
        raise ValueError("Invalid warm-up maturity")
    p=PEER/("control-"+fold["start"]+".npz")
    ref=read(p.with_suffix(".json"))
    if sha(p)!=ref["digest"]:
        raise ValueError("Calendar control changed")
    with np.load(p,allow_pickle=False) as z:
        control=np.split(z["p"],np.cumsum(z["sizes"])[:-1])
    broad=model.breadth(fit,fold["dates"]);rows=[]
    for s,b,c in zip(fold["dates"],broad,control,strict=True):
        d=tape[s];ok=nonflat(d);idx=d.indices[ok];v=model.predict(b,c)
        rows.append(dict(origin=s,due=d.due,eligible=pack_mask(len(symbols),idx),
                         actualUp=pack_mask(len(symbols),idx[d.outcome[ok]>0]),
                         breadth=float(b) if np.isfinite(b) else None,upCalls={
                             "rank_control":pack_mask(len(symbols),idx[c[ok]>=.5]),
                             "ensemble":pack_mask(len(symbols),idx[v[ok]>=.5])}))
    checked_write(WORK/(fold["group"]+"-"+fold["start"]+".json"),
                  dict(design=sha(DESIGN),additionalPrior=sha(marker),trained=fit[-1],stocks=len(symbols),days=rows))


if __name__=="__main__":
    cli=argparse.ArgumentParser();cli.add_argument("--until",type=float,required=True)
    deadline=cli.parse_args().until
    plan=enroll();first=next(f for f in plan["folds"] if f["group"]=="common")
    if not (WORK/("common-"+first["start"]+".json")).is_file() and time.time()<deadline-120:
        warm_fold(plan,first)
    for annual in (False,True):
        if time.time()<deadline-100:
            fit_cohort([f for f in plan["folds"] if (f["group"]=="annual")==annual],annual,deadline)
        print(verify(plan),flush=True)
