"""Freeze research-only close predictions and replay their first-day historical evidence."""
import argparse
from datetime import datetime
import os
from pathlib import Path
import sys

# The historical peer graph was fitted with four OpenBLAS threads. Rounding of
# marginal correlations can change neighbour ordering and the resulting trees.
if __name__=="__main__" and len(sys.argv)>1:
    os.environ["OPENBLAS_NUM_THREADS"]="4" if sys.argv[1]=="peer-disclosure-bag-v1" else "1"

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,broad_panel,pack_mask
from workstation_calendar_live import load_panel,seal_window
from workstation_crossmarket_study import prospective_cutoff
from workstation_data import active_site
from workstation_direction_study import nonflat
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION,RANK_VERSION
from workstation_forward import CHINA,FOLDER,SHADOW_STUDIES,create_once,freeze_direction,read,verified_close


PEER,NEURAL,STABLE=SHADOW_STUDIES
CONTROL={PEER:CALENDAR_VERSION,NEURAL:RANK_VERSION,STABLE:CALENDAR_VERSION}


def certificate(version):
    name={PEER:"workstation_peer_disclosure.py",NEURAL:"workstation_neural_breadth.py",STABLE:"workstation_stable_peers.py"}[version]
    from importlib.metadata import version as package_version
    libraries=["numpy","scipy","lightgbm"]+(["torch"] if version==NEURAL else [])
    dependencies=["workstation_relative_rank.py","workstation_calendar_breadth.py","workstation_transition_study.py"]
    if version!=NEURAL:
        dependencies+=["workstation_peer_disclosure.py","workstation_filing_history.py"]
    return dict(runner=sha(Path(__file__)),estimator=sha(Path(__file__).with_name(name)),version=version,
                dependencies={p:sha(Path(__file__).with_name(p)) for p in dependencies},
                blasThreads=os.environ.get("OPENBLAS_NUM_THREADS"),
                packages={name:package_version(name) for name in libraries})


def proof_path(version):
    from hashlib import sha256
    import json
    key=sha256(json.dumps(certificate(version),sort_keys=True).encode()).hexdigest()[:24]
    return FOLDER/version/("forward-replay-"+key+".json")


def estimate(version,history,sessions,symbols,through,day,cutoff,check_members=False):
    if version==NEURAL:
        from workstation_neural_breadth import NeuralBreadthStudy
        model=NeuralBreadthStudy(history,sessions,len(symbols))
        fit,trained,majority=model.fit_outer(history,cutoff)
        values=model.components(fit,day)
        return values[:,-1],values[:,0],trained,majority
    from workstation_filing_history import snapshot
    from workstation_peer_disclosure import PROTOCOL,PeerDisclosure
    if version==STABLE:
        from workstation_stable_peers import PROTOCOL as stable,StablePeerDisclosure
        folder=FOLDER/STABLE
        runtime=read(folder/"cross-runtime.json")
        if (runtime["design"]!=sha(folder/"design.json") or len(runtime["folds"])!=2
                or any(sha(folder/(s+".json"))!=digest for s,digest in runtime["folds"].items())
                or read(folder/"common-results.json")["control"]["periods"]!=18
                or read(folder/"recent-results.json")["control"]["periods"]!=3):
            raise ValueError("Stable peer implementation has not passed the full historical replay")
        members=stable["members"];kind=StablePeerDisclosure
    else:
        receipt=read(FOLDER/PEER/"results.json")
        if receipt["completePasses"]!=PROTOCOL["maxMembers"]:
            raise ValueError("Incomplete historical ensemble")
        members=receipt["completePasses"];kind=PeerDisclosure
    snapshot(symbols,through)
    parent=CalendarBreadthStudy(history,sessions,len(symbols))
    fit,_,_,trained,majority=parent.fit_outer(history,cutoff,None)
    control=parent.components(fit,day)[:,-1]
    del parent,fit
    model=kind(history,sessions,symbols,through)
    total=np.zeros_like(control,dtype=np.float64)
    for k in range(members):
        member=model.fit(cutoff,PROTOCOL["seedStart"]+k)
        if member[2]!=trained:
            raise ValueError("Unmatched peer and calendar training periods")
        scores=model.predict(member,day,control).astype(np.float32)
        if check_members and version==PEER:
            evidence=FOLDER/PEER/(f"seed-{k:03}-"+cutoff+".npz")
            if read(evidence.with_suffix(".json"))["digest"]!=sha(evidence):
                raise ValueError("Stored historical member digest mismatch")
            with np.load(evidence,allow_pickle=False) as archive:
                if not np.array_equal(scores,archive["p"][:len(scores)]):
                    raise ValueError("Historical peer probabilities differ for member "+str(k))
        total+=scores
    return total/members,control,trained,majority


