"""Freeze live five-session model calls and settle them against checked closing releases."""
import json
import hashlib
import math
import os
import re
import uuid
from datetime import datetime, timedelta, timezone

import numpy as np
from workstation_data import PRIVATE, RELEASES
from workstation_forecasts import REGIME_VERSION, DISTRIBUTION_VERSION, FUND_VERSION, HIT_VERSION, EXPOSURE_VERSION, FILING_VERSION, TRANSITION_VERSION, PATH_VERSION, FUTURES_VERSION
from workstation_forecasts import RANK_VERSION,TREND_VERSION,BOOST_VERSION,VOTE_VERSION,CALENDAR_VERSION,doubled_ranks,ranking_auc
from workstation_forecasts import ADAPTIVE_VERSION, CROSS_VERSION, DIRECTION_VERSION, FLOW_VERSION, LGB_VERSION, MARGIN_VERSION, ONLINE_VERSION, PEER_VERSION, SEQUENCE_VERSION, STOCK_MARGIN_VERSION, load_tree_fit, price_features

FOLDER = PRIVATE / "model-audits"
CHINA = timezone(timedelta(hours=8))
CROSS_STUDIES = (CROSS_VERSION,MARGIN_VERSION,STOCK_MARGIN_VERSION,ADAPTIVE_VERSION)
EXPANDED_STUDIES = (*CROSS_STUDIES,PEER_VERSION,FLOW_VERSION,ONLINE_VERSION,SEQUENCE_VERSION)
MACRO_STUDIES = (REGIME_VERSION,DISTRIBUTION_VERSION,FUND_VERSION,HIT_VERSION,EXPOSURE_VERSION)
TRACKED_STUDIES = (*EXPANDED_STUDIES,*MACRO_STUDIES,FILING_VERSION,TRANSITION_VERSION,PATH_VERSION,FUTURES_VERSION,RANK_VERSION,CALENDAR_VERSION,TREND_VERSION,BOOST_VERSION,VOTE_VERSION)
SHADOW_STUDIES = ("peer-disclosure-bag-v1","neural-breadth-shrink-v1","stable-peer-disclosure-v2")


def read(path):
    return json.loads(path.read_bytes())


def verified_close(stock, market):
    day = market["dataThrough"]
    quality = stock.get("data", {})
    check = stock.get("source", {}).get("closingCheck", {})
    price = stock.get("price")
    return (stock.get("generatedAt") == market["generatedAt"] and stock.get("dataThrough") == day
            and quality.get("dataThrough") == day and quality.get("state") == "ok"
            and quality.get("priceBasis") == "judgment_day_raw"
            and check.get("date") == day and check.get("state") == "match"
            and type(price) in (int, float) and math.isfinite(price) and price > 0)


def create_once(path, document):
    # Keep the temporary basename short on Windows, including for SHA-keyed receipts.
    tmp = path.with_name(uuid.uuid4().hex + ".tmp")
    try:
        with tmp.open("x", encoding="utf8") as output:
            json.dump(document, output, allow_nan=False, separators=(",", ":"))
            output.flush()
            os.fsync(output.fileno())
        try:
            if os.name=="nt":
                os.rename(tmp,path)  # A Windows rename cannot replace an existing forecast.
            else:
                os.link(tmp,path)
        except FileExistsError:
            pass
    finally:
        tmp.unlink(missing_ok=True)


