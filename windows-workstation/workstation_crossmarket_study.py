"""Purged nested validation of five full-coverage A-share direction models."""
import argparse
import base64
import hashlib
from bisect import bisect_left, bisect_right
import json
import warnings
from dataclasses import dataclass
from datetime import datetime
from functools import partial

import lightgbm as lgb
import numpy as np
from scipy.optimize import minimize
from scipy.special import expit,logit

from workstation_data import PRIVATE, active_site
from workstation_direction_history import CACHE, LONG_CACHE, LONG_PERIOD, archive, ensure_history
from workstation_direction_study import archived_bars, check_matched_rows, local_bars, nonflat, panel
from workstation_forecasts import ADAPTIVE_VERSION, CROSS_VERSION, FLOW_VERSION, MARGIN_VERSION, ONLINE_VERSION, PEER_VERSION, SEQUENCE_METHODS, SEQUENCE_VERSION, STOCK_MARGIN_VERSION, direction_path
from workstation_peer_features import prepare_peers
from workstation_session_factors import add_session_factors
import workstation_online_direction as online
from workstation_forward import CHINA, FOLDER, create_once, read, verified_close
from workstation_market_factors import FACTORDIR, FACTORS, FUND_FACTORS, MACRO_FACTORS, MAINLAND, known_moves, observed_sessions, snapshot
from workstation_forecasts import REGIME_VERSION, DISTRIBUTION_VERSION, FUND_VERSION, HIT_VERSION, EXPOSURE_VERSION
from workstation_macro_direction import MacroStudy, METHODS as BASE_MACRO_METHODS
from workstation_forecasts import FILING_VERSION, FILING_METHODS
from workstation_filing_history import groups as filing_groups, snapshot as filing_snapshot
from workstation_disclosure_study import DisclosureStudy, REFIT
from workstation_forecasts import TRANSITION_VERSION, TRANSITION_METHODS, PATH_VERSION, PATH_METHODS, FUTURES_VERSION
from workstation_transition_study import TransitionStudy, PROTOCOL
from workstation_forecasts import RANK_VERSION,RANK_METHODS,doubled_ranks,ranking_auc
from workstation_relative_rank import RelativeRankStudy,PROTOCOL as RANK_PROTOCOL
from workstation_market_vote import MarketVoteStudy, PROTOCOL as VOTE_PROTOCOL
from workstation_forecasts import VOTE_VERSION,VOTE_METHODS,CALENDAR_VERSION,CALENDAR_METHODS
from workstation_calendar_breadth import CalendarBreadthStudy, PROTOCOL as CALENDAR_PROTOCOL
from workstation_boost_rank import BoostRankStudy,PROTOCOL as BOOST_PROTOCOL
from workstation_forecasts import BOOST_VERSION,BOOST_METHODS,TREND_VERSION,TREND_METHODS
from workstation_index_trend import IndexTrendStudy,PROTOCOL as TREND_PROTOCOL
from workstation_breadth_path import BreadthPathStudy, PROTOCOL as PATH_PROTOCOL
from workstation_futures_curve import FuturesCurveStudy, PARAMETERS as CURVE_PARAMETERS, ROOT as CURVE_ROOT, load_curve
CURVE_PROTOCOL=dict(breadth=PATH_PROTOCOL,futures=CURVE_PARAMETERS)
STATE_METHODS={TRANSITION_VERSION:TRANSITION_METHODS,PATH_VERSION:PATH_METHODS,FUTURES_VERSION:PATH_METHODS,RANK_VERSION:RANK_METHODS,TREND_VERSION:TREND_METHODS,BOOST_VERSION:BOOST_METHODS,VOTE_VERSION:VOTE_METHODS,CALENDAR_VERSION:CALENDAR_METHODS}
MACRO_METHODS={**BASE_MACRO_METHODS,FILING_VERSION:FILING_METHODS}
from workstation_margin_factors import DIRECTORY as MARGIN_DIR, known_margin, snapshot as margin_snapshot
from workstation_stock_margin import BASE_END, ROOT as STOCK_MARGIN_DIR, load_panel as stock_margin_panel, stock_features

METHODS = ("domestic_ridge","cross_ridge","market_tree","analogue","stock_tree","ensemble")
PEER_METHODS = (*METHODS[:-1],"stock_prior","market_prior","ensemble")
PARAMS = dict(learning_rate=.035,verbosity=-1,num_threads=4,seed=71,
              deterministic=True,force_col_wise=True)
FIELDS = ("rows","hits","up","upCalls","upHits","majorityHits","brierSum")


def finite_median(values,axis=0):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore",RuntimeWarning)
        return np.nan_to_num(np.nanmedian(values,axis=axis))


def context(days, factors):
    # All rolling inputs below end at the origin. They never use a future outcome.
    history=np.stack([d.market for d in days])
    result={}
    for i,d in enumerate(days):
        local=[*d.market]
        for n in (5,20,60):
            window=history[max(0,i+1-n):i+1]
            local.extend(finite_median(window[:,[0,3,4,5,7,9]]))
        foreign=[]
        for name,series in factors.items():
            moves=known_moves(series,d.origin,name in MAINLAND)
            if name in MAINLAND:
                local.extend(moves)
            else:
                foreign.extend(moves)
        result[d.origin]=np.array(local+foreign)
    return result,len(local)


@dataclass
class Training:
    features: dict
    n_local: int
    median: np.ndarray
    scale: np.ndarray
    previous: np.ndarray
    shares: np.ndarray
    ridges: tuple
    market_tree: object
    residual_tree: object
    stock_tree: object
    majority: int
    latest: str


def ridge_fit(x,y):
    center=x.mean(axis=0)
    z=x-center
    beta=np.linalg.solve(z.T@z+len(y)*.15*np.eye(x.shape[1]),z.T@(y-y.mean()))
    return center,beta


def standardized(x,median,scale):
    return np.clip((np.where(np.isfinite(x),x,median)-median)/scale,-5,5)


def with_context(equity,ctx):
    return np.column_stack((equity,np.broadcast_to(ctx,(len(equity),len(ctx))))).astype("float32")


