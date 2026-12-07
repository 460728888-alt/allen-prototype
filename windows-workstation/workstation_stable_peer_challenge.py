"""Register and verify a graph-stable peer ensemble on the same complete market windows."""
import argparse
from hashlib import sha256
import os
from pathlib import Path
import sys
import time

if __name__=="__main__":
    os.environ["OPENBLAS_NUM_THREADS"]="4" if "--cross-runtime" in sys.argv else "1"

import numpy as np

from workstation_calendar_challenge import baseline_data,broad_panel,checked_write,pack_mask
from workstation_crossmarket_study import historical_precision
from workstation_direction_study import nonflat
from workstation_early_history import sha
from workstation_forward import FOLDER,read
from workstation_neural_challenge import replay_bytes
from workstation_peer_challenge import DESIGN as SOURCE,REPORT as PARENT_RESULT,WORK as BASE
from workstation_stable_peers import PROTOCOL,VERSION,StablePeerDisclosure


WORK=FOLDER/VERSION
DESIGN=WORK/"design.json"


def enroll():
    WORK.mkdir(exist_ok=True)
    plan=read(SOURCE);parent=read(PARENT_RESULT)
    checked_write(DESIGN,dict(model=VERSION,protocol=PROTOCOL,source=sha(SOURCE),referenceTape=parent["calls"],
                             code={name:sha(Path(__file__).with_name("workstation_"+name+".py")) for name in
                                   ("stable_peers","stable_peer_challenge","peer_disclosure","relative_rank","filing_history")},
                             threads=1,crossRuntimeThreads=4,checkFolds=["2017-01-03","2026-05-25"],
                             coverage="All original 93 refits and all eligible non-flat stocks, no confidence filtering"))
    return plan


def evaluate_fold(f,model,days,size):
    s=f["start"];control_file=BASE/("control-"+s+".npz")
    if sha(control_file)!=read(control_file.with_suffix(".json"))["digest"]:
        raise ValueError("Control probabilities changed")
    with np.load(control_file,allow_pickle=False) as z:
        controls=np.split(z["p"],np.cumsum(z["sizes"])[:-1])
    totals=[np.zeros(len(c),dtype=np.float64) for c in controls]
    fingerprints=[]
    for k in range(PROTOCOL["members"]):
        fit=model.fit(s,PROTOCOL["parent"]["seedStart"]+k)
        if fit[2]!=f["through"] or fit[2]>=s:
            raise ValueError("Graph peer training cutoff changed")
        digest=sha256()
        for j,(origin,c) in enumerate(zip(f["origins"],controls,strict=True)):
            p=model.predict(fit,days[origin],c).astype("<f4")
            if not np.isfinite(p).all() or len(p)!=len(days[origin].indices):
                raise ValueError("Invalid peer forecast")
            digest.update(p.tobytes());totals[j]+=p
        fingerprints.append(digest.hexdigest())
    rows=[]
    for origin,c,total in zip(f["origins"],controls,totals,strict=True):
        d=days[origin];ok=nonflat(d);idx=d.indices[ok]
        rows.append(dict(origin=origin,due=d.due,eligible=pack_mask(size,idx),
                         actualUp=pack_mask(size,idx[d.outcome[ok]>0]),upCalls={
                             "rank_control":pack_mask(size,idx[c[ok]>=.5]),
                             "ensemble":pack_mask(size,idx[total[ok]>=.5*PROTOCOL["members"]])}))
    return dict(design=sha(DESIGN),trained=f["through"],stocks=size,probabilityHashes=fingerprints,days=rows)


def summarize(plan):
    source=BASE/"ensemble-024.calls.json"
    if sha(source)!=read(DESIGN)["referenceTape"]:
        raise ValueError("Original reference calls changed")
    refs={r["origin"]:r for r in read(source)["days"]};out={}
    for group in ("common","recent"):
        periods={}
        for f in (f for f in plan["folds"] if f["group"]==group):
            period=periods.setdefault(f["period"],dict(expected=[],new=[],control=[],previous=[]))
            period["expected"].extend(f["origins"]);path=WORK/(f["start"]+".json")
            if not path.exists():
                continue
            doc=read(path)
            if doc["design"]!=sha(DESIGN) or doc["trained"]!=f["through"] or [r["origin"] for r in doc["days"]]!=f["origins"]:
                raise ValueError("Invalid peer evidence")
            for row in doc["days"]:
                s=row["origin"];ref=refs[s]
                if any(row[k]!=ref[k] for k in ("origin","due","eligible","actualUp")) or row["upCalls"]["rank_control"]!=ref["upCalls"]["rank_control"]:
                    raise ValueError("Reference stock-level calls or labels differ")
                counts=replay_bytes(row,doc["stocks"]);prev=replay_bytes(ref,doc["stocks"])
                for key,vals in (("new",counts["ensemble"]),("control",counts["rank_control"]),("previous",prev["ensemble"])):
                    period[key].append(dict(origin=s,**vals))
        full=[p for p in periods.values() if [r["origin"] for r in p["new"]]==p["expected"]]
        def series(k):
            return dict(holdouts=[dict(start=p["expected"][0],end=p["expected"][-1],days=p[k]) for p in full])
        if len(full)==len(periods):
            r={k:historical_precision(series("new"),series(k)) for k in ("control","previous")}
            checked_write(WORK/(group+"-results.json"),r);out[group]=r
    return out


def run(deadline,verify,cross):
    plan=enroll()
    if verify:
        return summarize(plan)
    _,symbols,data,market,sessions,_=baseline_data()
    history=broad_panel(symbols,data,market,sessions)
    model=StablePeerDisclosure(history,sessions,symbols,market["dataThrough"])
    days={d.origin:d for d in history}
    chosen=read(DESIGN)["checkFolds"]
    folds=sorted(plan["folds"],key=lambda f:(f["start"] not in chosen, f["group"]!="recent", f["start"]))
    proof={}
    for f in folds:
        s=f["start"];path=WORK/(s+".json")
        if cross and s not in chosen or not cross and path.exists():
            continue
        if time.time()>=deadline-55:
            break
        doc=evaluate_fold(f,model,days,len(symbols))
        if cross:
            if read(path)!=doc:
                raise ValueError("Cross-runtime probability or stock direction mismatch at "+s)
            proof[s]=sha(path)
        else:
            checked_write(path,doc)
        print(s,len(doc["days"]),len(doc["probabilityHashes"]),flush=True)
    if cross:
        if set(proof)==set(chosen):
            checked_write(WORK/"cross-runtime.json",dict(design=sha(DESIGN),folds=proof,threads=[1,4]))
        return proof
    return summarize(plan)


if __name__=="__main__":
    cli=argparse.ArgumentParser();cli.add_argument("--until",type=float,required=True)
    cli.add_argument("--verify",action="store_true");cli.add_argument("--cross-runtime",action="store_true")
    args=cli.parse_args();print(run(args.until,args.verify,args.cross_runtime),flush=True)
