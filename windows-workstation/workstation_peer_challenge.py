"""Budgeted ensemble of public filing/price-peer models, with sealed rolling predictions."""
import argparse
import base64
import json
import os
import time
import uuid
from datetime import datetime,timezone
from pathlib import Path

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data, broad_panel, checked_write
from workstation_crossmarket_study import historical_precision, metric, pack_mask
from workstation_data import PRIVATE
from workstation_direction_study import nonflat
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION,FILING_VERSION,MARGIN_VERSION,direction_path
from workstation_forward import FOLDER, read
from workstation_neural_challenge import replay_bytes
from workstation_peer_disclosure import PROTOCOL,VERSION,PeerDisclosure


WORK=FOLDER/VERSION
DESIGN=WORK/"design.json"
STATE=WORK/"status.json"
REPORT=WORK/"results.json"


def state(**fields):
    tmp=WORK/(uuid.uuid4().hex+".tmp")
    tmp.write_text(json.dumps({**fields,"model":VERSION,"updated":datetime.now(timezone.utc).isoformat()}),encoding="utf8")
    os.replace(tmp,STATE)


def save_npz(path,**arrays):
    tmp=WORK/(uuid.uuid4().hex+".tmp")
    with tmp.open("xb") as f:
        np.savez(f,**arrays)
    os.replace(tmp,path)


def register(plan,symbols,source):
    reference=direction_path(plan["batch"],CALENDAR_VERSION)
    report=read(reference)
    pinned={}
    for version in (FILING_VERSION,MARGIN_VERSION):
        path=direction_path(plan["batch"],version).with_suffix(".sources.json")
        manifest=read(path)
        for name,digest in manifest["archives"].items():
            if any(part in name for part in ("financial-statements/","margin-factors/","market-factors/")):
                if sha(PRIVATE/name)!=digest:
                    raise ValueError("Changed public factor file: "+name)
        pinned[version]=sha(path)
    extras={p["start"] for p in report["transitionComparison"]["extraPeriods"]}
    groups=[("recent",p) for p in report["folds"]]+[("common",p) for p in report["holdouts"] if p["start"] not in extras]
    folds=[];labels={}
    for name,p in groups:
        for part in p.get("refits",[p]):
            origins=[x["origin"] for x in p["days"] if part["start"]<=x["origin"]<=part["end"]]
            if set(origins)&labels.keys():
                raise ValueError("Duplicate forecast dates in ensemble")
            valid=set(origins)
            labels.update({r["origin"]:r for r in p["days"] if r["origin"] in valid})
            folds.append(dict(start=part["start"],end=part["end"],through=part["trainThrough"],
                              group=name,period=p["start"],origins=origins))
    design=dict(version=VERSION,protocol=PROTOCOL,batch=plan["batch"],sources=pinned,priceSource=source,
                reference=sha(reference),symbols=symbols,folds=folds,
                code={k:sha(Path(__file__).with_name("workstation_"+k+".py")) for k in
                      ("peer_disclosure","peer_challenge","filing_history","market_factors","margin_factors","calendar_breadth")},
                rule="Same held-out days and stocks as the calendar control. Only full seed passes count.")
    checked_write(DESIGN,design)
    return folds,labels


def control_data(fold,base,history,by_date,labels):
    path=WORK/("control-"+fold["start"]+".npz")
    receipt=path.with_suffix(".json")
    if not receipt.exists():
        fit,_,_,through,majority=base.fit_outer(history,fold["start"],None)
        if through!=fold["through"]:
            raise ValueError("Wrong baseline fit cutoff")
        v=[];size=[]
        for s in fold["origins"]:
            d=by_date[s]
            pred=base.components(fit,d)[:,-1]
            ok=nonflat(d)
            counts=metric(pred[ok],d.outcome[ok]>0,majority)
            if any(counts[k]!=labels[s][k] for k in ("rows","up","hits","upHits","upCalls")):
                raise ValueError("Control differs from archived counts")
            v.append(pred);size.append(len(pred))
        save_npz(path,p=np.concatenate(v),sizes=size)
        checked_write(receipt,dict(digest=sha(path),design=sha(DESIGN)))
    if read(receipt)!=dict(digest=sha(path),design=sha(DESIGN)):
        raise ValueError("Changed control file")
    with np.load(path,allow_pickle=False) as z:
        return np.split(z["p"],np.cumsum(z["sizes"])[:-1])


def receipts(folds):
    complete=0
    for step in range(PROTOCOL["maxMembers"]):
        marker=WORK/f"pass-{step:03}.json"
        if not marker.exists():
            break
        saved=read(marker)
        if saved["design"]!=sha(DESIGN) or len(saved["files"])!=len(folds):
            raise ValueError("Incomplete ensemble pass marker")
        complete+=1
    return complete


