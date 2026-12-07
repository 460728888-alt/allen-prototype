"""Paired uncertainty across completed candidates, with common moving-block draws for all models."""
from collections import defaultdict
from pathlib import Path

import numpy as np

from workstation_calendar_challenge import checked_write
from workstation_early_history import sha
from workstation_forward import FOLDER,read
from workstation_peer_challenge import DESIGN as PEER_DESIGN,WORK as PEER
from workstation_signal_calibration import bits


WORK=FOLDER/"joint-model-validation"
NAMES=("rank","calendar","peer","neural","analog","calibration")
PROTOCOL=dict(block=10,draws=4000,seed=281197,confidence=.95,methods=NAMES,
              scope="Five completed candidates on exactly the same 18 historical windows. The family was specified after seeing these runs. This does not cover unlisted historical trials.",
              estimand="Stock-origin-weighted direction accuracy and its paired difference from rank. Resample whole dates in contiguous blocks within windows.")


def collect():
    design=read(PEER_DESIGN)
    peerfile=PEER/"ensemble-024.calls.json"
    calibrationfile=FOLDER/"matured-signal-calibration-v1"/"calls.json"
    p={r["origin"]:r for r in read(peerfile)["days"]}
    c={r["origin"]:r for r in read(calibrationfile)["days"]}
    windows=defaultdict(list);sources={"peer":sha(peerfile),"calibration":sha(calibrationfile)}
    seen=set();observed=np.zeros((len(NAMES),2),dtype=np.int64)
    for fold in design["folds"]:
        if fold["group"]!="common":
            continue
        s=fold["start"]
        neural_file=FOLDER/"neural-breadth-shrink-v1"/(s+".json")
        analog_file=FOLDER/"market-analog-pressure-v1"/("common-"+s+".json")
        sources["neural-"+s]=sha(neural_file);sources["analog-"+s]=sha(analog_file)
        neural=read(neural_file)["calls"];analog=read(analog_file)["days"]
        for origin,n,a in zip(fold["origins"],neural,analog,strict=True):
            pr=p[origin];ca=c[origin]
            if origin in seen or any(r[k]!=pr[k] for r in (n,a,ca) for k in ("origin","due","actualUp","eligible")):
                raise ValueError("Unmatched forecast dates or future outcomes")
            if any(r["upCalls"]["rank_control"]!=pr["upCalls"]["rank_control"] for r in (a,ca)):
                raise ValueError("Calendar control changed")
            seen.add(origin)
            eligible=bits(pr["eligible"]);up=bits(pr["actualUp"])
            if up&~eligible:
                raise ValueError("Observed up label lies outside the matched denominator")
            calls=[n["upCalls"]["rank_control"],pr["upCalls"]["rank_control"],pr["upCalls"]["ensemble"],
                   n["upCalls"]["ensemble"],a["upCalls"]["ensemble"],ca["upCalls"]["ensemble"]]
            masks=list(map(bits,calls))
            if any(m&~eligible for m in masks):
                raise ValueError("Call outside the matched observations")
            hits=[(eligible&~(m^up)).bit_count() for m in masks]
            observed+=np.array([[m.bit_count(),(m&up).bit_count()] for m in masks])
            windows[fold["period"]].append([eligible.bit_count(),up.bit_count(),*hits])
    return windows,observed,sources


def run():
    WORK.mkdir(exist_ok=True)
    windows,votes,sources=collect()
    design=WORK/"design.json"
    # lists make the serialized, immutable representation identical on reruns.
    checked_write(design,dict(protocol={**PROTOCOL,"methods":list(NAMES)},sources=sources,evaluator=sha(Path(__file__))))
    rng=np.random.default_rng(PROTOCOL["seed"])
    draws=np.zeros((PROTOCOL["draws"],2+len(NAMES)),dtype=np.int64)
    actual=np.zeros(draws.shape[1],dtype=np.int64);dates=0
    for rows in windows.values():
        values=np.asarray(rows);n=len(values);length=min(PROTOCOL["block"],n)
        # Every challenger uses precisely the same resampled origins and denominator.
        starts=rng.integers(n,size=(len(draws),(n+length-1)//length))
        index=((starts[:,:,None]+np.arange(length))%n).reshape(len(draws),-1)[:,:n]
        draws+=values[index].sum(axis=1);actual+=values.sum(axis=0);dates+=n
    delta=(actual[3:]-actual[2])/actual[0]
    resampled=(draws[:,3:]-draws[:,2,None])/draws[:,0,None]
    se=np.std(resampled,axis=0,ddof=1)
    if np.any(se<=0):
        raise ValueError("A constant comparison requires its own uncertainty treatment")
    critical=float(np.quantile(np.max(np.abs((resampled-delta)/se),axis=1),PROTOCOL["confidence"]))
    models={}
    for i,name in enumerate(NAMES):
        models[name]=dict(hits=int(actual[2+i]),upCalls=int(votes[i,0]),upHits=int(votes[i,1]),
                          rate=float(actual[2+i]/actual[0]))
        if i:
            j=i-1
            models[name].update(netHits=int(actual[2+i]-actual[2]),delta=float(delta[j]),
                                simultaneousDelta=[float(delta[j]-critical*se[j]),float(delta[j]+critical*se[j])])
    report=dict(design=sha(design),windows=len(windows),origins=dates,rows=int(actual[0]),actualUp=int(actual[1]),
                models=models,criticalValue=critical)
    checked_write(WORK/"results.json",report)
    return report


if __name__=="__main__":
    print(run())