def freeze(data, status, today, sessions):
    i = sessions.index(today)
    if i < 20 or i+5 >= len(sessions):
        return
    path = FOLDER / f"forward-five-v2-{today}.json"
    deadline = datetime.fromisoformat(sessions[i+1]+"T09:15:00+08:00")
    if path.exists() or datetime.now(CHINA) >= deadline:
        return
    fit = load_tree_fit(status)
    if fit is None:
        return
    model, direction, weight = fit
    market = read(data/"market.json")
    if market["generatedAt"] != status["generatedAt"] or market["dataThrough"] != today:
        raise ValueError("Forward snapshot differs from fitted model")
    names, windows = [], []
    for stock in market["stocks"]:
        if not verified_close(stock, market):
            continue
        s = stock["symbol"]
        detail = read(data/"stocks"/(s+".json"))
        bars = detail["history"][-21:]
        if (detail["symbol"]!=s or detail["generatedAt"]!=market["generatedAt"] or
            [r["date"] for r in bars]!=sessions[i-20:i+1] or not all(r.get("complete") and not r.get("missingSession")
            and np.isfinite(r["close"]) and r["close"]>0 for r in bars) or abs(bars[-1]["close"]-stock["price"])>.005):
            continue
        names.append(s)
        windows.append([r["close"] for r in bars])
    if not names:
        raise ValueError("No verified forward forecast origins")
    x = price_features(windows)
    values, scores = model.predict(x,num_threads=4)*weight, direction.predict(x,num_threads=4)
    if not np.isfinite(values).all() or not np.isfinite(scores).all():
        raise ValueError("Invalid forward predictions")
    created = datetime.now(CHINA)
    if created >= deadline or created < datetime.fromisoformat(today+"T15:05:00+08:00"):
        return
    create_once(path,{"version":LGB_VERSION,"asOf":created.isoformat(),"marketGeneratedAt":market["generatedAt"],
        "origin":today,"due":sessions[i+5],"stocks":len(names),"predictions":[
            {"symbol":s,"close":w[-1],"return":float(v),"direction":int(np.sign(p-.5))}
            for s,w,v,p in zip(names,windows,values,scores,strict=True)]})


def settlement_origins(data,market,origin):
    sessions=read(data/"calendar.json")["sessions"]
    i=sessions.index(origin)
    dates=sessions[i:i+6]
    if len(dates)!=6 or dates[-1]!=market["dataThrough"]:
        raise ValueError("Settlement must span five exchange sessions")
    result={}
    for stock in market["stocks"]:
        if not verified_close(stock,market):
            continue
        symbol=stock["symbol"]
        if not re.fullmatch(r"\d{6}\.(SS|SZ)",symbol):
            raise ValueError("Unexpected settlement symbol")
        detail=read(data/"stocks"/(symbol+".json"))
        if (detail.get("symbol")!=symbol or detail.get("generatedAt")!=market["generatedAt"] or
                detail.get("dataThrough")!=dates[-1]):
            raise ValueError("Settlement detail batch differs from market")
        bars=[r for r in detail["history"] if origin<=r["date"]<=dates[-1]]
        if [r["date"] for r in bars]!=dates:
            continue
        if any(not r.get("complete") or r.get("missingSession") or type(r.get("close")) not in (float,int)
               or not math.isfinite(r["close"]) or r["close"]<=0 for r in bars):
            continue
        if abs(bars[-1]["close"]-stock["price"])<=.005:
            result[symbol]=bars[0]["close"]
    return result


def settle(frozen, market, checked_origins):
    if market["dataThrough"] != frozen["due"]:
        raise ValueError("Mismatched settlement date")
    by_symbol = {r["symbol"]:r for r in market["stocks"]}
    rows = []
    for pred in frozen["predictions"]:
        stock = by_symbol.get(pred["symbol"])
        if not stock or not verified_close(stock, market):
            continue
        verified_origin=checked_origins.get(pred["symbol"])
        if verified_origin is None or abs(pred["close"]-verified_origin)>.005:
            continue
        q = stock["data"]
        if (not isinstance(q.get("historyStart"), str) or q["historyStart"] > frozen["origin"]
            or not isinstance(q.get("corporateActions"), list)
            or any(not isinstance(a, dict) or not isinstance(a.get("date"), str)
                   or frozen["origin"] < a["date"] <= frozen["due"] for a in q["corporateActions"])):
            continue
        actual = stock["price"]/pred["close"]-1
        rows.append({**pred,"actual":actual})
    nonflat = [r for r in rows if r["actual"]!=0]
    mae = [abs(r["actual"]-r["return"]) for r in rows if "return" in r]
    ranking={}
    if frozen["version"] in (RANK_VERSION,BOOST_VERSION):
        up=np.array([r["actual"]>0 for r in nonflat])
        ranking={"ranking":{name:ranking_auc(doubled_ranks([r[key] for r in nonflat]),up)
                             for name,key in (("primary","rankScore"),("control","controlScore"))}}
    return {"origin":frozen["origin"],"due":frozen["due"],"modelVersion":frozen["version"],"batch":market["generatedAt"],
        "scored":len(rows),"unscored":len(frozen["predictions"])-len(rows),"nonflat":len(nonflat),
        "hits":sum(int(np.sign(r["actual"])==r["direction"]) for r in nonflat),
        "maePp":float(np.mean(mae)*100) if mae else None,
        "fixedHits":sum(int(np.sign(r["actual"])==r["fixedDirection"]) for r in nonflat if "fixedDirection" in r),
        "benchmarkHits":sum(int(np.sign(r["actual"])==frozen["benchmark"]) for r in nonflat) if frozen.get("benchmark") in (-1,1) else None,
        "rows":rows,**ranking}