def verified_rows(market,symbols,day,values,control,baseline):
    if (len(values)!=len(day.indices) or values.shape!=control.shape
            or not np.isfinite(values).all() or np.any((values<0)|(values>1))
            or not np.isfinite(control).all()):
        raise ValueError("Invalid close probabilities")
    prices={r["symbol"]:r["price"] for r in market["stocks"] if verified_close(r,market)}
    rows=[];matched=[]
    for i,idx in enumerate(day.indices):
        s=symbols[idx]
        if s not in prices or abs(prices[s]-day.closes[i])>.005:
            continue
        rows.append(dict(symbol=s,close=prices[s],direction=1 if values[i]>=.5 else -1))
        matched.append((s,prices[s],1 if control[i]>=.5 else -1))
    if not rows or matched!=[(r["symbol"],r["close"],r["direction"]) for r in baseline["predictions"]]:
        raise ValueError("Forward observations or control calls differ from the sealed reference")
    return rows


def run(version):
    data=active_site()/"data";status=read(data/"status.json")
    today=status["dataThrough"];calendar=read(data/"calendar.json")["sessions"]
    path=FOLDER/f"forward-{version}-{today}.json"
    if path.exists() or not seal_window(calendar,today,datetime.now(CHINA)):
        return "already sealed or outside forecast window"
    proof=proof_path(version)
    if not proof.is_file() or read(proof).get("implementation")!=certificate(version):
        return "awaiting verified stock-level research replay"
    control_path=FOLDER/f"forward-{CONTROL[version]}-{today}.json"
    if not control_path.exists():
        raise ValueError("The matched control has not been sealed")
    base=read(control_path)
    if base["origin"]!=today or base["marketGeneratedAt"]!=status["generatedAt"]:
        raise ValueError("The control has a different market release")
    market,symbols,sessions,history=load_panel(data,status,calendar)
    day=history[-1];cutoff=prospective_cutoff(calendar,today)
    values,control,trained,benchmark=estimate(version,history,sessions,symbols,today,day,cutoff)
    if trained>=cutoff or benchmark!=base["benchmark"]:
        raise ValueError("Training window or benchmark mismatch")
    rows=verified_rows(market,symbols,day,values,control,base)
    now=datetime.now(CHINA)
    if data.resolve()!=(active_site()/"data").resolve() or status!=read(data/"status.json") or not seal_window(calendar,today,now):
        return "release superseded or sealing window closed"
    report=dict(version=version,created=now.isoformat(),origin=today,batch=status["generatedAt"],
                fitThrough=trained,benchmark=benchmark,predictions=rows)
    freeze_direction(report,status,calendar,datetime.now(CHINA))
    return len(read(path)["predictions"])


def replay(version):
    _,symbols,data,market,sessions,_=baseline_data()
    history=broad_panel(symbols,data,market,sessions)
    design=read(FOLDER/NEURAL/"design.json")
    origin=design["refits"][-1]["start"]
    day=next(d for d in history if d.origin==origin)
    p,c,trained,_=estimate(version,history,sessions,symbols,market["dataThrough"],day,origin,check_members=True)
    if version==NEURAL:
        stored=read(FOLDER/NEURAL/(origin+".json"))
        row=stored["calls"][0]
        through=stored["trainThrough"]
    elif version==STABLE:
        stored=read(FOLDER/STABLE/(origin+".json"))
        row=stored["days"][0];through=stored["trained"]
    else:
        status=read(FOLDER/PEER/"results.json")
        rows=read(FOLDER/PEER/("ensemble-%03d.calls.json"%status["completePasses"]))["days"]
        row=next(r for r in rows if r["origin"]==origin)
        through=next(f["through"] for f in read(FOLDER/PEER/"design.json")["folds"] if f["start"]==origin)
    valid=nonflat(day);idx=day.indices[valid]
    if row["origin"]!=origin or trained!=through or trained>=origin or pack_mask(len(symbols),idx)!=row["eligible"]:
        raise ValueError("Historical training cutoff or evaluation population changed")
    for name,values in (("rank_control",c),("ensemble",p)):
        if pack_mask(len(symbols),idx[values[valid]>=.5])!=row["upCalls"][name]:
            raise ValueError("Historical stock-level direction mismatches: "+name)
    result=dict(implementation=certificate(version),origin=origin,eligible=len(idx),trained=trained)
    file=proof_path(version)
    create_once(file,result)
    if read(file)!=result:
        raise ValueError("Previously verified implementation or replay differs")
    return result


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("model",choices=SHADOW_STUDIES)
    cli.add_argument("--replay",action="store_true")
    args=cli.parse_args()
    print((replay if args.replay else run)(args.model),flush=True)
