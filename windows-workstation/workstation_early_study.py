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
from workstation_crossmarket_study import evaluate,historical_precision,pack_mask,rolling_period
from workstation_data import active_site
from workstation_direction_study import archived_bars,panel
from workstation_early_history import FOLDER as INPUTS,INDICES,PERIOD,YEARS,listing_audit,prepare,sha
from workstation_forecasts import PATH_VERSION,direction_path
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
    for r in tape["days"]:
        i=dates.index(r["origin"]); y=int(r["origin"][:4])
        if r["due"]!=dates[i+5]:
            raise ValueError("Historical horizon changed")
        window=prices[i-20:i+6]
        valid=np.isfinite(window).all(axis=0)&(window>0).all(axis=0)
        ok=valid&(prices[i+5]!=prices[i]); up=ok&(prices[i+5]>prices[i])
        if r["eligible"]!=pack_mask(size,np.flatnonzero(ok)) or r["actualUp"]!=pack_mask(size,np.flatnonzero(up)):
            raise ValueError("Historical evidence differs from archived closes")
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


def run(verify_only=False):
    out=FOLDER/("historical-"+PATH_VERSION+".json"); calls=out.with_suffix(".calls.json")
    if out.exists():
        report=read(out); batch=report["batch"]
    else:
        if verify_only:
            raise ValueError("No completed historical study")
        batch=read(active_site()/"data/status.json")["generatedAt"]
    reference=direction_path(batch,PATH_VERSION)
    registered=reference.with_suffix(".protocol.json")
    proof=read(registered)
    if proof["parameters"]!=PROTOCOL or proof["parameters"]["historicalYears"]!=list(YEARS):
        raise ValueError("Historical challenge was not registered")
    if (sha(Path(__file__).with_name("workstation_breadth_path.py"))!=proof["sourceSha256"] or
            sha(Path(__file__).with_name("workstation_transition_study.py"))!=proof["controlSha256"]):
        raise ValueError("Historical model source differs from the registered rule")
    symbols=read(reference.with_suffix(".calls.json"))["symbols"]
    receipt,inputs=prepare(symbols)
    index_dates=[{d for d,_ in archived_bars(s,INPUTS/"indices",PERIOD)} for s in INDICES]
    dates=sorted(set.union(*index_dates))
    included=set(inputs["included"]); prices=close_tape(symbols,included,dates)
    if out.exists():
        if (report["inputSha256"]!=sha(receipt) or report["callsSha256"]!=sha(calls) or report["protocolSha256"]!=sha(registered)
                or verify(read(calls),report,prices,dates,symbols)!=report["precision"]):
            raise ValueError("Historical challenge replay differs")
        save_coverage(out,receipt,inputs)
        return report
    def bars(s):
        if s in included:
            yield from archived_bars(s,INPUTS,PERIOD)
    days=panel(dates,symbols,bars)
    specialist=BreadthPathStudy(days,dates)
    evidence=[]; years=[]
    evaluator=partial(evaluate,days,None,0,evidence=evidence,universe_size=len(symbols),specialist=specialist)
    for year in YEARS:
        test=[d for d in days if d.origin.startswith(str(year)) and d.due]
        years.append(rolling_period(evaluator,test,specialist))
    tape=dict(symbols=symbols,days=evidence,version=PATH_VERSION,batch=batch,bitOrder="little")
    report=dict(version=PATH_VERSION,batch=batch,years=years,origins=len(evidence),requested=len(symbols),
                archived=len(included),later=len(inputs["laterListings"]),unresolved=len(inputs["unresolved"]),
                oneSidedIndexDates=len(index_dates[0]^index_dates[1]),inputSha256=sha(receipt),protocolSha256=sha(registered))
    report["precision"]=verify(tape,report,prices,dates,symbols)
    create_once(calls,tape)
    if read(calls)!=tape:
        raise ValueError("Existing historical calls differ from the replay")
    report["callsSha256"]=sha(calls)
    create_once(out,report)
    save_coverage(out,receipt,inputs)
    return read(out)


if __name__=="__main__":
    args=argparse.ArgumentParser()
    args.add_argument("--verify",action="store_true")
    report=run(args.parse_args().verify)
    print(json.dumps(report["precision"]))