def finish(folds,labels,history,by_date,base,nstocks):
    n=receipts(folds)
    if not n:
        return None
    groups={};evidence=[]
    checks=[read(WORK/f"pass-{step:03}.json")["files"] for step in range(n)]
    for f in folds:
        control=control_data(f,base,history,by_date,labels)
        total=np.zeros(sum(map(len,control)),dtype=np.float64)
        for step,files in enumerate(checks):
            name=f"seed-{step:03}-{f['start']}.npz"
            if sha(WORK/name)!=files[name]:
                raise ValueError("Changed member forecast")
            with np.load(WORK/name,allow_pickle=False) as stored:
                p=stored["p"]
                if p.shape!=total.shape or not np.isfinite(p).all():
                    raise ValueError("Invalid ensemble probabilities")
                total+=p
        counts=np.cumsum([len(a) for a in control])
        parts=np.split(total/n,counts[:-1])
        group=groups.setdefault((f["group"],f["period"]),{"candidate":[],"base":[]})
        for origin,p,c in zip(f["origins"],parts,control,strict=True):
            d=by_date[origin];valid=nonflat(d);y=d.outcome[valid]>0;idx=d.indices[valid]
            row=dict(origin=origin,due=d.due,eligible=pack_mask(nstocks,idx),actualUp=pack_mask(nstocks,idx[y]),
                     upCalls={"rank_control":pack_mask(nstocks,idx[c[valid]>=.5]),"ensemble":pack_mask(nstocks,idx[p[valid]>=.5])})
            verified=replay_bytes(row,nstocks)
            if any(verified["rank_control"][k]!=labels[origin][k] for k in verified["rank_control"]):
                raise ValueError("Final control replay failed")
            evidence.append(row)
            group["candidate"].append(dict(origin=origin,**verified["ensemble"]))
            group["base"].append(labels[origin])
    scores={}
    for name in ("common","recent"):
        selected=[g for (label,_),g in groups.items() if label==name]
        def summary(key):
            return dict(holdouts=[dict(start=g[key][0]["origin"],end=g[key][-1]["origin"],days=g[key]) for g in selected])
        scores[name]=historical_precision(summary("candidate"),summary("base"))
    calls=WORK/f"ensemble-{n:03}.calls.json"
    checked_write(calls,dict(design=sha(DESIGN),completePasses=n,days=evidence))
    report=dict(version=VERSION,design=sha(DESIGN),completePasses=n,refitsPerPass=len(folds),scores=scores,calls=sha(calls))
    checked_write(REPORT,report)
    return report


def run(deadline,verify=False):
    WORK.mkdir(exist_ok=True)
    plan,symbols,data,market,sessions,price_source=baseline_data()
    folds,labels=register(plan,symbols,price_source)
    n=receipts(folds)
    if not verify:
        state(state="preparing",completedPasses=n,foldsPerPass=len(folds),deadline=deadline)
    history=broad_panel(symbols,data,market,sessions)
    days={d.origin:d for d in history}
    base=CalendarBreadthStudy(history,sessions,len(symbols))
    if verify or REPORT.exists():
        return finish(folds,labels,history,days,base,len(symbols))
    study=PeerDisclosure(history,sessions,symbols,market["dataThrough"])
    digest=sha(DESIGN)
    # Reserve time for independently rebuilding and verifying the published stock-level call tape.
    fit_deadline=deadline-75
    for step in range(n,PROTOCOL["maxMembers"]):
        files={}
        seed=PROTOCOL["seedStart"]+step
        for i,fold in enumerate(folds):
            if time.time()>=fit_deadline:
                break
            name=f"seed-{step:03}-{fold['start']}.npz"; path=WORK/name
            state(state="training",deadline=deadline,completedPasses=step,foldsPerPass=len(folds),
                  currentFold=i+1,origin=fold["start"],maxPasses=PROTOCOL["maxMembers"])
            control=control_data(fold,base,history,days,labels)
            receipt=path.with_suffix(".json")
            if not receipt.exists():
                fit=study.fit(fold["start"],seed)
                if fit[2]!=fold["through"]:
                    raise ValueError("Peer/filing training boundary differs")
                preds=[study.predict(fit,days[s],c) for s,c in zip(fold["origins"],control,strict=True)]
                if any(not np.isfinite(v).all() for v in preds):
                    raise ValueError("Nonfinite conditional probability")
                save_npz(path,p=np.concatenate(preds).astype(np.float32))
                checked_write(receipt,dict(design=digest,through=fit[2],seed=seed,digest=sha(path)))
            files[name]=sha(path)
            if read(receipt)!=dict(design=digest,through=fold["through"],seed=seed,digest=files[name]):
                raise ValueError("Invalid stored member forecast")
        if len(files)!=len(folds):
            break
        checked_write(WORK/f"pass-{step:03}.json",dict(design=digest,files=files))
        print("Completed all",len(folds),"folds of member",step+1,flush=True)
    result=finish(folds,labels,history,days,base,len(symbols))
    state(state="complete" if receipts(folds)==PROTOCOL["maxMembers"] else "time_limit",deadline=deadline,
          completedPasses=receipts(folds),foldsPerPass=len(folds),scores=result["scores"] if result else None)
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--until",type=float,required=True)
    parser.add_argument("--verify",action="store_true")
    args=parser.parse_args()
    try:
        run(args.until,args.verify)
    except Exception as e:
        if not args.verify:
            previous=read(STATE) if STATE.exists() else {}
            state(**{**previous,"state":"failed","error":type(e).__name__})
        raise
