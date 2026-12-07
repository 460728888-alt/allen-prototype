"""Prequential calibration of three independently generated stock-level directions."""
import base64
from collections import deque
from datetime import date
from pathlib import Path

import numpy as np

from workstation_calendar_challenge import checked_write
from workstation_crossmarket_study import historical_precision
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION,direction_path
from workstation_forward import FOLDER,read
from workstation_neural_challenge import replay_bytes
from workstation_peer_challenge import DESIGN as PEER_DESIGN,REPORT as PEER_REPORT,WORK as PEER


VERSION="matured-signal-calibration-v1"
WORK=FOLDER/VERSION
DESIGN=WORK/"design.json"
RULE=dict(votes=["rank","calendar","peer"],priors=[.43,.47,.53,.57],priorOrigins=32,
          threshold=.5,halfLifeCalendarDays=365,minMatureOrigins=80,bucketReliabilityPriorStocks=50,
          fallback="Current calendar sign until 80 preceding, strictly matured origins have accumulated",
          evidence="Each forecast depends on its own three calls and already mature labels. Cross-sectional inclusion is never an input.")


def bits(s):
    return int.from_bytes(base64.b64decode(s,validate=True),"little")


def packed(x,size):
    return base64.b64encode(x.to_bytes((size+7)//8,"little")).decode()


def masks(eligible,signals):
    buckets=[eligible]
    for call in reversed(signals):
        buckets=[part for group in buckets for part in (group&~call,group&call)]
    return buckets


class Calibration:
    def __init__(self):
        self.success=np.zeros(8)
        self.weight=np.zeros(8)
        self.last=None
        self.seen=0
        self.prior=np.array([RULE["priors"][p.bit_count()] for p in range(8)])

    def advance(self,s):
        t=date.fromisoformat(s)
        if self.last is not None:
            n=(t-self.last).days
            if n<0:
                raise ValueError("A calibration state cannot move backwards")
            decay=2**(-n/RULE["halfLifeCalendarDays"])
            self.success*=decay;self.weight*=decay
        self.last=t

    def observe(self,totals,ups):
        weights=totals/(totals+RULE["bucketReliabilityPriorStocks"])
        shares=np.divide(ups,totals,out=np.zeros(8),where=totals>0)
        self.success+=weights*shares;self.weight+=weights;self.seen+=1

    def probabilities(self,origin):
        # Decay to the forecast date without advancing the last-known settlement date.
        t=date.fromisoformat(origin)
        decay=1. if self.last is None else 2**(-(t-self.last).days/RULE["halfLifeCalendarDays"])
        return (self.success*decay+RULE["priorOrigins"]*self.prior)/(self.weight*decay+RULE["priorOrigins"])


def references():
    p=read(PEER_DESIGN);res=read(PEER_REPORT)
    peer=PEER/("ensemble-%03d.calls.json"%res["completePasses"])
    if res["design"]!=sha(PEER_DESIGN) or res["calls"]!=sha(peer):
        raise ValueError("Original direction tape failed receipt")
    recent=direction_path(p["batch"],CALENDAR_VERSION).with_suffix(".calls.json")
    observed={r["origin"]:r for r in read(recent)["days"]}
    ref={r["origin"]:r for r in read(peer)["days"]}
    frame={}
    sources={"peer":sha(peer),"recent":sha(recent),"membership":sha(PEER_DESIGN)}
    for f in p["folds"]:
        if f["group"]=="recent":
            ranks=observed
        else:
            path=FOLDER/"neural-breadth-shrink-v1"/(f["start"]+".json")
            source=read(path);sources[f["start"]]=sha(path)
            if source["trainThrough"]>=f["start"]:
                raise ValueError("Unsettled rank reference")
            ranks={r["origin"]:r for r in source["calls"]}
        for s in f["origins"]:
            row=ref[s];rank=ranks[s]
            if (s in frame or any(row[k]!=rank[k] for k in ("origin","due","eligible","actualUp"))
                    or row["origin"]>=row["due"]):
                raise ValueError("Original stock-level inputs or maturities differ")
            frame[s]=(f,row,rank["upCalls"]["rank_control"])
    return frame,sources,len(p["symbols"])


def run():
    WORK.mkdir(exist_ok=True);frame,sources,size=references()
    checked_write(DESIGN,dict(version=VERSION,protocol=RULE,sources=sources,code=sha(Path(__file__)),
                              windows=["common","recent"],origins=sorted(frame)))
    cal=Calibration();pending=deque();periods={};allcalls=[]
    calibration={g:np.zeros((6,3)) for g in ("recent","common")}
    probability_losses={g:np.zeros(3) for g in ("recent","common")}
    last_due=None
    for s,(fold,ref,rank) in sorted(frame.items()):
        while pending and pending[0][0]<s:
            due,counts,hits=pending.popleft()
            cal.advance(due);cal.observe(counts,hits);last_due=due
        # The state decays up to this origin without observing any same-day outcome.
        # Due dates equal to a previous prediction date can be consumed on a later date.
        p=cal.probabilities(s)
        eligible=bits(ref["eligible"]);yes=bits(ref["actualUp"])
        control=bits(ref["upCalls"]["rank_control"])
        signature=masks(eligible,[bits(rank),control,bits(ref["upCalls"]["ensemble"])])
        if sum(b.bit_count() for b in signature)!=eligible.bit_count():
            raise ValueError("Signatures failed to partition the eligible stocks")
        totals=np.array([b.bit_count() for b in signature]);ups=np.array([(b&yes).bit_count() for b in signature])
        trained=cal.seen>=RULE["minMatureOrigins"]
        call=sum(b for i,b in enumerate(signature) if p[i]>=.5) if trained else control
        group=fold["group"]
        if trained:
            for j,(n,y) in enumerate(zip(totals,ups,strict=True)):
                ix=np.searchsorted([.40,.45,.50,.55,.60],p[j],side="right")
                calibration[group][ix]+=[n,y,n*p[j]]
                probability_losses[group]+=[n,y*(1-p[j])**2+(n-y)*p[j]**2,-y*np.log(p[j])-(n-y)*np.log1p(-p[j])]
        evidence=dict(origin=s,due=ref["due"],eligible=ref["eligible"],actualUp=ref["actualUp"],
                      upCalls=dict(rank_control=ref["upCalls"]["rank_control"],ensemble=packed(call,size)),
                      trainedThrough=last_due,matureOrigins=cal.seen,probabilities=p.tolist())
        scores=replay_bytes(evidence,size)
        period=periods.setdefault((group,fold["period"]),dict(control=[],new=[]))
        period["new"].append(dict(origin=s,**scores["ensemble"]))
        period["control"].append(dict(origin=s,**scores["rank_control"]))
        if pending and pending[-1][0]>=ref["due"]:
            raise ValueError("Duplicated or non-monotone settlement dates")
        pending.append((ref["due"],totals,ups));allcalls.append(evidence)
    tape=WORK/"calls.json";checked_write(tape,dict(design=sha(DESIGN),days=allcalls))
    output={}
    for g in calibration:
        periods_g=[v for (kind,_),v in periods.items() if kind==g]
        def series(k):
            return dict(holdouts=[dict(start=e[k][0]["origin"],end=e[k][-1]["origin"],days=e[k]) for e in periods_g])
        n,brier,logloss=probability_losses[g]
        output[g]=dict(precision=historical_precision(series("new"),series("control")),
                       calibrationRows=int(n),brier=brier/n if n else None,logLoss=logloss/n if n else None,
                       reliability=calibration[g].tolist())
    checked_write(WORK/"results.json",dict(tape=sha(tape),groups=output))
    return output


if __name__=="__main__":
    print(run())
