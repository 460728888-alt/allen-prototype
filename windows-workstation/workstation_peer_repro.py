"""Compare native BLAS configurations against archived peer member forecasts, without using outcomes."""
import argparse
import os
from pathlib import Path
import sys

if __name__=="__main__":
    os.environ["OPENBLAS_NUM_THREADS"]=sys.argv[1]

import numpy as np

from workstation_calendar_challenge import baseline_data,broad_panel,checked_write
from workstation_early_history import sha
from workstation_forward import read
from workstation_peer_challenge import DESIGN,WORK
from workstation_peer_disclosure import PROTOCOL,PeerDisclosure


def run(threads):
    _,symbols,data,market,sessions,_=baseline_data()
    history=broad_panel(symbols,data,market,sessions)
    model=PeerDisclosure(history,sessions,symbols,market["dataThrough"])
    days={d.origin:d for d in history};result={}
    for origin in ("2026-05-25","2017-01-03"):
        folds=read(DESIGN)["folds"]
        f=next((f for f in folds if f["start"]==origin),None)
        if f is None:
            f=next(f for f in folds if f["start"]>=origin and f["group"]=="common")
        s=f["start"];day=days[s]
        with np.load(WORK/("control-"+s+".npz"),allow_pickle=False) as z:
            control=z["p"][:len(day.indices)].copy()
        new=np.zeros(len(control));old=np.zeros_like(new);members=[]
        for k in range(PROTOCOL["maxMembers"]):
            p=WORK/(f"seed-{k:03}-"+s+".npz")
            if sha(p)!=read(p.with_suffix(".json"))["digest"]:
                raise ValueError("Member file changed")
            with np.load(p,allow_pickle=False) as z:
                target=z["p"][:len(control)]
            fit=model.fit(s,PROTOCOL["seedStart"]+k)
            pred=model.predict(fit,day,control).astype(np.float32)
            delta=np.abs(pred-target)
            members.append(dict(member=k,different=int((delta!=0).sum()),maxDelta=float(delta.max())))
            new+=pred;old+=target
        cut=PROTOCOL["maxMembers"]*.5
        result[s]=dict(members=members,stocks=len(control),directionDiff=int(((new>=cut)!=(old>=cut)).sum()),
                       maxEnsembleDelta=float(np.abs(new-old).max()/PROTOCOL["maxMembers"]))
    folder=WORK/"runtime-replay";folder.mkdir(exist_ok=True)
    checked_write(folder/(str(threads)+".json"),dict(code=sha(Path(__file__)),history=sha(DESIGN),threads=threads,folds=result))
    return {s:(r["directionDiff"],[v["member"] for v in r["members"] if v["different"]]) for s,r in result.items()}


if __name__=="__main__":
    cli=argparse.ArgumentParser();cli.add_argument("threads",type=int,choices=(1,2,4,8))
    print(run(cli.parse_args().threads))