def train(days,features,n_local,peer=False):
    if peer:
        days=days[-1000:]
    labels=[d.outcome[nonflat(d)]>0 for d in days]
    shares=np.array([y.mean() for y in labels])
    raw=np.stack([features[d.origin] for d in days])
    median=finite_median(raw)
    scale=np.maximum(np.std(np.where(np.isfinite(raw),raw,median),axis=0),1e-6)
    z=standardized(raw,median,scale)
    ridge_models=(ridge_fit(z[:,:n_local],shares),ridge_fit(z,shares))
    broad=lgb.train({**PARAMS,"objective":"regression","num_leaves":7,"min_data_in_leaf":65},
                    lgb.Dataset(z,label=shares),num_boost_round=110)
    equity,combined,residual,target,weights=[],[],[],[],[]
    for j,(d,y) in enumerate(zip(days,labels,strict=True)):
        valid=np.flatnonzero(nonflat(d))
        # Deterministic sampling limits the training cost. Test and live coverage are exhaustive.
        rng=np.random.default_rng(int(d.origin.replace("-","")))
        sample=np.sort(rng.choice(len(valid),min(len(valid),128),replace=False))
        x=d.equity[valid[sample]]
        equity.append(x)
        combined.append(with_context(x,z[j]))
        residual.append(y[sample]-shares[j])
        target.append(y[sample])
        if peer:
            weights.extend([2**((j+1-len(days))/252)]*len(sample))
    params={**PARAMS,"num_leaves":15,"min_data_in_leaf":500}
    relative=lgb.train({**params,"objective":"regression"},
                       lgb.Dataset(np.concatenate(equity),label=np.concatenate(residual),weight=weights or None),num_boost_round=120)
    direct=lgb.train({**params,"objective":"binary"},
                     lgb.Dataset(np.concatenate(combined),label=np.concatenate(target),weight=weights or None),num_boost_round=140)
    majority=1 if sum(int(y.sum()) for y in labels)*2>=sum(map(len,labels)) else -1
    return Training(features,n_local,median,scale,z,shares,ridge_models,broad,relative,direct,majority,days[-1].due)


def components(model,day,peer=False):
    z=standardized(model.features[day.origin],model.median,model.scale)
    broad=[model.shares.mean()+(v-center)@coef for v,(center,coef) in
           zip((z[:model.n_local],z),model.ridges,strict=True)]
    broad.append(model.market_tree.predict(z.reshape(1,-1),num_threads=1)[0])
    distance=np.mean((model.previous-z)**2,axis=1)
    k=min(80,len(distance))
    near=np.argpartition(distance,k-1)[:k]
    broad.append(np.average(model.shares[near],weights=1/(.25+distance[near])))
    relative=model.residual_tree.predict(day.equity,num_threads=2)
    relative-=relative.mean()
    direct=model.stock_tree.predict(with_context(day.equity,z),num_threads=2)
    scores=[relative+p for p in broad]+[direct]
    if peer:
        scores.extend([day.equity[:,-2],day.equity[:,-1]+relative])
    return np.clip(np.column_stack(scores),.01,.99)


def inner_weights(gram,cross):
    n=len(cross)
    prior=np.full(n,1/n)
    def loss(w):
        return w@gram@w-2*w@cross+.002*np.sum((w-prior)**2)
    fit=minimize(loss,prior,method="SLSQP",bounds=[(0,1)]*n,
                 constraints=[{"type":"eq","fun":lambda w:w.sum()-1}],options={"ftol":1e-12})
    if not fit.success or not np.isfinite(fit.x).all():
        raise ValueError("Failed to estimate ensemble weights")
    return fit.x/fit.x.sum()


def fit_outer(history, x, n_local, cutoff, seed=None,peer=False):
    available=[d for d in history if d.due and d.due<cutoff and nonflat(d).sum()>=20]
    if len(available)<370:
        raise ValueError("Insufficient matured history for nested validation")
    count=len(PEER_METHODS if peer else METHODS)-1
    gram=np.zeros((count,count)); cross=np.zeros(count)
    inner=[]
    pilot=[]
    for block in (available[-120:-60],available[-60:]):
        past=[d for d in available if d.due<block[0].origin]
        model=train(past,x,n_local,peer)
        inner.append(dict(trainThrough=model.latest,start=block[0].origin,end=block[-1].origin,
                          lastOutcome=block[-1].due))
        for d in block:
            v=nonflat(d)
            p=components(model,d,peer)[v]
            y=(d.outcome[v]>0).astype(float)
            gram+=p.T@p/len(y)
            cross+=p.T@y/len(y)
            if seed is not None:
                pilot.append((d.due,p,y))
    weights=inner_weights(gram/120,cross/120)
    if seed is not None:
        seed.extend(calibration_day(due,p@weights,y) for due,p,y in pilot)
    return train(available,x,n_local,peer),weights,inner


def calibration_day(due,p,y):
    bins=np.minimum((p*10).astype(int),9)
    count=np.bincount(bins,minlength=10)
    positives=np.bincount(bins,weights=y,minlength=10)
    logits=np.bincount(bins,weights=logit(np.clip(p,.01,.99)),minlength=10)
    return due,np.stack((count,positives,logits))/len(y)


def calibrated(p,history,origin):
    past=[block for due,block in history if due<origin][-60:]
    if len(past)<20:
        return p
    age=np.exp2((np.arange(len(past))-len(past)+1)/20.)
    count,pos,log_sum=np.average(past,axis=0,weights=age)
    z=np.divide(log_sum,count,out=np.zeros(10),where=count>0)
    def loss(params):
        intercept,slope=params
        logits=intercept+slope*z
        return (np.sum(count*np.logaddexp(0,logits)-pos*logits)
                +.02*intercept**2+.05*(slope-1)**2)
    fit=minimize(loss,[0.,1.],method="L-BFGS-B",bounds=[(-3.,3.),(0.,3.)])
    if not fit.success:
        raise ValueError("Failed to fit lagged probability calibration")
    return expit(fit.x[0]+fit.x[1]*logit(np.clip(p,.01,.99)))


def metric(p,y,majority):
    calls=p>=.5
    return dict(rows=len(p),hits=int(np.sum(calls==y)),up=int(y.sum()),upCalls=int(calls.sum()),
                upHits=int((calls&y).sum()),majorityHits=int(np.sum(y==(majority==1))),
                brierSum=float(np.square(p-y).sum()))


def total(rows):
    return {k:sum(r[k] for r in rows) for k in FIELDS}


def pack_mask(size,indices):
    bits=np.zeros(size,dtype=np.uint8)
    bits[indices]=1
    return base64.b64encode(np.packbits(bits,bitorder="little").tobytes()).decode("ascii")


