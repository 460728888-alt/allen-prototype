"""Walk forward on ETF holdings visible at each origin, including subsequent exits."""
import argparse
import bisect
import gzip
import json
import os
import time
import uuid
from datetime import datetime,timezone
from pathlib import Path

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,checked_write,score_day
from workstation_crossmarket_study import historical_precision
from workstation_data import PRIVATE
from workstation_direction_study import archived_bars,one_day
from workstation_disclosed_universe import DESIGN as MEMBERS,INPUTS,prepare
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION
from workstation_forward import CHINA,FOLDER,read
from workstation_neural_challenge import replay_bytes


WORK=FOLDER/"disclosed-universe-study"
DESIGN=WORK/"design.json"
NEURAL="neural-breadth-shrink-v1"
DAILY="calendar-daily"


def state(**fields):
    tmp=WORK/(uuid.uuid4().hex+".tmp")
    tmp.write_text(json.dumps({**fields,"updated":datetime.now(timezone.utc).isoformat()}),encoding="utf8")
    os.replace(tmp,WORK/"status.json")


def membership(plan,symbols,sessions):
    positions={s:i for i,s in enumerate(symbols)}
    reports=sorted(plan["reports"].values(),key=lambda p:p["date"])
    dates=[r["date"] for r in reports]
    members=[np.array(sorted(positions[s] for s in r["members"]),dtype=int) for r in reports]
    cohorts={}
    for day in sessions:
        i=bisect.bisect_left(dates,day)-1
        if i>=0:
            cohorts[day]=members[i]
    return cohorts


def price_data(sessions,symbols,files):
    pos={s:i for i,s in enumerate(sessions)}
    cube=np.full((len(sessions),len(symbols),5),np.nan,dtype=np.float64)
    independent=np.full(cube.shape[:2],np.nan)
    for j,s in enumerate(symbols):
        if s not in files:
            continue
        src=files[s];path=PRIVATE/src["file"]
        seen=set()
        for d,bar in archived_bars(s,path.parent,src["period"]):
            if d in pos:
                if d in seen:
                    raise ValueError("Duplicate stock session")
                cube[pos[d],j]=bar;seen.add(d)
        with gzip.open(path,"rt",encoding="utf8") as stream:
            data=json.load(stream)["chart"]
        if data["meta"]["symbol"]!=s:
            raise ValueError("Unexpected stock identifier")
        times=data["timestamp"];prices=data["indicators"]["adjclose"][0]["adjclose"]
        raw=data["indicators"]["quote"][0]["close"]
        for stamp,p,raw_close in zip(times,prices,raw,strict=True):
            d=datetime.fromtimestamp(stamp,CHINA).date().isoformat()
            if d in pos and src["period"][0]<=d<src["period"][1] and p and raw_close and p>0:
                independent[pos[d],j]=p
    return cube,independent


def panel_for_members(cube,sessions,cohorts):
    out=[]
    for i in range(20,len(sessions)):
        s=sessions[i]
        if s not in cohorts:
            continue
        ids=cohorts[s]
        due=sessions[i+5] if i+5<len(sessions) else None
        future=cube[i+1:i+6,ids,0] if due else None
        d=one_day(cube[i-20:i+1,ids],future,ids,s,due)
        if d is not None:
            out.append(d)
    return out


def label_masks(prices,pos,members):
    span=prices[pos-20:pos+6]
    if len(span)!=26:
        raise ValueError("A complete five-session outcome is required")
    live=np.zeros(prices.shape[1],dtype=bool)
    live[members]=True
    observed=live&np.isfinite(span).all(axis=0)&(span>0).all(axis=0)
    eligible=observed&(span[-1]!=span[20])
    def encode(mask):
        from base64 import b64encode
        return b64encode(np.packbits(mask,bitorder="little").tobytes()).decode()
    return encode(eligible),encode(eligible&(span[-1]>span[20])),int(observed.sum()),int(live.sum())


def verify(kind,folder,splits,labels,dates,size):
    coverage={"possible":0,"completePrices":0,"flat":0,"upCalls":0,"upHits":0}
    periods={};count=0
    for year,chunk in splits:
        y=periods.setdefault(year,dict(expected=[],candidate=[],control=[],coverage={k:0 for k in coverage}))
        y["expected"].extend(chunk)
        p=folder/(chunk[0]+".calls.json")
        if not p.exists():
            continue
        doc=read(p)
        if (doc["model"]!=kind or doc["design"]!=sha(DESIGN) or [r["origin"] for r in doc["days"]]!=chunk):
            raise ValueError("Unexpected walk-forward checkpoint")
        for row in doc["days"]:
            s=row["origin"];i=dates.index(s)
            ok,up,observed,possible=labels[s]
            if (row["trained"]>=s or row["due"]!=dates[i+5] or row["eligible"]!=ok or row["actualUp"]!=up
                    or (kind!=DAILY and row["trained"]>=chunk[0])):
                raise ValueError("Published holdings, price tape or training boundary mismatch")
            counts=replay_bytes(row,size);metrics=counts["ensemble"]
            for k,v in dict(possible=possible,completePrices=observed,flat=observed-metrics["rows"],
                            upCalls=metrics["upCalls"],upHits=metrics["upHits"]).items():
                y["coverage"][k]+=v
            y["candidate"].append(dict(origin=s,**metrics))
            y["control"].append(dict(origin=s,**counts["rank_control"]))
            count+=1
    valid=[v for v in periods.values() if v["expected"]==[r["origin"] for r in v["candidate"]]]
    def summary(key):
        return dict(holdouts=[dict(start=v["expected"][0],end=v["expected"][-1],days=v[key]) for v in valid])
    precision=historical_precision(summary("candidate"),summary("control")) if valid else None
    for v in valid:
        for k,n in v["coverage"].items():
            coverage[k]+=n
    return dict(completeDates=count,requestedDates=sum(len(x) for _,x in splits),years=len(valid),plannedYears=len(periods),
                precision=precision,coverage=coverage)


