"""Five-session, full-coverage direction study using only features known at each origin."""
import gzip
import json
import warnings
from dataclasses import dataclass
from datetime import datetime

import lightgbm as lgb
import numpy as np
from scipy.stats import rankdata

from workstation_data import PRIVATE, active_site
from workstation_direction_history import CACHE, PERIOD, archive, ensure_history
from workstation_forecasts import DIRECTION_VERSION as VERSION, FEATURES, direction_path, price_features
from workstation_forward import CHINA, FOLDER, create_once, read, verified_close

FIELDS = ("close", "open", "high", "low", "volume")
STOCK_FEATURES = (*FEATURES,"intraday","gap","range","close_location","relative_volume",
                  "week_volume","rank_return_5","rank_return_20","rank_volatility","rank_volume")
MARKET_FEATURES = ("median_1","median_5","median_20","up_1","up_5","up_20",
                   "dispersion_5","median_volatility","median_range","median_volume")
TREE_PARAMS = dict(objective="regression",num_leaves=15,min_data_in_leaf=800,learning_rate=.045,
                   deterministic=True,force_col_wise=True,num_threads=4,verbosity=-1,seed=42)


@dataclass
class Day:
    origin: str
    due: str | None
    indices: np.ndarray
    equity: np.ndarray
    market: np.ndarray
    outcome: np.ndarray
    closes: np.ndarray


def one_day(past, future, indices, origin, due):
    # past is 21 dates x symbols x OHLCV, future has only the five evaluation closes.
    valid = np.isfinite(past[:,:,0]).all(axis=0) & (past[:,:,0]>0).all(axis=0)
    if not valid.any():
        return None
    bars = past[:,valid]
    closes, opens, highs, lows, volume = np.moveaxis(bars,2,0)
    c = closes[-1]
    base = price_features(closes.T)
    with np.errstate(invalid="ignore",divide="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore",RuntimeWarning)
        vol = np.where(volume>0,volume,np.nan)
        relvol = vol[-1]/np.nanmedian(vol[:-1],axis=0)
        weekvol = np.nanmean(vol[-5:],axis=0)/np.nanmean(vol[:-5],axis=0)
        spread = highs[-1]-lows[-1]
        intraday = c/opens[-1]-1
        gap = opens[-1]/closes[-2]-1
        candle = np.divide(c-lows[-1],spread,out=np.full(len(c),.5),where=spread!=0)
        raw = np.column_stack((base,intraday,gap,spread/c,candle,relvol,weekvol))
        raw[~np.isfinite(raw)] = np.nan
        ranks = []
        for col in (1,2,3,12):
            values = raw[:,col]
            count = np.isfinite(values).sum()
            ranks.append((rankdata(values,nan_policy="omit")-.5)/max(1,count))
        equity = np.column_stack((raw,*ranks)).astype("float32")
        market = np.array([*np.median(base[:,:3],axis=0), *np.mean(base[:,:3]>0,axis=0),
                           np.quantile(base[:,1],.75)-np.quantile(base[:,1],.25),
                           np.median(base[:,3]),np.nanmedian(raw[:,10]),np.nanmedian(raw[:,12])])
    outcome = np.full(len(c),np.nan)
    if future is not None:
        f = future[:,valid]
        ok = (np.isfinite(f)&(f>0)).all(axis=0)
        outcome[ok] = f[-1,ok]/c[ok]-1
    return Day(origin,due,indices[valid],equity,market,outcome,c)


def local_bars(data, symbol, market):
    detail = read(data/"stocks"/(symbol+".json"))
    if (detail.get("symbol")!=symbol or detail.get("generatedAt")!=market["generatedAt"]
        or detail.get("dataThrough")!=market["dataThrough"] or detail["data"]["state"]!="ok"):
        raise ValueError("Local detail mismatch")
    for row in detail["history"]:
        if row.get("complete") and not row.get("missingSession"):
            yield row["date"],[row.get(k) for k in FIELDS]


def archived_bars(symbol, folder=CACHE, period=PERIOD):
    path = archive(symbol,folder)
    if not path.is_file():
        return
    with gzip.open(path,"rt",encoding="utf8") as stream:
        chart = json.load(stream)["chart"]
    if chart["meta"]["symbol"] != symbol:
        raise ValueError("Wrong symbol in source archive")
    q = chart["indicators"]["quote"][0]
    adj = chart["indicators"]["adjclose"][0]["adjclose"]
    for i,t in enumerate(chart["timestamp"]):
        day = datetime.fromtimestamp(t,CHINA).date().isoformat()
        close = q["close"][i]
        if not close or not adj[i] or not period[0]<=day<period[1]:
            continue
        factor = adj[i]/close
        prices = [q[k][i]*factor if q[k][i] is not None else None for k in ("open","high","low")]
        yield day,[adj[i],*prices,q["volume"][i]]