def evaluate(history,features,n_local,test,evidence=None,universe_size=0,adaptive=False,peer=False,online_predictions=None,specialist=None):
    start=test[0].origin
    seed=[] if adaptive else None
    if specialist is not None:
        model,weights,inner,train_through,majority=specialist.fit_outer(history,start,inner_weights)
        methods=specialist.names
        predict=partial(specialist.components,model)
    elif online_predictions is None:
        model,weights,inner=fit_outer(history,features,n_local,start,seed,peer)
        methods=PEER_METHODS if peer else METHODS
        train_through,majority=model.latest,model.majority
        predict=partial(components,model,peer=peer)
    else:
        weights,inner,train_through,majority=online.outer_weights(history,online_predictions,start,inner_weights)
        methods=online.NAMES
        predict=lambda day: online_predictions[day.origin]
    daily={name:[] for name in methods}
    for d in test:
        valid=nonflat(d)
        y=d.outcome[valid]>0
        p=predict(d)[valid]
        raw=p@weights
        combination=calibrated(raw,seed,d.origin) if adaptive else raw
        predictions=[*p.T,combination]
        if adaptive and len(y):
            seed.append(calibration_day(d.due,raw,y))
        if evidence is not None:
            indices=d.indices[valid]
            evidence.append(dict(origin=d.origin,due=d.due,eligible=pack_mask(universe_size,indices),
                                 actualUp=pack_mask(universe_size,indices[y]),upCalls={
                                     name:pack_mask(universe_size,indices[pred>=.5])
                                     for name,pred in zip(methods,predictions,strict=True)}))
        for name,pred in zip(methods,predictions,strict=True):
            daily[name].append(dict(origin=d.origin,**metric(pred,y,majority)))
        if methods in (RANK_METHODS,BOOST_METHODS):
            ranks={name:doubled_ranks(pred) for name,pred in (("control",p[:,0]),("primary",combination))}
            daily["ensemble"][-1]["ranking"]={k:ranking_auc(v,y) for k,v in ranks.items()}
            if evidence is not None:
                evidence[-1]["doubledRanks"]={k:base64.b64encode(v.tobytes()).decode("ascii") for k,v in ranks.items()}
    result=dict(start=start,end=test[-1].origin,trainThrough=train_through,inner=inner,
                weights=weights.tolist(),methods={k:total(v) for k,v in daily.items()},days=daily["ensemble"])
    print(start,result["end"],"complete",flush=True)
    return result