def run(deadline,verify_only=False):
    from workstation_neural_breadth import NeuralBreadthStudy
    p,inputs=prepare()
    _,_,_,_,sessions,calendar_source=baseline_data()
    symbols=inputs["symbols"];cohorts=membership(p,symbols,sessions)
    start,end=p["evaluation"]
    test=[s for s in sessions if start<=s<=end]
    splits=[]
    for year in sorted({s[:4] for s in test}):
        block=[s for s in test if s[:4]==year]
        splits.extend((year,block[i:i+35]) for i in range(0,len(block),35))
    WORK.mkdir(exist_ok=True)
    specs=(CALENDAR_VERSION,NEURAL,DAILY)
    design=dict(membership=sha(MEMBERS),prices=sha(INPUTS),calendar=calendar_source,
                primary=CALENDAR_VERSION,secondary=[NEURAL,DAILY],refit=35,
                dailyControl="same calendar model at the start of each 35-origin block",
                source={name:sha(Path(__file__).with_name("workstation_"+name+".py")) for name in
                        ("disclosed_universe","disclosed_challenge","calendar_breadth","relative_rank","neural_breadth")},
                dates=test,screen="historical portfolio membership strictly before origin, all mature nonflat 5-session moves")
    checked_write(DESIGN,design)
    cube,prices=price_data(sessions,symbols,inputs["files"])
    days=panel_for_members(cube,sessions,cohorts)
    del cube
    pos={s:i for i,s in enumerate(sessions)}
    labels={s:label_masks(prices,pos[s],cohorts[s]) for s in test}
    by_date={d.origin:d for d in days}
    out={}
    for name in specs:
        folder=WORK/name;folder.mkdir(exist_ok=True)
        finished=folder/"results.json"
        if finished.exists() or verify_only:
            res=verify(name,folder,splits,labels,sessions,len(symbols))
            if finished.exists() and read(finished)!=res:
                raise ValueError("Annual holdings replay changed")
            out[name]=res
            continue
        model=(NeuralBreadthStudy if name==NEURAL else CalendarBreadthStudy)(days,sessions,len(symbols))
        for i,(year,chunk) in enumerate(splits):
            file=folder/(chunk[0]+".calls.json")
            if file.exists():
                continue
            if time.time()>deadline-40:
                break
            state(state="training",model=name,completedBlocks=i,totalBlocks=len(splits),origin=chunk[0])
            parent=model.fit_outer(days,chunk[0],None)
            base,through,majority=parent[0],parent[-2],parent[-1]
            if through>=chunk[0]:
                raise ValueError("Model used unsettled training outcomes")
            rows=[]
            for s in chunk:
                if name==DAILY and time.time()>deadline-30:
                    break
                d=by_date[s]
                if name==DAILY:
                    from workstation_crossmarket_study import pack_mask
                    from workstation_direction_study import nonflat
                    current=parent if s==chunk[0] else model.fit_outer(days,s,None)
                    predicted=model.components(current[0],d)[:,-1]
                    frozen=model.components(base,d)[:,-1]
                    if not np.isfinite(predicted).all() or not np.isfinite(frozen).all():
                        raise ValueError("Nonfinite dynamic forecast")
                    ok=nonflat(d);ids=d.indices[ok];actual=d.outcome[ok]>0
                    row=dict(origin=s,due=d.due,trained=current[-2],eligible=pack_mask(len(symbols),ids),
                             actualUp=pack_mask(len(symbols),ids[actual]),upCalls={
                                 "rank_control":pack_mask(len(symbols),ids[frozen[ok]>=.5]),
                                 "ensemble":pack_mask(len(symbols),ids[predicted[ok]>=.5])})
                else:
                    row,_=score_day(d,base,model,len(symbols),majority)
                    row["trained"]=through
                rows.append(row)
            if len(rows)!=len(chunk):
                break
            checked_write(file,dict(design=sha(DESIGN),model=name,days=rows))
            print(name,chunk[-1],i+1,"/",len(splits),flush=True)
        del model
        res=verify(name,folder,splits,labels,sessions,len(symbols))
        out[name]=res
        if res["completeDates"]==len(test):
            checked_write(finished,res)
        else:
            state(state="time_limit",model=name,scores=out)
            return out
    if not verify_only:
        checked_write(WORK/"results.json",out)
        state(state="complete",scores=out)
    return out


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--until",required=True,type=float)
    parser.add_argument("--verify",action="store_true")
    args=parser.parse_args()
    try:
        print(run(args.until,args.verify))
    except Exception as exc:
        if not args.verify and WORK.exists():
            state(state="failed",error=type(exc).__name__)
        raise
