"""Evaluate saved Chronos adapters on disjoint holdings without training on either ETF."""
import hashlib
from pathlib import Path

import numpy as np
from safetensors.torch import load_file

from workstation_bolt_challenge import DESIGN as ADAPTER_DESIGN, WORK as ADAPTERS
from workstation_bolt_direction import Adapted, History, PROTOCOL, VERSION, checkpoint, prob
from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,broad_panel,checked_write
from workstation_crossmarket_study import historical_precision,pack_mask
from workstation_direction_study import archived_bars,nonflat,panel
from workstation_early_history import sha
from workstation_early_study import close_tape
from workstation_forward import FOLDER,read
from workstation_neural_challenge import replay_bytes
from workstation_transfer_universe import PERIOD,PRICES,RECEIPT,REGISTER,prepare


ROOT=FOLDER/"transfer-chronos-adapters"


def validate(data,closes,dates,size):
    groups={}
    for record in data:
        s=record["origin"];i=dates.index(s)
        span=closes[i-20:i+6]
        if len(span)!=26 or record["due"]!=dates[i+5]:
            raise ValueError("Wrong transfer forecast horizon")
        valid=np.isfinite(span).all(axis=0)&(span>0).all(axis=0)&(span[-1]!=span[20])
        actual=valid&(span[-1]>span[20])
        if record["eligible"]!=pack_mask(size,np.flatnonzero(valid)) or record["actualUp"]!=pack_mask(size,np.flatnonzero(actual)):
            raise ValueError("Held-out labels differ from original price tapes")
        counts=replay_bytes(record,size)
        g=groups.setdefault((record["group"],record["period"]),{"new":[],"old":[]})
        for key,method in (("new","ensemble"),("old","rank_control")):
            g[key].append(dict(origin=s,**counts[method]))
    out={}
    for name in ("recent","additional"):
        subset=[g for (label,_),g in groups.items() if label==name]
        def periods(k):
            return dict(holdouts=[dict(start=g[k][0]["origin"],end=g[k][-1]["origin"],days=g[k]) for g in subset])
        out[name]=historical_precision(periods("new"),periods("old"))
    return out


def run():
    plan,inputs=prepare()
    _,names,data,market,sessions,source=baseline_data()
    design=read(ADAPTER_DESIGN)
    trained=read(ADAPTERS/"results.json")
    if trained["completedRefits"]!=len(design["folds"]) or design["symbols"]!=names or design["batch"]!=plan["batch"]:
        raise ValueError("Complete adapters for the registered stock universe are required")
    cohorts={n:p["selected"] for n,p in plan["portfolios"].items()}
    if set(names)&{s for p in cohorts.values() for s in p}:
        raise ValueError("Training/held-out stock leakage")
    ROOT.mkdir(exist_ok=True)
    meta=dict(version=VERSION,adapters=sha(ADAPTER_DESIGN),design=sha(REGISTER),inputs=sha(RECEIPT),
              training=source,evaluator=sha(Path(__file__)),folds=len(design["folds"]),reference="calendar-breadth-bag-v1")
    checked_write(ROOT/"design.json",meta)
    dates=[d for d in sessions if PERIOD[0]<=d<PERIOD[1]]
    stored=ROOT/"calls.json"
    if not stored.exists():
        history=broad_panel(names,data,market,sessions)
        base=CalendarBreadthStudy(history,sessions,len(names))
        datasets={}
        for name,stocks in cohorts.items():
            d=panel(dates,stocks,lambda s:archived_bars(s,PRICES,PERIOD) if s in inputs["files"] else ())
            datasets[name]=(CalendarBreadthStudy(d,dates,len(stocks)),History(d,dates,len(stocks)),{r.origin:r for r in d})
        calls={k:[] for k in cohorts}
        for fold in design["folds"]:
            fit,_,_,through,_=base.fit_outer(history,fold["start"],None)
            if through!=fold["through"]:
                raise ValueError("Baseline and adapters use different training cutoffs")
            scores={n:{s:np.zeros(len(datasets[n][2][s].indices)) for s in fold["origins"]} for n in cohorts}
            nmodels=0
            for length in PROTOCOL["contexts"]:
                for seed in PROTOCOL["seeds"]:
                    path=ADAPTERS/f"{fold['start']}-{seed}-{length}.safetensors"
                    receipt=read(path.with_suffix(".json"))
                    wanted=hashlib.sha256((meta["adapters"]+"|"+fold["start"]+"|"+str(seed)+"|"+str(length)).encode()).hexdigest()
                    if receipt!=dict(identity=wanted,weights=sha(path),trainThrough=through):
                        raise ValueError("Adapter parameters changed after training")
                    model=Adapted(checkpoint())
                    weights=load_file(str(path))
                    if set(weights)!={k for k,p in model.named_parameters() if p.requires_grad}:
                        raise ValueError("Incomplete adapter")
                    model.load_state_dict(weights,strict=False)
                    model.eval().to("cuda")
                    for name,(_,tape,by_day) in datasets.items():
                        for s in fold["origins"]:
                            scores[name][s]+=prob(model,tape,by_day[s],length)
                    del model
                    nmodels+=1
            for name,(external,_,by_day) in datasets.items():
                size=len(cohorts[name])
                for s in fold["origins"]:
                    d=by_day[s];control=external.components(fit,d)[:,-1]
                    p=control+np.clip(PROTOCOL["blend"]*(scores[name][s]/nmodels-control),
                                      -PROTOCOL["maxChange"],PROTOCOL["maxChange"])
                    ok=nonflat(d);ids=d.indices[ok];y=d.outcome[ok]>0
                    calls[name].append(dict(origin=s,due=d.due,group=fold["group"],period=fold["period"],
                                            eligible=pack_mask(size,ids),actualUp=pack_mask(size,ids[y]),
                                            upCalls={"rank_control":pack_mask(size,ids[control[ok]>=.5]),"ensemble":pack_mask(size,ids[p[ok]>=.5])}))
            print("Replayed held-out adapters:",fold["end"],flush=True)
        checked_write(stored,calls)
    calls=read(stored);results={}
    expected=[s for f in design["folds"] for s in f["origins"]]
    for name,stocks in cohorts.items():
        if [r["origin"] for r in calls[name]]!=expected or len(expected)!=len(set(expected)):
            raise ValueError("Held-out origins are missing or repeated")
        prices=close_tape(stocks,set(inputs["files"]),dates,PRICES)
        results[name]=validate(calls[name],prices,dates,len(stocks))
    report=dict(**meta,calls=sha(stored),scores=results)
    checked_write(ROOT/"results.json",report)
    return results


if __name__=="__main__":
    print(run())