def block_interval(rows):
    # Resample whole consecutive origin dates to retain simultaneous stocks and overlapping outcomes.
    values=np.array([[r["hits"],r["rows"]] for r in rows])
    rng=np.random.default_rng(610)
    n=len(values); length=min(10,n)
    starts=rng.integers(0,n-length+1,size=(2000,(n+length-1)//length))
    paths=(starts[:,:,None]+np.arange(length)).reshape(len(starts),-1)[:,:n]
    sums=values[paths].sum(axis=1)
    return np.quantile(sums[:,0]/sums[:,1],[.025,.975]).tolist()


def rolling_period(evaluator,test,study):
    chunks=[evaluator(test=test[i:i+REFIT]) for i in range(0,len(test),REFIT)]
    days=[d for c in chunks for d in c["days"]]
    if [d["origin"] for d in days]!=[d.origin for d in test]:
        raise ValueError("Rolling refits changed the test dates")
    return dict(start=days[0]["origin"],end=days[-1]["origin"],days=days,
                trainThrough=chunks[0]["trainThrough"],refits=[{k:c[k] for k in ("start","end","trainThrough","inner")} for c in chunks],
                methods={name:total([c["methods"][name] for c in chunks]) for name in study.names},
                **({"filingSupport":sum(study.coverage[d.origin] for d in test),"forecastable":sum(len(d.indices) for d in test)}
                   if hasattr(study,"coverage") else {}))


def filing_comparison(report):
    old=read(direction_path(report["batch"],EXPOSURE_VERSION))
    def tape(r):
        return read(direction_path(r["batch"],r["version"]).with_suffix(".calls.json"))
    a,b=tape(old),tape(report)
    if a["symbols"]!=b["symbols"] or a["reference"]!=b["reference"]:
        raise ValueError("Exposure control universe changed")
    for x,y in zip(a["days"],b["days"],strict=True):
        if any(x[k]!=y[k] for k in ("origin","due","eligible","actualUp")) or x["upCalls"]["ensemble"]!=y["upCalls"]["exposure_control"]:
            raise ValueError("Exposure control replay differs")
    periods={(p["start"],p["end"]):p for p in report["holdouts"]}
    matched=[]
    for parent in old["holdouts"]:
        new=periods.pop((parent["start"],parent["end"]))
        if any(any(x[k]!=y[k] for k in ("origin","rows","up")) for x,y in zip(parent["days"],new["days"],strict=True)):
            raise ValueError("Different observations in rolling historical evaluation")
        matched.append(new)
    def aggregate(ps,name):
        return total([p["methods"][name] for p in ps])
    return dict(parent=EXPOSURE_VERSION,refitOrigins=REFIT,matchedPeriods=len(matched),
                matchedOrigins=sum(len(p["days"]) for p in matched),previous=aggregate(old["holdouts"],"ensemble"),
                matched={n:aggregate(matched,n) for n in FILING_METHODS},mainControlOrigins=len(a["days"]),
                extraPeriods=[dict(start=p["start"],end=p["end"],**p["methods"]["ensemble"]) for p in periods.values()],
                matchedFilingSupport=sum(p["filingSupport"] for p in matched),forecastable=sum(p["forecastable"] for p in matched))


def transition_comparison(report):
    reference=read(direction_path(report["batch"],FILING_VERSION))
    extras={p["start"] for p in reference["filingComparison"]["extraPeriods"]}
    matched=[]; extra=[]
    for a,b in zip(reference["holdouts"],report["holdouts"],strict=True):
        if any(a[k]!=b[k] for k in ("start","end")) or any(any(x[k]!=y[k] for k in ("origin","up","rows"))
                for x,y in zip(a["days"],b["days"],strict=True)):
            raise ValueError("Historical transition test cohort changed")
        if [(p["start"],p["end"],p["trainThrough"]) for p in a["refits"]]!=[(p["start"],p["end"],p["trainThrough"]) for p in b["refits"]]:
            raise ValueError("Historical transition training cutoffs changed")
        if b["start"] in extras:
            extra.append(dict(start=b["start"],end=b["end"],**b["methods"]["ensemble"]))
        else:
            matched.append(b)
    if report["version"] in (PATH_VERSION,FUTURES_VERSION,RANK_VERSION,TREND_VERSION,BOOST_VERSION,VOTE_VERSION,CALENDAR_VERSION):
        trend=report["version"] in (TREND_VERSION,BOOST_VERSION,VOTE_VERSION,CALENDAR_VERSION)
        control="rank_control" if trend else "transition_control"
        parent=read(direction_path(report["batch"],RANK_VERSION if trend else TRANSITION_VERSION))
        def tape(r):
            return read(direction_path(r["batch"],r["version"]).with_suffix(".calls.json"))
        old,new=tape(parent),tape(report)
        if old["symbols"]!=new["symbols"] or old["reference"]!=new["reference"]:
            raise ValueError("Breadth control universe changed")
        for x,y in zip(old["days"],new["days"],strict=True):
            if any(x[k]!=y[k] for k in ("origin","due","eligible","actualUp")) or x["upCalls"]["ensemble"]!=y["upCalls"][control]:
                raise ValueError("Previous model differs on original stock-level calls")
        for a,b in zip(parent["holdouts"],report["holdouts"],strict=True):
            if any(a["methods"]["ensemble"][k]!=b["methods"][control][k] for k in ("hits","rows","up","upCalls","upHits")):
                raise ValueError("Previous model differs on historical controls")
    return dict(protocol={PATH_VERSION:PATH_PROTOCOL,FUTURES_VERSION:CURVE_PROTOCOL,RANK_VERSION:RANK_PROTOCOL,TREND_VERSION:TREND_PROTOCOL,BOOST_VERSION:BOOST_PROTOCOL,VOTE_VERSION:VOTE_PROTOCOL,CALENDAR_VERSION:CALENDAR_PROTOCOL}.get(report["version"],PROTOCOL),
                **({"ranking":rank_summary(matched)} if report["version"] in (RANK_VERSION,BOOST_VERSION) else {}),
                matchedPeriods=len(matched),matchedOrigins=sum(len(p["days"]) for p in matched),
                matched={n:total([p["methods"][n] for p in matched]) for n in STATE_METHODS[report["version"]]},extraPeriods=extra)


def rank_summary(periods):
    rows=[d["ranking"] for p in periods for d in p["days"] if d["ranking"]["primary"] is not None]
    return dict(origins=len(rows),**{k:float(np.mean([r[k] for r in rows])) if rows else None for k in ("primary","control")})


def rank_difference_interval(periods):
    rng=np.random.default_rng(744)
    sums=np.zeros((2000,2))
    for p in periods:
        values=np.array([[d["ranking"]["primary"]-d["ranking"]["control"],1.]
                         if d["ranking"]["primary"] is not None else [0.,0.] for d in p["days"]])
        n=len(values); length=min(n,10)
        starts=rng.integers(n,size=(len(sums),(n+length-1)//length))
        indices=((starts[:,:,None]+np.arange(length))%n).reshape(len(sums),-1)[:,:n]
        sums+=values[indices].sum(axis=1)
    valid=sums[:,1]>0
    return np.quantile(sums[valid,0]/sums[valid,1],[.025,.975]).tolist() if valid.any() else None


def verify_ranking(day,eligible,up,expected,control="transition_control"):
    """Independently count strictly ordered and tied up/down pairs from the archived ranks."""
    labels=up[eligible]
    for name,column in (("primary","ensemble"),("control",control)):
        ranks=np.frombuffer(base64.b64decode(day["doubledRanks"][name],validate=True),dtype="<u2")
        if len(ranks)!=len(labels) or not np.array_equal(doubled_ranks(ranks),ranks):
            raise ValueError("Invalid cross-sectional rank tape")
        calls=np.unpackbits(np.frombuffer(base64.b64decode(day["upCalls"][column],validate=True),dtype=np.uint8),
                            bitorder="little")[:len(eligible)][eligible].astype(bool)
        if calls.any() and (~calls).any() and ranks[calls].min()<=ranks[~calls].max():
            raise ValueError("Archived ordering disagrees with binary forecasts")
        down=np.sort(ranks[~labels]); positive=ranks[labels]
        auc=None
        if len(down) and len(positive):
            wins=np.searchsorted(down,positive,"left")+np.searchsorted(down,positive,"right")
            auc=int(wins.sum())/(2*len(down)*len(positive))
        if auc!=expected[name]:
            raise ValueError("Paired-stock ranking score does not replay")


def prospective_cutoff(calendar,today):
    anchor="2026-12-04"
    if today<anchor:
        return today
    i=calendar.index(anchor)
    return calendar[i+(calendar.index(today)-i)//REFIT*REFIT]


def historical_precision(candidate,baseline):
    """Paired ten-origin circular block bootstrap, separately within each baseline window."""
    periods={(p["start"],p["end"]):p for p in candidate["holdouts"]}
    rng=np.random.default_rng(821)
    draws=np.zeros((2000,3),dtype=np.int64)
    observed=np.zeros(3,dtype=np.int64)
    better=at_target=0
    for control in baseline["holdouts"]:
        test=periods[control["start"],control["end"]]
        paired=[]
        for x,y in zip(test["days"],control["days"],strict=True):
            if any(x[k]!=y[k] for k in ("origin","rows","up")):
                raise ValueError("Historical labels differ in uncertainty calculation")
            paired.append([x["rows"],x["hits"],x["hits"]-y["hits"]])
        values=np.array(paired)
        n=len(values); length=min(10,n)
        starts=rng.integers(n,size=(len(draws),(n+length-1)//length))
        indices=((starts[:,:,None]+np.arange(length))%n).reshape(len(draws),-1)[:,:n]
        draws+=values[indices].sum(axis=1)
        sums=values.sum(axis=0)
        observed+=sums
        better+=int(sums[2]>0)
        at_target+=int(5*sums[1]>=3*sums[0])
    intervals=np.quantile(draws[:,1:]/draws[:,0,None],[.025,.975],axis=0)
    return dict(periods=len(baseline["holdouts"]),rows=int(observed[0]),hits=int(observed[1]),netHits=int(observed[2]),
                better=better,atTarget=at_target,rateInterval=intervals[:,0].tolist(),pairedDeltaInterval=intervals[:,1].tolist())


def generalization_receipt(report):
    if report["version"] not in (FILING_VERSION,*STATE_METHODS):
        return
    path=direction_path(report["batch"],report["version"])
    if report["version"] in (RANK_VERSION,BOOST_VERSION):
        ordering=path.with_suffix(".ordering.json")
        if not ordering.exists():
            excluded={p["start"] for p in report["transitionComparison"]["extraPeriods"]}
            matched=[p for p in report["holdouts"] if p["start"] not in excluded]
            summary=rank_summary(matched)
            if summary!=report["transitionComparison"]["ranking"]:
                raise ValueError("Historical ranking summary changed")
            create_once(ordering,dict(version=report["version"],batch=report["batch"],**summary,
                                      deltaInterval=rank_difference_interval(matched),reportSha256=hashlib.sha256(path.read_bytes()).hexdigest()))
    out=path.with_suffix(".generalization.json")
    if out.is_file():
        return
    baseline={PATH_VERSION:TRANSITION_VERSION,FUTURES_VERSION:PATH_VERSION,RANK_VERSION:TRANSITION_VERSION,TREND_VERSION:RANK_VERSION,BOOST_VERSION:RANK_VERSION,VOTE_VERSION:RANK_VERSION,CALENDAR_VERSION:RANK_VERSION}.get(report["version"],EXPOSURE_VERSION)
    base=direction_path(report["batch"],baseline)
    reference=read(base)
    if baseline in (TRANSITION_VERSION,PATH_VERSION,RANK_VERSION):
        extras={p["start"] for p in reference["transitionComparison"]["extraPeriods"]}
        reference["holdouts"]=[p for p in reference["holdouts"] if p["start"] not in extras]
    result=historical_precision(report,reference)
    create_once(out,dict(version=report["version"],batch=report["batch"],baseline=baseline,
                         reportSha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                         baselineSha256=hashlib.sha256(base.read_bytes()).hexdigest(),**result))


def source_receipt(report,data):
    output=direction_path(report["batch"],report["version"])
    receipt=output.with_suffix(".sources.json")
    if receipt.exists():
        return
    market=read(data/"market.json")
    if market["generatedAt"]!=report["batch"] or market["dataThrough"]!=report["origin"]:
        raise ValueError("Cannot bind sources from a different release")
    symbols=sorted({s["symbol"] for s in market["stocks"] if s["data"]["state"]=="ok"})
    through=report["origin"]
    long=[archive(s,LONG_CACHE) for s in symbols if archive(s,LONG_CACHE).is_file()]
    if len(long)!=report["archived"]:
        raise ValueError("Long-history archive membership changed before attestation")
    files=long+[archive(s,CACHE) for s in symbols if archive(s,CACHE).is_file()]
    if report["version"]==FILING_VERSION:
        files.extend(path for path,_ in filing_groups(symbols,through))
    if report["version"]==FUTURES_VERSION:
        files.extend(CURVE_ROOT/name for name in report["futuresData"]["rawFiles"])
    files.extend(FACTORDIR/(through+"-"+n+".json.gz") for n in FACTORS)
    if report["version"] in MACRO_METHODS:
        files.extend(FACTORDIR/(through+"-"+n+".json.gz") for n in (FUND_FACTORS if report["version"]==FUND_VERSION else MACRO_FACTORS))
    if report["version"] in (MARGIN_VERSION,STOCK_MARGIN_VERSION):
        files.append(MARGIN_DIR/(through+".json.gz"))
    if report["version"]==STOCK_MARGIN_VERSION:
        files.extend(STOCK_MARGIN_DIR/(s+".json.gz") for s in symbols)
        files.extend(STOCK_MARGIN_DIR/(d+".json.gz") for d in read(data/"calendar.json")["sessions"]
                     if BASE_END<d<=report["stockMarginCutoff"])
    def sha(path):
        with path.open("rb") as stream:
            return hashlib.file_digest(stream,"sha256").hexdigest()
    calls=output.with_suffix(".calls.json")
    details=({s:sha(data/"stocks"/(s+".json")) for s in symbols} if report["version"] in (FILING_VERSION,*STATE_METHODS) else {})
    create_once(receipt,dict(batch=report["batch"],version=report["version"],reportSha256=sha(output),
                             callsSha256=sha(calls) if calls.is_file() else None,
                             local={k:sha(data/(k+".json")) for k in ("market","calendar","status")},
                             archives={f.relative_to(PRIVATE).as_posix():sha(f) for f in files},
                             **({"stockDetails":details} if details else {})))


def verify_calls(report):
    file=direction_path(report["batch"],report["version"]).with_suffix(".calls.json")
    calls=read(file)
    if calls["batch"]!=report["batch"] or calls["version"]!=report["version"] or calls["bitOrder"]!="little":
        raise ValueError("Archived call identity differs")
    symbols=calls["symbols"]
    if symbols!=sorted(set(symbols)):
        raise ValueError("Invalid stock index")
    positions={s:i for i,s in enumerate(symbols)}
    gold=read(FOLDER/calls["reference"].replace(".summary.json",".json"))
    truth={}
    for p in gold["predictions"]:
        if not p["actual_return"]:
            continue
        indices=truth.setdefault((p["origin"],p["outcome"]),{})
        i=positions[p["symbol"]]
        if i in indices:
            raise ValueError("Duplicate stock in reference")
        indices[i]=p["actual_return"]>0
    keys=("rows","hits","up","upCalls","upHits")
    methods={ONLINE_VERSION:online.NAMES,PEER_VERSION:PEER_METHODS,SEQUENCE_VERSION:SEQUENCE_METHODS,**STATE_METHODS,**MACRO_METHODS}.get(report["version"],METHODS)
    counts={name:dict.fromkeys(keys,0) for name in methods}
    ranks_by_day={d["origin"]:d["ranking"] for p in report["folds"] for d in p["days"]} if report["version"] in (RANK_VERSION,BOOST_VERSION) else {}
    def bits(value):
        raw=np.frombuffer(base64.b64decode(value,validate=True),dtype=np.uint8)
        mask=np.unpackbits(raw,bitorder="little")
        if len(raw)!=(len(symbols)+7)//8 or mask[len(symbols):].any():
            raise ValueError("Invalid binary mask")
        return mask[:len(symbols)].astype(bool)
    for d in calls["days"]:
        eligible,up=bits(d["eligible"]),bits(d["actualUp"])
        reference=truth.pop((d["origin"],d["due"]))
        if {int(i):bool(up[i]) for i in np.flatnonzero(eligible)}!=reference or (up&~eligible).any():
            raise ValueError("Individual labels disagree with previous evaluation")
        if ranks_by_day:
            verify_ranking(d,eligible,up,ranks_by_day[d["origin"]],methods[0])
        for name in methods:
            forecast=bits(d["upCalls"][name])
            if (forecast&~eligible).any():
                raise ValueError("Unscored stock incorrectly counted")
            values=(eligible.sum(),((forecast==up)&eligible).sum(),up.sum(),forecast.sum(),(up&forecast).sum())
            for k,v in zip(keys,values,strict=True):
                counts[name][k]+=int(v)
    if truth or any(counts[n][k]!=report["methods"][n][k] for n in methods for k in keys):
        raise ValueError("Recount differs from reported results")
    return counts["ensemble"]["rows"]


def paired_replay(reference, candidate):
    def tape(report):
        return read(direction_path(report["batch"],report["version"]).with_suffix(".calls.json"))
    base,other=tape(reference),tape(candidate)
    if (base["batch"],base["symbols"],base["reference"])!=(other["batch"],other["symbols"],other["reference"]):
        raise ValueError("Different cohorts in paired comparison")
    gains=losses=0
    dates=[]
    def bits(s):
        return int.from_bytes(base64.b64decode(s,validate=True),"little")
    for a,b in zip(base["days"],other["days"],strict=True):
        if any(a[k]!=b[k] for k in ("origin","due","eligible","actualUp")):
            raise ValueError("Different labels or dates in paired comparison")
        use,truth=bits(a["eligible"]),bits(a["actualUp"])
        old=use & ~(bits(a["upCalls"]["ensemble"]) ^ truth)
        new=use & ~(bits(b["upCalls"]["ensemble"]) ^ truth)
        gain=(new & ~old).bit_count()
        loss=(old & ~new).bit_count()
        gains+=gain
        losses+=loss
        dates.append(dict(hits=gain-loss,rows=use.bit_count()))
    net=candidate["methods"]["ensemble"]["hits"]-reference["methods"]["ensemble"]["hits"]
    if gains-losses!=net:
        raise ValueError("Paired difference disagrees with aggregate")
    return dict(gained=gains,lost=losses,net=net,deltaInterval=block_interval(dates))


def verify_exposure_replay(report):
    parent=read(direction_path(report["batch"],DISTRIBUTION_VERSION))
    def tape(r):
        return read(direction_path(r["batch"],r["version"]).with_suffix(".calls.json"))
    a,b=tape(parent),tape(report)
    if a["symbols"]!=b["symbols"] or a["reference"]!=b["reference"]:
        raise ValueError("Fixed candidate cohort changed")
    for x,y in zip(a["days"],b["days"],strict=True):
        if any(x[k]!=y[k] for k in ("origin","due","eligible","actualUp")) or x["upCalls"]["dist_market"]!=y["upCalls"]["ensemble"]:
            raise ValueError("Fixed candidate differs from the original directions")
    periods={(f["start"],f["end"]):f for f in report["folds"]+report["holdouts"]}
    for f in parent["folds"]+parent["holdouts"]:
        result=periods[f["start"],f["end"]]["methods"]["ensemble"]
        if any(f["methods"]["dist_market"][k]!=result[k] for k in ("hits","rows","upCalls","upHits","up")):
            raise ValueError("Fixed candidate differs in the historical comparison")


def run(data, version=CROSS_VERSION):
    status=read(data/"status.json"); market=read(data/"market.json")
    today=status["dataThrough"]; batch=status["generatedAt"]
    if market["dataThrough"]!=today or market["generatedAt"]!=batch:
        raise ValueError("Market release mismatch")
    if version not in (CROSS_VERSION,MARGIN_VERSION,STOCK_MARGIN_VERSION,ADAPTIVE_VERSION,PEER_VERSION,FLOW_VERSION,ONLINE_VERSION,SEQUENCE_VERSION,*STATE_METHODS,*MACRO_METHODS):
        raise ValueError("Unknown cross-market experiment")
    with_margin=version in (MARGIN_VERSION,STOCK_MARGIN_VERSION)
    with_stock_margin=version==STOCK_MARGIN_VERSION
    adaptive=version==ADAPTIVE_VERSION
    peer=version==PEER_VERSION
    flow=version==FLOW_VERSION
    prequential=version==ONLINE_VERSION
    temporal=version==SEQUENCE_VERSION
    macro=version in MACRO_METHODS
    transition=version in STATE_METHODS
    rolling=transition or version==FILING_VERSION
    names={ONLINE_VERSION:online.NAMES,PEER_VERSION:PEER_METHODS,SEQUENCE_VERSION:SEQUENCE_METHODS,**STATE_METHODS,**MACRO_METHODS}.get(version,METHODS)
    output=direction_path(batch,version)
    calls_file=output.with_suffix(".calls.json")
    existing=read(output) if output.is_file() else None
    if existing and calls_file.is_file():
        return existing
    if transition:
        from pathlib import Path
        protocol=dict(version=version,batch=batch,parameters=PROTOCOL,refitOrigins=REFIT,threshold=.5,horizon=5,
                      sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_transition_study.py").read_bytes()).hexdigest())
        if version in (PATH_VERSION,FUTURES_VERSION):
            protocol.update(parameters=PATH_PROTOCOL,controlSha256=protocol["sourceSha256"],
                            sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_breadth_path.py").read_bytes()).hexdigest())
        if version==FUTURES_VERSION:
            protocol.update(parameters=CURVE_PROTOCOL,breadthSha256=protocol["sourceSha256"],
                            sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_futures_curve.py").read_bytes()).hexdigest())
        if version in (RANK_VERSION,TREND_VERSION,BOOST_VERSION,VOTE_VERSION,CALENDAR_VERSION):
            protocol.update(parameters=RANK_PROTOCOL,controlSha256=protocol["sourceSha256"],
                            sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_relative_rank.py").read_bytes()).hexdigest())
        if version==TREND_VERSION:
            protocol.update(parameters=TREND_PROTOCOL,rankSha256=protocol["sourceSha256"],
                            sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_index_trend.py").read_bytes()).hexdigest())
        if version==BOOST_VERSION:
            import lightgbm
            protocol.update(parameters=BOOST_PROTOCOL,rankSha256=protocol["sourceSha256"],lightgbmVersion=lightgbm.__version__,
                            sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_boost_rank.py").read_bytes()).hexdigest())
        if version==VOTE_VERSION:
            protocol.update(parameters=VOTE_PROTOCOL,rankSha256=protocol["sourceSha256"],
                            sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_market_vote.py").read_bytes()).hexdigest())
        if version==CALENDAR_VERSION:
            import lightgbm
            protocol.update(parameters=CALENDAR_PROTOCOL,rankSha256=protocol["sourceSha256"],lightgbmVersion=lightgbm.__version__,
                            sourceSha256=hashlib.sha256(Path(__file__).with_name("workstation_calendar_breadth.py").read_bytes()).hexdigest())
        registered=output.with_suffix(".protocol.json")
        create_once(registered,{**protocol,"registered":datetime.now(CHINA).isoformat()})
        saved=read(registered)
        if any(saved[k]!=v for k,v in protocol.items()):
            raise ValueError("Previously registered transition model differs")
    prior=read(direction_path(batch))
    if prior["origin"]!=today or prior["batch"]!=batch:
        raise ValueError("Missing original study for matched comparison")
    symbols=sorted({r["symbol"] for r in market["stocks"] if r["data"]["state"]=="ok"})
    if peer or flow or prequential or temporal or macro or transition:
        base_report=read(direction_path(batch,CROSS_VERSION))
        source_receipt(base_report,data)
        receipt=read(direction_path(batch,CROSS_VERSION).with_suffix(".sources.json"))
        for file,digest in ([(data/(k+".json"),h) for k,h in receipt["local"].items()] +
                            [(PRIVATE/k,h) for k,h in receipt["archives"].items()]):
            with file.open("rb") as stream:
                if hashlib.file_digest(stream,"sha256").hexdigest()!=digest:
                    raise ValueError("Pinned source differs: "+file.name)
        expected={archive(s,folder).relative_to(PRIVATE).as_posix() for s in symbols for folder in (LONG_CACHE,CACHE)
                  if archive(s,folder).is_file()}
        allowed={k for k in receipt["archives"] if k.startswith((LONG_CACHE.relative_to(PRIVATE).as_posix()+"/",
                                                                 CACHE.relative_to(PRIVATE).as_posix()+"/"))}
        if expected!=allowed:
            raise ValueError("Stock archive membership differs from reference")
        archived=base_report["archived"]
    else:
        archived=ensure_history(symbols,LONG_CACHE,LONG_PERIOD)
    factors={n:snapshot(n,today) for n in FACTORS}
    calendar=read(data/"calendar.json")["sessions"]
    long_dates,single=observed_sessions(factors,calendar,today)
    long=panel(long_dates,symbols,partial(archived_bars,folder=LONG_CACHE,period=LONG_PERIOD))
    old=panel([s for s in calendar if "2024-01-01"<=s<"2025-11-11"],symbols,archived_bars)
    local=panel([s for s in calendar if s<=today],symbols,lambda s:local_bars(data,s,market))
    days=[d for d in long if d.due and d.due<old[0].origin]
    days.extend(d for d in old if d.due and d.due<local[0].origin)
    days+=local
    if [d.origin for d in days]!=sorted({d.origin for d in days}) or days[-1].origin!=today:
        raise ValueError("Invalid chronology")
    features,n_local=context(days,factors)
    if peer:
        sessions=long_dates+[s for s in calendar if long_dates[-1]<s<=today]
        n_local=prepare_peers(days,features,n_local,sessions,len(symbols))
    if flow:
        n_local=add_session_factors(days,features,n_local,today)
    online_predictions=None
    if prequential:
        sessions=long_dates+[s for s in calendar if long_dates[-1]<s<=today]
        online_predictions=online.predict_all(days,features,sessions)
    specialist=None
    if version in (PATH_VERSION,FUTURES_VERSION):
        sessions=long_dates+[s for s in calendar if long_dates[-1]<s<=today]
        if version==FUTURES_VERSION:
            curve,raw_files=load_curve(today,sessions)
            specialist=FuturesCurveStudy(days,sessions,curve)
        else:
            specialist=BreadthPathStudy(days,sessions)
    elif version in (RANK_VERSION,TREND_VERSION,BOOST_VERSION,VOTE_VERSION,CALENDAR_VERSION):
        sessions=long_dates+[s for s in calendar if long_dates[-1]<s<=today]
        if version==TREND_VERSION:
            specialist=IndexTrendStudy(days,sessions,len(symbols),factors)
        else:
            kind={RANK_VERSION:RelativeRankStudy,BOOST_VERSION:BoostRankStudy,VOTE_VERSION:MarketVoteStudy,CALENDAR_VERSION:CalendarBreadthStudy}[version]
            specialist=kind(days,sessions,len(symbols))
    elif transition:
        specialist=TransitionStudy(days)
    if temporal:
        from workstation_temporal_direction import SequenceStudy
        sessions=long_dates+[s for s in calendar if long_dates[-1]<s<=today]
        specialist=SequenceStudy(days,features,sessions,len(symbols))
        print("Sequence backend:",specialist.device_name,flush=True)
    if macro:
        funds=version==FUND_VERSION
        external={n:snapshot(n,today) for n in (FUND_FACTORS if funds else MACRO_FACTORS)}
        if not all(np.isfinite(known_moves(series,today,funds)).all() and
                   (not funds or series[0][-1]==today) for series in external.values()):
            raise ValueError("The latest macro observations could not be verified")
        if version==FILING_VERSION:
            filing_snapshot(symbols,today)
            specialist=DisclosureStudy(days,features,n_local,external,symbols,today)
        else:
            specialist=MacroStudy(days,features,n_local,external,len(symbols),version)
    if with_margin:
        margin=margin_snapshot(today)
        trading=long_dates+[s for s in calendar if s>long_dates[-1] and s<=today]
        features={d:np.concatenate((v,known_margin(margin,trading,d))) for d,v in features.items()}
    if with_stock_margin:
        tape=stock_margin_panel(symbols,trading)
        position={d:i for i,d in enumerate(trading)}
        for day in days:
            margin_values=stock_features(tape,position[day.origin])[day.indices]
            day.equity=np.column_stack((day.equity,margin_values))
        latest_stock_coverage=int(np.isfinite(days[-1].equity[:,-1]).sum())
        del tape
    print("History ready",len(days),days[0].origin,days[-1].origin,flush=True)
    references=read(FOLDER/prior["reference"])
    holdouts=[]
    periods=[("2019-01-01","2019-12-31",long),("2022-01-01","2022-12-31",long),
             ("2025-01-01","2025-03-31",old),("2025-07-01","2025-10-31",old)]
    if with_margin:
        periods.extend([("2020-01-01","2020-12-31",long),("2021-01-01","2021-12-31",long)])
    if with_stock_margin:
        periods.extend([("2017-01-01","2017-12-31",long),("2018-01-01","2018-12-31",long)])
    if adaptive:
        periods.extend([("2015-01-01","2015-12-31",long),("2016-01-01","2016-12-31",long)])
    if peer or flow or prequential or temporal or macro or transition:
        periods.extend([(f"{y}-01-01",f"{y}-12-31",long) for y in (2014,2015,2016,2017,2018,2020,2021,2023)])
    if temporal or macro or transition:
        periods.append(("2024-07-01","2024-12-31",old))
    if macro or transition:
        periods.extend([("2024-01-01","2024-06-30",old),("2025-04-01","2025-06-30",old)])
    if version in (HIT_VERSION,EXPOSURE_VERSION) or rolling:
        periods.append(("2026-02-01","2026-05-31",local))
    if version==EXPOSURE_VERSION or rolling:
        periods.extend([("2013-10-08","2013-12-31",long),("2025-12-15","2026-01-30",local)])
    if rolling:
        periods.extend([("2013-09-02","2013-09-30",long),("2026-06-01","2026-06-24",local)])
    if existing is None:
        for start,end,source in sorted(periods,key=lambda t:t[0]):
            test=[d for d in source if start<=d.origin<=end and d.due]
            evaluator=partial(evaluate,days,features,n_local,adaptive=adaptive,peer=peer,online_predictions=online_predictions,specialist=specialist)
            holdouts.append(rolling_period(evaluator,test,specialist) if rolling else evaluator(test=test))
    evidence=[]
    folds=[evaluate(days,features,n_local,[d for d in local if f["test_from"]<=d.origin<=f["test_through"]],
                    evidence,len(symbols),adaptive,peer,online_predictions,specialist)
           for f in references["folds"]]
    check_matched_rows(FOLDER/prior["reference"].replace(".summary.json",".json"),folds,local,symbols)
    methods={name:total([f["methods"][name] for f in folds]) for name in names}
    if methods["ensemble"]["rows"]!=prior["matched"]["rows"]:
        raise ValueError("Original denominator differs")
    if existing:
        for name in names:
            for key in ("rows","hits","upCalls","upHits"):
                if methods[name][key]!=existing["methods"][name][key]:
                    raise ValueError("Independent replay differs from original run")
    create_once(calls_file,dict(version=version,batch=batch,bitOrder="little",encoding="base64",
                                symbols=symbols,days=evidence,reference=prior["reference"]))
    if existing:
        return existing
    seed=[] if adaptive else None
    latest=days[-1]
    if specialist is not None:
        cutoff=prospective_cutoff(calendar,today) if rolling else today
        model,weights,inner,train_through,majority=specialist.fit_outer(days,cutoff,inner_weights)
        current_components=specialist.components(model,latest)
        scores=current_components@weights
    elif prequential:
        weights,inner,train_through,majority=online.outer_weights(days,online_predictions,today,inner_weights)
        scores=online_predictions[today]@weights
    else:
        model,weights,inner=fit_outer(days,features,n_local,today,seed,peer)
        scores=components(model,latest,peer)@weights
        train_through,majority=model.latest,model.majority
    if adaptive:
        scores=calibrated(scores,seed,today)
    checked={s["symbol"]:s["price"] for s in market["stocks"] if verified_close(s,market)}
    predictions=[dict(symbol=symbols[i],close=checked[symbols[i]],direction=1 if p>=.5 else -1)
                 for i,c,p in zip(latest.indices,latest.closes,scores,strict=True)
                 if symbols[i] in checked and abs(checked[symbols[i]]-c)<=.005]
    if version in (RANK_VERSION,BOOST_VERSION):
        positions={symbols[idx]:i for i,idx in enumerate(latest.indices)}
        for prediction in predictions:
            i=positions[prediction["symbol"]]
            prediction.update(rankScore=float(scores[i]),controlScore=float(current_components[i,0]))
    if not predictions:
        raise ValueError("No verified prospective origins")
    created=datetime.now(CHINA).isoformat()
    document=dict(version=version,batch=batch,origin=today,created=created,fitThrough=train_through,
                  benchmark=majority,predictions=predictions,archived=archived,requested=len(symbols),
                  oneSidedIndexDates=single,historyFrom=days[0].origin,historyDates=len(days),folds=folds,
                  holdouts=holdouts,methods=methods,priorHits=prior["matched"]["hits"],weights=weights.tolist(),
                  inner=inner,interval=block_interval([r for f in folds for r in f["days"]]),
                  sourceEnds={name:series[0][(bisect_right if name in MAINLAND else bisect_left)(series[0],today)-1]
                              for name,series in factors.items()})
    if temporal:
        document["device"]=specialist.device_name
    if macro:
        lookup=bisect_right if funds else bisect_left
        document["sourceEnds"].update({n:s[0][lookup(s[0],today)-1] for n,s in external.items()})
    if version==EXPOSURE_VERSION:
        verify_exposure_replay(document)
        document["selectedFrom"]={"version":DISTRIBUTION_VERSION,"component":"dist_market","afterOriginalEvaluation":True}
    if version==FILING_VERSION:
        document["filingComparison"]=filing_comparison(document)
        document["filingData"]=dict(rows=specialist.filing_rows,current=specialist.coverage[today],primary="financial_calibration")
    if transition:
        document["transitionComparison"]=transition_comparison(document)
    if version==FUTURES_VERSION:
        document["futuresData"]=dict(first=min(curve),last=max(curve),sessions=len(curve),rawFiles=[p.name for p in raw_files])
    if with_margin:
        document["sourceEnds"]["margin"]=margin[0][bisect_right(margin[0],trading[-3])-1]
    if with_stock_margin:
        document["stockMarginCurrent"]=latest_stock_coverage
        document["stockMarginCutoff"]=trading[-3]
    create_once(output,document)
    return read(output)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    group=parser.add_mutually_exclusive_group()
    for flag,model_version in (("--margin",MARGIN_VERSION),("--stock-margin",STOCK_MARGIN_VERSION),("--adaptive",ADAPTIVE_VERSION),("--peer",PEER_VERSION),("--session-flow",FLOW_VERSION),("--online",ONLINE_VERSION),("--sequence",SEQUENCE_VERSION),("--regime",REGIME_VERSION),("--distribution",DISTRIBUTION_VERSION),("--funds",FUND_VERSION),("--direction-selection",HIT_VERSION),("--fixed-exposure",EXPOSURE_VERSION)):
        group.add_argument(flag,dest="version",action="store_const",const=model_version)
    parser.set_defaults(version=CROSS_VERSION)
    group.add_argument("--disclosures",dest="version",action="store_const",const=FILING_VERSION)
    group.add_argument("--transitions",dest="version",action="store_const",const=TRANSITION_VERSION)
    group.add_argument("--breadth-path",dest="version",action="store_const",const=PATH_VERSION)
    group.add_argument("--futures-curve",dest="version",action="store_const",const=FUTURES_VERSION)
    group.add_argument("--market-vote",dest="version",action="store_const",const=VOTE_VERSION)
    group.add_argument("--boost-rank",dest="version",action="store_const",const=BOOST_VERSION)
    group.add_argument("--relative-rank",dest="version",action="store_const",const=RANK_VERSION)
    group.add_argument("--calendar-breadth",dest="version",action="store_const",const=CALENDAR_VERSION)
    group.add_argument("--index-trend",dest="version",action="store_const",const=TREND_VERSION)
    parser.add_argument("--verify-calls",action="store_true")
    args=parser.parse_args()
    data=active_site()/"data"
    if args.verify_calls:
        batch=read(data/"status.json")["generatedAt"]
        reference=read(direction_path(batch,CROSS_VERSION))
        for version in (CROSS_VERSION,MARGIN_VERSION,STOCK_MARGIN_VERSION,ADAPTIVE_VERSION,PEER_VERSION,FLOW_VERSION,ONLINE_VERSION,SEQUENCE_VERSION,*MACRO_METHODS,*STATE_METHODS):
            report=read(direction_path(batch,version))
            print(version,verify_calls(report),"matched",paired_replay(reference,report))
            if version==EXPOSURE_VERSION:
                verify_exposure_replay(report)
            if version==FILING_VERSION and filing_comparison(report)!=report["filingComparison"]:
                raise ValueError("Filing comparison changed")
            if version in STATE_METHODS and transition_comparison(report)!=report["transitionComparison"]:
                raise ValueError("Transition comparison changed")
        raise SystemExit(0)
    result=run(data,args.version)
    print(json.dumps(result["methods"]))
