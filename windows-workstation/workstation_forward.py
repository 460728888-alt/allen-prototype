"""Freeze live five-session model calls and settle them against checked closing releases."""
import json
import math
import os
import uuid
from datetime import datetime, timedelta, timezone

import numpy as np
from workstation_data import PRIVATE, RELEASES
from workstation_forecasts import ADAPTIVE_VERSION, CROSS_VERSION, DIRECTION_VERSION, LGB_VERSION, MARGIN_VERSION, STOCK_MARGIN_VERSION, load_tree_fit, price_features

FOLDER = PRIVATE / "model-audits"
CHINA = timezone(timedelta(hours=8))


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
    tmp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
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


def settle(frozen, market):
    if market["dataThrough"] != frozen["due"]:
        raise ValueError("Mismatched settlement date")
    by_symbol = {r["symbol"]:r for r in market["stocks"]}
    rows = []
    for pred in frozen["predictions"]:
        stock = by_symbol.get(pred["symbol"])
        if not stock or not verified_close(stock, market):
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
    return {"origin":frozen["origin"],"due":frozen["due"],"modelVersion":frozen["version"],"batch":market["generatedAt"],
        "scored":len(rows),"unscored":len(frozen["predictions"])-len(rows),"nonflat":len(nonflat),
        "hits":sum(int(np.sign(r["actual"])==r["direction"]) for r in nonflat),
        "maePp":float(np.mean(mae)*100) if mae else None,
        "fixedHits":sum(int(np.sign(r["actual"])==r["fixedDirection"]) for r in nonflat if "fixedDirection" in r),
        "benchmarkHits":sum(int(np.sign(r["actual"])==frozen["benchmark"]) for r in nonflat) if frozen.get("benchmark") in (-1,1) else None,
        "rows":rows}


def freeze_direction(report, status, sessions, now):
    today = status["dataThrough"]
    i = sessions.index(today)
    version=report["version"]
    if (version not in (DIRECTION_VERSION,CROSS_VERSION,MARGIN_VERSION,STOCK_MARGIN_VERSION,ADAPTIVE_VERSION) or report["origin"]!=today or report["batch"]!=status["generatedAt"]
        or status.get("closingCheck",{}).get("date")!=today or i+5>=len(sessions)):
        return
    close = datetime.fromisoformat(today+"T15:05:00+08:00")
    cutoff = datetime.fromisoformat(sessions[i+1]+"T09:15:00+08:00")
    if not close<=datetime.fromisoformat(report["created"])<=now<cutoff:
        return
    create_once(FOLDER/f"forward-{version}-{today}.json",
                {"version":version,"origin":today,"due":sessions[i+5],"asOf":now.isoformat(),
                 "marketGeneratedAt":report["batch"],"stocks":len(report["predictions"]),
                 "benchmark":report["benchmark"],"predictions":report["predictions"]})


def update_forward(data):
    status = read(data/"status.json")
    today = status["dataThrough"]
    freeze(data,status,today,read(data/"calendar.json")["sessions"])
    settle_pending(data,today,"five-v2")
    settle_pending(data,today,DIRECTION_VERSION)
    settle_pending(data,today,CROSS_VERSION)
    settle_pending(data,today,MARGIN_VERSION)
    settle_pending(data,today,STOCK_MARGIN_VERSION)
    settle_pending(data,today,ADAPTIVE_VERSION)


def settle_pending(data,today,version):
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
                create_once(output,settle(frozen,market))
                break