def panel(dates, symbols, loader):
    positions = {d:i for i,d in enumerate(dates)}
    cube = np.full((len(dates),len(symbols),len(FIELDS)),np.nan)
    for j,s in enumerate(symbols):
        seen = set()
        for day,row in loader(s):
            if day not in positions:
                continue
            if day in seen:
                raise ValueError("Duplicate daily candle for "+s)
            seen.add(day)
            cube[positions[day],j] = row
    indices = np.arange(len(symbols))
    result = []
    for i in range(20,len(dates)):
        due = i+5 if i+5<len(dates) else None
        record = one_day(cube[i-20:i+1],cube[i+1:due+1,:,0] if due else None,
                         indices,dates[i],dates[due] if due else None)
        if record is not None:
            result.append(record)
    return result


def nonflat(day):
    return np.isfinite(day.outcome) & (day.outcome!=0)


def fit(days, cutoff, after_close=False):
    history = [d for d in days if d.due and (d.due<cutoff or after_close and d.due==cutoff)
               and nonflat(d).sum()>=20]
    if len(history)<60:
        raise ValueError("Too few matured training dates")
    market = np.stack([d.market for d in history])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore",RuntimeWarning)
        med = np.nanmedian(market,axis=0)
    med = np.nan_to_num(med)
    market = np.where(np.isfinite(market),market,med)
    scale = np.maximum(market.std(axis=0),1e-5)
    z = np.clip((market-med)/scale,-4,4)
    up = [(d.outcome[nonflat(d)]>0).astype(float) for d in history]
    shares = np.array([x.mean() for x in up])
    zmean = z.mean(axis=0)
    z -= zmean
    # Ten daily market features have hundreds of distinct dates, not hundreds of thousands.
    beta = np.linalg.solve(z.T@z+len(z)*.35*np.eye(z.shape[1]),z.T@(shares-shares.mean()))
    x = np.concatenate([d.equity[nonflat(d)] for d in history])
    residual = np.concatenate([v-p for v,p in zip(up,shares,strict=True)])
    tree = lgb.train(TREE_PARAMS,lgb.Dataset(x,label=residual,feature_name=list(STOCK_FEATURES)),num_boost_round=100)
    majority = 1 if sum(v.sum() for v in up)>=len(residual)/2 else -1
    return tree,(med,scale,zmean,beta,shares.mean()),majority,len(history),max(d.due for d in history)


def breadth_score(model, day):
    med,scale,zmean,beta,intercept = model[1]
    market = np.where(np.isfinite(day.market),day.market,med)
    return np.clip(intercept + (np.clip((market-med)/scale,-4,4)-zmean)@beta,.1,.9)


def calibration_errors(model, history):
    return [(d.due,(d.outcome[v]>0).mean()-breadth_score(model,d)) for d in history
            if d.due and (v:=nonflat(d)).sum()>=20]


def recent_bias(errors, origin):
    # A five-day target must already have closed before this forecast's date.
    observed = [value for due,value in errors if due<origin][-60:]
    if len(observed)<20:
        return 0.
    weights = np.exp2((np.arange(len(observed)) - len(observed)+1)/20.)
    return np.average(observed,weights=weights)


def predict(model, day, errors):
    breadth = breadth_score(model,day)
    relative = model[0].predict(day.equity,num_threads=4)
    relative -= relative.mean()
    fixed = breadth + relative
    adjusted = np.clip(breadth+recent_bias(errors,day.origin),.1,.9)+relative
    if not np.isfinite(adjusted).all():
        raise ValueError("Invalid direction score")
    return np.where(adjusted>=.5,1,-1),np.where(fixed>=.5,1,-1)


def evaluate(model, days, history):
    rows = []
    errors = calibration_errors(model,history)
    for d in days:
        valid = nonflat(d)
        adjusted, fixed = predict(model,d,errors)
        calls = adjusted[valid]
        truth = np.sign(d.outcome[valid])
        rows.append(dict(origin=d.origin,rows=len(truth),hits=int((calls==truth).sum()),
                         fixedHits=int((fixed[valid]==truth).sum()),majorityHits=int((truth==model[2]).sum()),up=int((truth>0).sum()),
                         upHits=int(((calls==1)&(truth==1)).sum()),upCalls=int((calls==1).sum())))
    return dict(start=days[0].origin,end=days[-1].origin,latestTrainOutcome=model[4],
                trainDates=model[3],days=rows,**totals(rows))