def freeze_direction(report, status, sessions, now):
    today = status["dataThrough"]
    i = sessions.index(today)
    version=report["version"]
    if (version not in (DIRECTION_VERSION,*TRACKED_STUDIES,*SHADOW_STUDIES) or report["origin"]!=today or report["batch"]!=status["generatedAt"]
        or status.get("closingCheck",{}).get("date")!=today or i+5>=len(sessions)):
        return
    close = datetime.fromisoformat(today+"T15:05:00+08:00")
    cutoff = datetime.fromisoformat(sessions[i+1]+"T09:15:00+08:00")
    if not close<=datetime.fromisoformat(report["created"])<=now<cutoff:
        return
    if version in (RANK_VERSION,BOOST_VERSION):
        for row in report["predictions"]:
            if (any(not isinstance(row.get(k),(int,float)) or not 0<=row[k]<=1 for k in ("rankScore","controlScore"))
                    or row["direction"]!=(1 if row["rankScore"]>=.5 else -1)):
                raise ValueError("Forward ordering evidence differs from the stock direction")
    provenance={}
    if version in SHADOW_STUDIES:
        through=report.get("fitThrough")
        if not isinstance(through,str) or through not in sessions or through>=today:
            raise ValueError("A shadow forecast must specify its last fully matured training date")
        control=RANK_VERSION if version==SHADOW_STUDIES[1] else CALENDAR_VERSION
        control_path=FOLDER/f"forward-{control}-{today}.json"
        raw=control_path.read_bytes()
        parent=json.loads(raw)
        if (parent["origin"]!=today or parent["marketGeneratedAt"]!=report["batch"] or
            [(r["symbol"],r["close"]) for r in parent["predictions"]]!=[(r["symbol"],r["close"]) for r in report["predictions"]]):
            raise ValueError("Research forecast and sealed control use different market observations")
        provenance=dict(fitThrough=through,controlVersion=control,controlSha256=hashlib.sha256(raw).hexdigest())
    create_once(FOLDER/f"forward-{version}-{today}.json",
                {"version":version,"origin":today,"due":sessions[i+5],"asOf":now.isoformat(),
                 "marketGeneratedAt":report["batch"],"stocks":len(report["predictions"]),
                 "benchmark":report["benchmark"],"predictions":report["predictions"],**provenance})


def update_forward(data):
    status = read(data/"status.json")
    today = status["dataThrough"]
    freeze(data,status,today,read(data/"calendar.json")["sessions"])
    spans={}
    for version in ("five-v2",DIRECTION_VERSION,*TRACKED_STUDIES,*SHADOW_STUDIES):
        settle_pending(data,today,version,spans)
    compare_settled_studies()
    compare_settled_studies(EXPANDED_STUDIES,"paired-expanded-five-")
    compare_settled_studies((CROSS_VERSION,*MACRO_STUDIES),"paired-macro-five-")
    compare_settled_studies((EXPOSURE_VERSION,FILING_VERSION),"paired-filing-five-")
    compare_settled_studies((EXPOSURE_VERSION,FILING_VERSION,TRANSITION_VERSION),"paired-transition-five-")
    compare_settled_studies((TRANSITION_VERSION,PATH_VERSION),"paired-path-five-")
    compare_settled_studies((PATH_VERSION,FUTURES_VERSION),"paired-if-five-")
    compare_settled_studies((TRANSITION_VERSION,RANK_VERSION),"paired-rank-five-")
    compare_settled_studies((RANK_VERSION,VOTE_VERSION),"paired-vote-five-")
    compare_settled_studies((RANK_VERSION,CALENDAR_VERSION),"paired-calendar-five-")
    compare_settled_studies((CALENDAR_VERSION,SHADOW_STUDIES[0]),"paired-disclosure-five-")
    compare_settled_studies((RANK_VERSION,SHADOW_STUDIES[1]),"paired-neural-five-")
    compare_settled_studies((CALENDAR_VERSION,SHADOW_STUDIES[2]),"paired-stable-peer-five-")
    compare_settled_studies((RANK_VERSION,BOOST_VERSION),"paired-boost-five-")
    compare_settled_studies((RANK_VERSION,BOOST_VERSION,VOTE_VERSION),"paired-learned-five-")
    compare_settled_studies((RANK_VERSION,TREND_VERSION),"paired-trend-five-")


