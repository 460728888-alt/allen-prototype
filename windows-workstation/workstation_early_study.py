"""Replay the predeclared 2009-2011 breadth challenge against immutable stock-level calls."""
import argparse
import base64
from datetime import datetime
from functools import partial
from pathlib import Path
import gzip
import json
import numpy as np

from workstation_breadth_path import BreadthPathStudy,PROTOCOL
from workstation_crossmarket_study import evaluate,historical_precision,pack_mask,rolling_period,rank_summary,verify_ranking
from workstation_data import active_site
from workstation_direction_study import archived_bars,panel
from workstation_early_history import FOLDER as INPUTS,INDICES,PERIOD,YEARS,listing_audit,prepare,sha
from workstation_forecasts import PATH_VERSION,RANK_VERSION,TREND_VERSION,direction_path
from workstation_market_vote import MarketVoteStudy, PROTOCOL as VOTE_PROTOCOL
from workstation_forecasts import BOOST_VERSION,VOTE_VERSION
from workstation_boost_rank import BoostRankStudy, PROTOCOL as BOOST_PROTOCOL
from workstation_relative_rank import RelativeRankStudy,PROTOCOL as RANK_PROTOCOL
from workstation_index_trend import IndexTrendStudy,PROTOCOL as TREND_PROTOCOL
from workstation_trend_history import PERIOD as TREND_PERIOD,ROOT as TREND_ARCHIVE,prepare_trend_history
from workstation_forward import FOLDER,CHINA,create_once,read
from workstation_direction_history import archive


def close_tape(symbols,included,dates,folder=INPUTS):
    positions={d:i for i,d in enumerate(dates)}
    tape=np.full((len(dates),len(symbols)),np.nan)
    for i,s in enumerate(symbols):
        if s not in included:
            continue
        with gzip.open(archive(s,folder),"rt",encoding="utf8") as f:
            chart=json.load(f)["chart"]
        q=chart["indicators"]["quote"][0]["close"]
        adj=chart["indicators"]["adjclose"][0]["adjclose"]
        for stamp,raw,price in zip(chart["timestamp"],q,adj,strict=True):
            day=datetime.fromtimestamp(stamp,CHINA).date().isoformat()
            if day in positions and raw and price and price>0:
                tape[positions[day],i]=price
    return tape


def verify(tape,report,prices,dates,symbols,expected_dates=None,control="transition_control"):
    if (tape["symbols"]!=symbols or tape["version"]!=report["version"] or tape["batch"]!=report["batch"]
            or tape["bitOrder"]!="little" or prices.shape!=(len(dates),len(symbols))):
        raise ValueError("Wrong historical cohort or evidence identity")
    size=len(symbols)
    expected=expected_dates if expected_dates is not None else [d for d in dates if int(d[:4]) in YEARS]
    if [r["origin"] for r in tape["days"]]!=expected:
        raise ValueError("Missing or repeated historical forecast origins")
    years={int(d[:4]):[] for d in expected}; base={y:[] for y in years}
    ranks_by_date={d["origin"]:d["ranking"] for p in report["years"] for d in p["days"]} if report["version"] in (RANK_VERSION,BOOST_VERSION) else {}
    for r in tape["days"]:
        i=dates.index(r["origin"]); y=int(r["origin"][:4])
        if r["due"]!=dates[i+5]:
            raise ValueError("Historical horizon changed")
        window=prices[i-20:i+6]
        valid=np.isfinite(window).all(axis=0)&(window>0).all(axis=0)
        ok=valid&(prices[i+5]!=prices[i]); up=ok&(prices[i+5]>prices[i])
        if r["eligible"]!=pack_mask(size,np.flatnonzero(ok)) or r["actualUp"]!=pack_mask(size,np.flatnonzero(up)):
            raise ValueError("Historical evidence differs from archived closes")
        if ranks_by_date:
            verify_ranking(r,ok,up,ranks_by_date[r["origin"]],control)
        for name,out in (("ensemble",years),(control,base)):
            packed=base64.b64decode(r["upCalls"][name],validate=True)
            bits=np.unpackbits(np.frombuffer(packed,dtype=np.uint8),bitorder="little")
            if len(packed)!=(size+7)//8 or bits[size:].any() or (bits[:size]&~ok).any():
                raise ValueError("Malformed archived prediction")
            call=bits[:size].astype(bool)
            out[y].append(dict(origin=r["origin"],rows=int(ok.sum()),up=int(up.sum()),
                               hits=int(((call==up)&ok).sum()),upCalls=int(call.sum()),upHits=int((call&up).sum())))
    def periods(groups,name):
        out=[]
        for p,y in zip(report["years"],years,strict=True):
            rows=groups[y]; counts=p["methods"][name]
            if (rows[0]["origin"],rows[-1]["origin"])!=(p["start"],p["end"]) or any(
                    sum(d[k] for d in rows)!=counts[k] for k in ("rows","up","hits","upHits","upCalls")):
                raise ValueError("Historical score does not match stock-level replay")
            if any(c["trainThrough"]>=c["start"] for c in p["refits"]):
                raise ValueError("Training boundary reaches test origins")
            for chunk in p["refits"]:
                if report["version"]==BOOST_VERSION:
                    audit,=chunk["inner"]
                    if not audit["rankFitThrough"]<audit["calibrationStart"]<=audit["calibrationThrough"]<chunk["start"]:
                        raise ValueError("Ranking fit, calibration and holdout overlap")
                if report["version"]==VOTE_VERSION:
                    audit,=chunk["inner"]
                    if audit["shadowDates"] and audit["shadowThrough"]>=chunk["start"]:
                        raise ValueError("Market weights use an unsettled forecast")
            out.append(dict(start=p["start"],end=p["end"],days=rows))
        return dict(holdouts=out)
    return historical_precision(periods(years,"ensemble"),periods(base,control))


