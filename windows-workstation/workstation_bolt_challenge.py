"""Register, train and verify the local Chronos direction adapter after its public release."""
import argparse
import hashlib
import json
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file, save_file

from workstation_bolt_direction import Adapted, History, PROTOCOL, VERSION, checkpoint, fit_member, prob
from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data, broad_panel, checked_write
from workstation_crossmarket_study import historical_precision, metric, pack_mask
from workstation_direction_study import nonflat
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION, direction_path
from workstation_forward import FOLDER, read
from workstation_neural_challenge import replay_bytes


WORK=FOLDER/VERSION
DESIGN=WORK/"design.json"
STATE=WORK/"status.json"
REPORT=WORK/"results.json"


def state(**fields):
    tmp=WORK/(uuid.uuid4().hex+".tmp")
    tmp.write_text(json.dumps({**fields,"model":VERSION,"updated":datetime.now(timezone.utc).isoformat()}),encoding="utf8")
    os.replace(tmp,STATE)


def registered(plan,symbols,source):
    ref=direction_path(plan["batch"],CALENDAR_VERSION)
    baseline=read(ref)
    extras={p["start"] for p in baseline["transitionComparison"]["extraPeriods"]}
    groups=[("recent",p) for p in baseline["folds"]]
    groups.extend(("additional",p) for p in baseline["holdouts"]
                  if p["start"]>=PROTOCOL["firstTestDate"] and p["start"] not in extras)
    folds=[]
    daily={}
    for collection,period in groups:
        for sub in period.get("refits",[period]):
            begin,end=sub["start"],sub["end"]
            selected=[d for d in period["days"] if begin<=d["origin"]<=end]
            if {v["origin"] for v in selected}&daily.keys():
                raise ValueError("Registered Chronos windows overlap")
            daily.update({v["origin"]:v for v in selected})
            folds.append(dict(start=begin,end=end,through=sub["trainThrough"],group=collection,
                              period=period["start"],origins=[d["origin"] for d in selected]))
    design=dict(version=VERSION,protocol=PROTOCOL,batch=plan["batch"],symbols=symbols,folds=folds,
                source=source,referenceSha256=sha(ref),target=.60,
                dependencies={name:sha(Path(__file__).with_name("workstation_"+name+".py"))
                              for name in ("bolt_direction","bolt_challenge","calendar_breadth","relative_rank","transition_study")},
                evaluation="Post-release stock-date predictions, all four adapters, no confidence filtering.",
                weightsSource="https://huggingface.co/amazon/chronos-bolt-tiny/tree/"+PROTOCOL["releaseRevision"])
    checked_write(DESIGN,design)
    return folds,daily


def adapter(model):
    return {name:p.detach().cpu().contiguous() for name,p in model.named_parameters() if p.requires_grad}


def trained_member(history,data,target,seed,length,deadline):
    identity=hashlib.sha256((sha(DESIGN)+"|"+target+"|"+str(seed)+"|"+str(length)).encode()).hexdigest()
    path=WORK/f"{target}-{seed}-{length}.safetensors"
    receipt=path.with_suffix(".json")
    if not receipt.exists():
        model=fit_member(history,data,checkpoint(),seed,length,deadline)
        tmp=WORK/(uuid.uuid4().hex+".tmp")
        save_file(adapter(model),str(tmp),metadata={"identity":identity})
        os.replace(tmp,path)
        checked_write(receipt,dict(identity=identity,weights=sha(path),trainThrough=data["through"]))
        del model
    saved=read(receipt)
    if saved["identity"]!=identity or saved["weights"]!=sha(path) or saved["trainThrough"]!=data["through"]:
        raise ValueError("Adapter identity differs")
    copy=Adapted(checkpoint())
    keys={n for n,p in copy.named_parameters() if p.requires_grad}
    weights=load_file(str(path))
    if keys!=set(weights):
        raise ValueError("Saved adapter parameter set differs")
    copy.load_state_dict(weights,strict=False)
    return copy.eval().to("cuda")