def paired_counts(reports):
    origin,due=reports[0]["origin"],reports[0]["due"]
    if any(r["origin"]!=origin or r["due"]!=due for r in reports):
        raise ValueError("Cannot pair different forecast horizons")
    rows=[{p["symbol"]:p for p in r["rows"]} for r in reports]
    if any(len(group)!=len(r["rows"]) for group,r in zip(rows,reports,strict=True)):
        raise ValueError("Duplicate symbol in prospective score")
    common=set.intersection(*(set(group) for group in rows))
    methods={r["modelVersion"]:dict(hits=0,upCalls=0,upHits=0) for r in reports}
    n=up=flat=diff=0
    for symbol in common:
        first=rows[0][symbol]
        if any(group[symbol]["close"]!=first["close"] or group[symbol]["actual"]!=first["actual"] for group in rows[1:]):
            diff+=1
            continue
        if first["actual"]==0:
            flat+=1
            continue
        n+=1
        actual=first["actual"]>0
        up+=int(actual)
        for group,r in zip(rows,reports,strict=True):
            pred=group[symbol]["direction"]
            m=methods[r["modelVersion"]]
            m["hits"]+=int(pred==(1 if actual else -1))
            m["upCalls"]+=int(pred==1)
            m["upHits"]+=int(pred==1 and actual)
    return dict(origin=origin,due=due,rows=n,up=up,flat=flat,priceMismatches=diff,methods=methods)


def compare_settled_studies(versions=CROSS_STUDIES, output_prefix="paired-five-"):
    prefix="forward-"+versions[0]+"-"
    for first in FOLDER.glob(prefix+"????-??-??.scored.json"):
        origin=first.name[len(prefix):len(prefix)+10]
        output=FOLDER/(output_prefix+origin+".json")
        files=[FOLDER/f"forward-{v}-{origin}.scored.json" for v in versions]
        if output.exists() or not all(p.is_file() for p in files):
            continue
        reports=[read(path) for path in files]
        if [r["modelVersion"] for r in reports]!=list(versions):
            raise ValueError("Unexpected study in forward comparison")
        result=paired_counts(reports)
        names=set()
        for version in versions:
            ledger=read(FOLDER/f"forward-{version}-{origin}.json")
            names.update(r["symbol"] for r in ledger["predictions"])
        result["unpaired"]=len(names)-result["rows"]-result["flat"]
        create_once(output,result)


def settle_pending(data,today,version,spans):
    for file in sorted(FOLDER.glob(f"forward-{version}-????-??-??.json")):
        output = file.with_suffix(".scored.json")
        if output.exists():
            continue
        frozen = read(file)
        if frozen["due"] > today:
            continue
        if frozen["due"] == today:
            candidates = [data]
        else:
            candidates = [r/"data" for r in sorted(RELEASES.iterdir(),reverse=True)
                          if (r/"data/status.json").is_file()]
        for candidate in candidates:
            st = read(candidate/"status.json")
            if st.get("closingCheck",{}).get("date")!=frozen["due"] or st.get("dataThrough")!=frozen["due"]:
                continue
            market = read(candidate/"market.json")
            if st["generatedAt"] == market["generatedAt"]:
                key=(candidate,market["generatedAt"],frozen["origin"])
                if key not in spans:
                    spans[key]=settlement_origins(candidate,market,frozen["origin"])
                create_once(output,settle(frozen,market,spans[key]))
                break
