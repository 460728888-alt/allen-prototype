"""Learn market exposure from matured, out-of-sample direction calls of fixed experts."""
from dataclasses import dataclass

import numpy as np

from workstation_direction_study import nonflat
from workstation_forecasts import VOTE_METHODS
from workstation_relative_rank import RelativeRankStudy


PROTOCOL = dict(primary="regime_vote", control="rank_control", refitOrigins=35,
                shadowRefit=35, shadowMinDates=370, history=750, halfLife=126,
                regimeBounds=[.4,.6], priorDays=60, lossTemperature=25, parentWeight=.25,
                threshold=.5, freshOrigins=["2006-03-01","2007-09-28"],
                experts=["unchanged","neutral","contrarian","up","down","momentum","reversal"])


def experts(control, breadth):
    market = control.mean()
    tilt = .08*np.clip((breadth-.5)*3,-1,1)
    anchors = [market,.5,1-market,.56,.44,.5+tilt,.5-tilt]
    return np.clip(control[:,None]+(np.asarray(anchors)-market),.005,.995)


def vote_weights(utility, recency):
    # Utility is the change in the fraction correct on each date against the parent.
    score = (recency@utility)/(recency.sum()+PROTOCOL["priorDays"])
    logits = score*PROTOCOL["lossTemperature"]
    weight = np.exp(logits-logits.max())
    weight *= (1-PROTOCOL["parentWeight"])/weight.sum()
    weight[0] += PROTOCOL["parentWeight"]
    return weight


@dataclass
class Shadow:
    origin: str
    due: str
    fit_through: str
    regime: int
    delta: np.ndarray


@dataclass
class Fit:
    parent: object
    global_weights: np.ndarray
    conditional: list


class MarketVoteStudy(RelativeRankStudy):
    names = VOTE_METHODS

    def __init__(self, days, sessions, size):
        super().__init__(days,sessions,size)
        self.shadow = []
        mature = [d for d in days if d.due and nonflat(d).sum()>=20]
        if len(mature)<=PROTOCOL["shadowMinDates"]:
            return
        first_due = mature[PROTOCOL["shadowMinDates"]-1].due
        # Origins, including test origins, are never selected using their future coverage.
        replay = [d for d in days if d.origin>first_due]
        for i in range(0,len(replay),PROTOCOL["shadowRefit"]):
            batch = replay[i:i+PROTOCOL["shadowRefit"]]
            fit,_,_,through,_ = super().fit_outer(days,batch[0].origin,None)
            for d in batch:
                if not d.due:
                    continue
                forecasts = super().components(fit,d)[:,-1]
                ok = nonflat(d)
                if ok.sum()<20:
                    continue
                breadth = d.market[5]
                values = experts(forecasts,breadth)
                hit = ((values[ok]>=.5)==(d.outcome[ok]>0)[:,None]).mean(axis=0)
                regime = int(np.digitize(breadth,PROTOCOL["regimeBounds"]))
                self.shadow.append(Shadow(d.origin,d.due,through,regime,hit-hit[0]))

    def fit_outer(self, days, cutoff, combine):
        parent,_,_,boundary,majority = super().fit_outer(days,cutoff,combine)
        ledger = [r for r in self.shadow if r.due<cutoff][-PROTOCOL["history"]:]
        if any(r.fit_through>=r.origin or r.origin>=r.due for r in ledger):
            raise ValueError("Shadow forecast was not out of sample")
        w = np.exp2((np.arange(len(ledger))+1-len(ledger))/PROTOCOL["halfLife"])
        gains = np.asarray([r.delta for r in ledger]).reshape(-1,len(PROTOCOL["experts"]))
        states = np.array([r.regime for r in ledger])
        global_weights = vote_weights(gains,w)
        if ledger:
            conditional = [.5*global_weights+.5*vote_weights(gains,w*(states==s)) for s in range(3)]
        else:
            global_weights = np.eye(1,len(PROTOCOL["experts"]))[0]
            conditional = [global_weights]*3
        audit = dict(shadowDates=len(ledger), shadowThrough=ledger[-1].due if ledger else None,
                     globalWeights=global_weights.tolist(), regimeWeights=[v.tolist() for v in conditional])
        return Fit(parent,global_weights,conditional),np.array([0.,0.,1.]),[audit],boundary,majority

    def components(self, fit, d):
        control = super().components(fit.parent,d)[:,-1]
        breadth = d.market[5]
        values = experts(control,breadth)
        regime = np.digitize(breadth,PROTOCOL["regimeBounds"])
        return np.column_stack((control,values@fit.global_weights,values@fit.conditional[regime]))