def summarize(folds,labels,size):
    groups={};completed=0
    for f in folds:
        file=WORK/(f["start"]+".calls.json")
        key=(f["group"],f["period"])
        group=groups.setdefault(key,dict(expected=[],candidate=[],base=[]))
        group["expected"].extend(f["origins"])
        if not file.exists():
            continue
        saved=read(file)
        if (saved["design"]!=sha(DESIGN) or saved["through"]!=f["through"] or f["through"]>=f["start"]
                or [r["origin"] for r in saved["calls"]]!=f["origins"]):
            raise ValueError("Chronos replay identity differs")
        for row in saved["calls"]:
            counts=replay_bytes(row,size)
            ref=labels[row["origin"]]
            if any(counts["rank_control"][k]!=ref[k] for k in counts["rank_control"]):
                raise ValueError("Calendar control does not reproduce archived reference")
            group["candidate"].append(dict(origin=row["origin"],**counts["ensemble"]))
            group["base"].append(ref)
        completed+=1
    scores={}
    for name in ("recent","additional"):
        subset=[v for (label,_),v in groups.items() if label==name]
        full=[g for g in subset if [r["origin"] for r in g["candidate"]]==g["expected"]]
        def periods(key):
            return dict(holdouts=[dict(start=g["expected"][0],end=g["expected"][-1],days=g[key]) for g in full])
        scores[name]=dict(planned=len(subset),complete=len(full),
                          precision=historical_precision(periods("candidate"),periods("base")) if full else None)
    return dict(completedRefits=completed,totalRefits=len(folds),scores=scores)


def run(deadline,verify=False):
    WORK.mkdir(exist_ok=True)
    torch.use_deterministic_algorithms(True)
    torch.backends.cuda.matmul.allow_tf32=False
    torch.set_num_threads(2)
    plan,symbols,data,market,sessions,source=baseline_data()
    folds,labels=registered(plan,symbols,source)
    progress=summarize(folds,labels,len(symbols))
    if verify:
        print(progress,flush=True)
        return
    device=torch.cuda.get_device_name(0)
    state(state="training",deadline=deadline,device=device,**progress)
    days=broad_panel(symbols,data,market,sessions)
    base=CalendarBreadthStudy(days,sessions,len(symbols))
    history=History(days,sessions,len(symbols))
    digest=sha(DESIGN)
    try:
        for fold in folds:
            file=WORK/(fold["start"]+".calls.json")
            if file.exists():
                continue
            if time.time()>=deadline-8:
                raise TimeoutError()
            train=history.training_set(fold["start"])
            if train["through"]!=fold["through"]:
                raise ValueError("Adapter training cutoff differs from control")
            bfit,_,_,through,majority=base.fit_outer(days,fold["start"],None)
            if through!=fold["through"]:
                raise ValueError("Control training cutoff changed")
            test=[history.days[s] for s in fold["origins"]]
            control=[base.components(bfit,d)[:,-1] for d in test]
            combined=[np.zeros(len(d.indices)) for d in test]
            members=0
            for length in PROTOCOL["contexts"]:
                for seed in PROTOCOL["seeds"]:
                    state(state="training",deadline=deadline,device=device,origin=fold["start"],
                          context=length,completedMembers=members,**progress)
                    model=trained_member(history,train,fold["start"],seed,length,deadline)
                    for i,d in enumerate(test):
                        if time.time()>=deadline-2:
                            raise TimeoutError()
                        combined[i]+=prob(model,history,d,length)
                    del model
                    members+=1
                    print(fold["start"],"adapter",members,"of 4",flush=True)
            calls=[]
            for d,p,v in zip(test,control,combined,strict=True):
                ok=nonflat(d);ids=d.indices[ok];y=d.outcome[ok]>0
                measured=metric(p[ok],y,majority)
                if any(measured[k]!=labels[d.origin][k] for k in ("rows","hits","up","upCalls","upHits")):
                    raise ValueError("Control differs on original stock sample")
                change=np.clip(PROTOCOL["blend"]*(v/members-p),-PROTOCOL["maxChange"],PROTOCOL["maxChange"])
                calls.append(dict(origin=d.origin,due=d.due,eligible=pack_mask(len(symbols),ids),actualUp=pack_mask(len(symbols),ids[y]),
                                  upCalls={"rank_control":pack_mask(len(symbols),ids[p[ok]>=.5]),
                                           "ensemble":pack_mask(len(symbols),ids[(p+change)[ok]>=.5])}))
            checked_write(file,dict(design=digest,through=through,calls=calls))
            progress=summarize(folds,labels,len(symbols))
        checked_write(REPORT,dict(version=VERSION,design=digest,**progress))
        state(state="complete",deadline=deadline,device=device,**progress)
    except TimeoutError:
        state(state="time_limit",deadline=deadline,device=device,**progress)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--until",type=float,required=True)
    parser.add_argument("--verify",action="store_true")
    args=parser.parse_args()
    try:
        run(args.until,args.verify)
    except Exception as exc:
        if not args.verify:
            prior=read(STATE) if STATE.exists() else {}
            state(**{**prior,"state":"failed","error":type(exc).__name__})
        raise