def save_coverage(report_path,receipt,inputs):
    out=report_path.with_suffix(".coverage.json")
    coverage=listing_audit(receipt,inputs)
    checks=dict(version=PATH_VERSION,reportSha256=sha(report_path),**coverage)
    create_once(out,checks)
    if read(out)!=checks:
        raise ValueError("Historical listing coverage changed")


def run(verify_only=False,version=PATH_VERSION):
    if version not in (PATH_VERSION,RANK_VERSION,TREND_VERSION,BOOST_VERSION,VOTE_VERSION):
        raise ValueError("Unknown early study")
    rank=version==RANK_VERSION
    trend=version==TREND_VERSION
    boost=version==BOOST_VERSION
    vote=version==VOTE_VERSION
    oldest=trend or boost
    control="rank_control" if oldest or vote else "transition_control"
    out=FOLDER/("historical-"+version+".json"); calls=out.with_suffix(".calls.json")
    if out.exists():
        report=read(out); batch=report["batch"]
    else:
        if verify_only:
            raise ValueError("No completed historical study")
        batch=read(active_site()/"data/status.json")["generatedAt"]
    reference=direction_path(batch,version)
    registered=reference.with_suffix(".protocol.json")
    proof=read(registered)
    parameters={RANK_VERSION:RANK_PROTOCOL,TREND_VERSION:TREND_PROTOCOL,BOOST_VERSION:BOOST_PROTOCOL,VOTE_VERSION:VOTE_PROTOCOL}.get(version,PROTOCOL)
    if proof["parameters"]!=parameters:
        raise ValueError("Historical challenge was not registered")
    source={RANK_VERSION:"workstation_relative_rank.py",TREND_VERSION:"workstation_index_trend.py",BOOST_VERSION:"workstation_boost_rank.py",VOTE_VERSION:"workstation_market_vote.py"}.get(version,"workstation_breadth_path.py")
    if (sha(Path(__file__).with_name(source))!=proof["sourceSha256"] or
            sha(Path(__file__).with_name("workstation_transition_study.py"))!=proof["controlSha256"]):
        raise ValueError("Historical model source differs from the registered rule")
    if (oldest or vote) and sha(Path(__file__).with_name("workstation_relative_rank.py"))!=proof["rankSha256"]:
        raise ValueError("Historical stock-ordering control changed")
    symbol_ref=direction_path(batch,RANK_VERSION) if boost or vote else reference
    symbols=read(symbol_ref.with_suffix(".calls.json"))["symbols"]
    receipt,inputs=prepare_trend_history(symbols) if oldest else prepare(symbols)
    folder,period=(TREND_ARCHIVE,TREND_PERIOD) if oldest else (INPUTS,PERIOD)
    indices=[list(archived_bars(s,folder/"indices",period)) for s in INDICES]
    index_dates=[{d for d,_ in series} for series in indices]
    dates=sorted(set.union(*index_dates))
    if rank or oldest or vote:
        start,end=parameters["freshOrigins"]
        expected=[d for d in dates if start<=d<=end]
        prior_origins={d["origin"] for p in read(FOLDER/("historical-"+PATH_VERSION+".json"))["years"] for d in p["days"]}
        if prior_origins.intersection(expected):
            raise ValueError("Additional rank dates overlap the prior early test")
        if oldest:
            prior=read(FOLDER/("historical-"+RANK_VERSION+".json"))
            if any(d["origin"] in set(expected) for p in prior["years"] for d in p["days"]):
                raise ValueError("Market-timing challenge overlaps the stock-ranking test")
        if boost or vote:
            previous=read(FOLDER/("historical-"+TREND_VERSION+".json"))
            if set(expected).intersection(d["origin"] for p in previous["years"] for d in p["days"]):
                raise ValueError("New challenge overlaps the prior index-trend challenge")
        if vote and any("2007-10-08"<=d<="2008-12-31" or "2002-01-15"<=d<="2003-12-31" for d in expected):
            raise ValueError("New market challenge overlaps a prior ordering test")
    else:
        expected=[d for d in dates if int(d[:4]) in YEARS]
    included=set(inputs["included"]); prices=close_tape(symbols,included,dates,folder)
    if vote:
        warm_receipt,warm_info=prepare_trend_history(symbols)
    if out.exists():
        if vote and report["warmupSha256"]!=sha(warm_receipt):
            raise ValueError("Historical warmup sources changed")
        if (report["inputSha256"]!=sha(receipt) or report["callsSha256"]!=sha(calls) or report["protocolSha256"]!=sha(registered)
                or verify(read(calls),report,prices,dates,symbols,expected,control)!=report["precision"]):
            raise ValueError("Historical challenge replay differs")
        if version==PATH_VERSION:
            save_coverage(out,receipt,inputs)
        return report
    def bars(s):
        if s in included:
            yield from archived_bars(s,folder,period)
    days=panel(dates,symbols,bars)
    if vote:
        # Form complete windows within each archive. No returns cross data vintages.
        warm_dates=sorted({d for s in INDICES for d,_ in archived_bars(s,TREND_ARCHIVE/"indices",TREND_PERIOD)})
        warm_names=set(warm_info["included"])
        warm=panel(warm_dates,symbols,lambda s: archived_bars(s,TREND_ARCHIVE,TREND_PERIOD) if s in warm_names else ())
        days=[d for d in warm if d.due and d.due<dates[0]]+days
        sessions=sorted(set(warm_dates).union(dates))
        specialist=MarketVoteStudy(days,sessions,len(symbols))
    elif boost:
        specialist=BoostRankStudy(days,dates,len(symbols))
    elif trend:
        index_prices={name:([d for d,_ in series],np.array([bar[0] for _,bar in series]))
                      for name,series in zip(("shanghai","shenzhen"),indices,strict=True)}
        specialist=IndexTrendStudy(days,dates,len(symbols),index_prices)
    else:
        specialist=RelativeRankStudy(days,dates,len(symbols)) if rank else BreadthPathStudy(days,dates)
    evidence=[]; years=[]
    evaluator=partial(evaluate,days,None,0,evidence=evidence,universe_size=len(symbols),specialist=specialist)
    kept=set(expected)
    for year in sorted({d[:4] for d in expected}):
        test=[d for d in days if d.origin.startswith(year) and d.origin in kept and d.due]
        years.append(rolling_period(evaluator,test,specialist))
    tape=dict(symbols=symbols,days=evidence,version=version,batch=batch,bitOrder="little")
    report=dict(version=version,batch=batch,years=years,origins=len(evidence),requested=len(symbols),
                archived=len(included),later=inputs["later"] if oldest else len(inputs["laterListings"]),unresolved=len(inputs.get("unresolved",[])),
                oneSidedIndexDates=len(index_dates[0]^index_dates[1]),inputSha256=sha(receipt),protocolSha256=sha(registered))
    if vote:
        audit=listing_audit(receipt,inputs)
        report.update(warmupSha256=sha(warm_receipt),later=audit["verifiedLater"],
                      unresolved=len(audit["unverified"])+len(audit["missingEarly"]))
        if report["unresolved"]:
            raise ValueError("Unverified listing dates in the new challenge")
    report["precision"]=verify(tape,report,prices,dates,symbols,expected,control)
    if rank or oldest or vote:
        active=0
        for row in evidence:
            active|=int.from_bytes(base64.b64decode(row["eligible"]),"little")
        report["distinctScoredStocks"]=active.bit_count()
        if rank or boost:
            report["ranking"]=rank_summary(years)
    create_once(calls,tape)
    if read(calls)!=tape:
        raise ValueError("Existing historical calls differ from the replay")
    report["callsSha256"]=sha(calls)
    create_once(out,report)
    if version==PATH_VERSION:
        save_coverage(out,receipt,inputs)
    return read(out)


if __name__=="__main__":
    args=argparse.ArgumentParser()
    args.add_argument("--verify",action="store_true")
    group=args.add_mutually_exclusive_group()
    group.add_argument("--market-vote",dest="version",action="store_const",const=VOTE_VERSION)
    group.add_argument("--boost-rank",dest="version",action="store_const",const=BOOST_VERSION)
    group.add_argument("--relative-rank",dest="version",action="store_const",const=RANK_VERSION)
    group.add_argument("--index-trend",dest="version",action="store_const",const=TREND_VERSION)
    options=args.parse_args()
    report=run(options.verify,options.version or PATH_VERSION)
    print(json.dumps(report["precision"]))