def totals(records):
    return {k:sum(r[k] for r in records) for k in ("rows","hits","fixedHits","majorityHits","up","upHits","upCalls")}


def check_matched_rows(path, folds, local, symbols):
    reference = read(path)
    lookup = {d.origin:d for d in local}
    expected = {}
    for f in folds:
        for day in f["days"]:
            d = lookup[day["origin"]]
            expected[d.origin] = {symbols[i]:int(np.sign(y)) for i,y in zip(d.indices,d.outcome,strict=True) if np.isfinite(y)}
    for p in reference["predictions"]:
        if expected[p["origin"]].pop(p["symbol"]) != np.sign(p["actual_return"]):
            raise ValueError("Reference outcome sign differs")
    if any(expected.values()):
        raise ValueError("Reference panel omitted held-out rows")


def run(data):
    status, market = read(data/"status.json"), read(data/"market.json")
    if market["generatedAt"]!=status["generatedAt"] or market["dataThrough"]!=status["dataThrough"]:
        raise ValueError("Mixed release")
    today = market["dataThrough"]
    output = direction_path(market["generatedAt"])
    if output.exists():
        return read(output)
    reference = next((f for f in sorted(FOLDER.glob("lightgbm-*Z.summary.json"),reverse=True)
                      if (r:=read(f)).get("market_generated_at")==market["generatedAt"]
                      and r.get("method_version")=="return-median-direction-v2"),None)
    if not reference:
        raise ValueError("Missing matching baseline report")
    symbols = sorted({s["symbol"] for s in market["stocks"] if s["data"]["state"]=="ok"})
    count = ensure_history(symbols)
    sessions = read(data/"calendar.json")["sessions"]
    if sessions!=sorted(set(sessions)) or today not in sessions or count<len(symbols)*.85:
        raise ValueError("Insufficient calendar or source archive coverage")
    early = panel([d for d in sessions if PERIOD[0]<=d<PERIOD[1]],symbols,archived_bars)
    local = panel([d for d in sessions if d<=today],symbols,lambda s:local_bars(data,s,market))
    history = [d for d in early if d.due and d.due<local[0].origin] + local
    if not history or local[-1].origin!=today:
        raise ValueError("Missing current features")
    old_test = [d for d in early if "2025-07-01"<=d.origin<="2025-10-31" and d.due]
    external = evaluate(fit(early,old_test[0].origin),old_test,early)
    winter = [d for d in early if "2025-01-01"<=d.origin<="2025-03-31" and d.due]
    winter_test = evaluate(fit(early,winter[0].origin),winter,early)
    base = read(reference)
    folds = []
    for f in base["folds"]:
        test = [d for d in local if f["test_from"]<=d.origin<=f["test_through"]]
        folds.append(evaluate(fit(history,f["test_from"]),test,history))
    check_matched_rows(reference.with_name(reference.name.replace(".summary.json",".json")),folds,local,symbols)
    scores = totals(folds)
    if scores["rows"]!=base["direction_rows"]:
        raise ValueError("Nonflat denominator mismatch")
    final = fit(history,today,after_close=True)
    current = local[-1]
    directions,fixed = predict(final,current,calibration_errors(final,history))
    verified = {r["symbol"]:r["price"] for r in market["stocks"] if verified_close(r,market)}
    predictions = [dict(symbol=symbols[i],direction=int(v),fixedDirection=int(old),close=float(verified[symbols[i]]))
                   for i,v,old,c in zip(current.indices,directions,fixed,current.closes,strict=True)
                   if symbols[i] in verified and abs(c-verified[symbols[i]])<=.005]
    if not predictions:
        raise ValueError("No verified live origins")
    document = dict(version=VERSION,origin=today,batch=market["generatedAt"],created=datetime.now(CHINA).isoformat(),
                    requested=len(symbols),archived=count,archiveTest=external,winterTest=winter_test,folds=folds,matched=scores,
                    v2Hits=base["direction_hits"],v2MajorityHits=base["majority_direction_hits"],
                    reference=reference.name,fitThrough=final[4],benchmark=final[2],predictions=predictions)
    create_once(output,document)
    return read(output)


if __name__=="__main__":
    report=run(active_site()/"data")
    print(json.dumps({k:report[k] for k in ("origin","requested","archived","matched","v2Hits","v2MajorityHits")}))
    print("Earlier archive period:",report["archiveTest"]["hits"],"/",report["archiveTest"]["rows"])
