"""Reproduce independent date and equity challenges from pinned daily close tapes."""
import argparse
import base64
from functools import partial
from pathlib import Path

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy, PROTOCOL
from workstation_crossmarket_study import evaluate, metric, pack_mask, rolling_period, total
from workstation_data import PRIVATE, RELEASES, active_site
from workstation_direction_history import LONG_CACHE, LONG_PERIOD, archive
from workstation_direction_study import archived_bars, local_bars, nonflat, panel
from workstation_early_history import FOLDER as EARLY, INDICES, PERIOD as EARLY_PERIOD, prepare as early_inputs, sha
from workstation_early_study import close_tape, verify
from workstation_forecasts import CALENDAR_VERSION, CROSS_VERSION, RANK_VERSION, direction_path
from workstation_forward import FOLDER, create_once, read
from workstation_market_factors import MAINLAND, observed_sessions, snapshot
from workstation_transfer_universe import PERIOD, PRICES, RECEIPT, REGISTER, prepare


def checked_write(path, document):
    create_once(path, document)
    if read(path) != document:
        raise ValueError("Replay mismatch for " + path.name)


def baseline_data():
    plan = read(REGISTER)
    batch = plan["batch"]
    data = active_site() / "data"
    if read(data / "status.json")["generatedAt"] != batch:
        candidates = [p.parent for p in RELEASES.glob("*/data/status.json") if read(p)["generatedAt"] == batch]
        if len(candidates) != 1:
            raise ValueError("Cannot locate the pinned market release")
        data, = candidates
    model = direction_path(batch, CALENDAR_VERSION).with_suffix(".protocol.json")
    control = direction_path(batch, RANK_VERSION).with_suffix(".calls.json")
    if sha(model) != plan["modelProtocolSha256"] or sha(control) != plan["controlCallsSha256"]:
        raise ValueError("Registered model changed")
    proof = read(model)
    for key, script in (("sourceSha256","calendar_breadth"), ("rankSha256","relative_rank"), ("controlSha256","transition_study")):
        if sha(Path(__file__).with_name("workstation_"+script+".py")) != proof[key]:
            raise ValueError("Model implementation changed after registration")
    market = read(data / "market.json")
    today = market["dataThrough"]
    symbols = read(control)["symbols"]
    price_seal=read(direction_path(batch,RANK_VERSION).with_suffix(".sources.json"))
    details=price_seal["stockDetails"]
    if (price_seal["batch"]!=batch or price_seal["callsSha256"]!=plan["controlCallsSha256"]
            or set(details)!=set(symbols) or any(sha(data/"stocks"/(s+".json"))!=h for s,h in details.items())):
        raise ValueError("Local stock details differ from the archived control")
    source = direction_path(batch, CROSS_VERSION).with_suffix(".sources.json")
    seal = read(source)
    for p,h in ([(PRIVATE / f,h) for f,h in seal["archives"].items()] +
                [(data / (key+".json"),h) for key,h in seal["local"].items()]):
        if sha(p) != h:
            raise ValueError("Reference input changed: "+p.name)
    calendar = read(data/"calendar.json")["sessions"]
    old,_ = observed_sessions({n:snapshot(n,today) for n in MAINLAND},calendar,today)
    sessions = old + [s for s in calendar if old[-1]<s<=today]
    return plan, symbols, data, market, sessions, sha(source)


def historical():
    plan, symbols, _, _, sessions, source = baseline_data()
    start,end = PROTOCOL["newHistoricalWindows"][0]
    early_receipt, inputs = early_inputs(symbols)
    warm_dates = sorted({d for s in INDICES for d,_ in archived_bars(s,EARLY/"indices",EARLY_PERIOD)})
    dates = [s for s in sessions if s<"2013-10-01"]
    reference = read(direction_path(plan["batch"], RANK_VERSION))
    expected = [s for s in dates if start<=s<=end]
    if set(expected) & {d["origin"] for p in reference["holdouts"] for d in p["days"]}:
        raise ValueError("Historical challenge overlaps development windows")
    included = {s for s in symbols if archive(s,LONG_CACHE).exists()}
    tape_prices = close_tape(symbols, included, dates, LONG_CACHE)
    out = FOLDER / ("historical-"+CALENDAR_VERSION+".json")
    calls = out.with_suffix(".calls.json")
    provenance = dict(protocolSha256=plan["modelProtocolSha256"], warmupSha256=sha(early_receipt), sourceSha256=source)
    if out.is_file():
        report = read(out)
        if (any(report[k]!=v for k,v in provenance.items()) or report["callsSha256"]!=sha(calls)
                or verify(read(calls),report,tape_prices,dates,symbols,expected,"rank_control")!=report["precision"]):
            raise ValueError("Historical replay failed")
        return report
    names = set(inputs["included"])
    warm = panel(warm_dates,symbols,lambda s:archived_bars(s,EARLY,EARLY_PERIOD) if s in names else ())
    prices = panel(dates,symbols,partial(archived_bars,folder=LONG_CACHE,period=LONG_PERIOD))
    history = [d for d in warm if d.due and d.due<dates[0]] + prices
    study = CalendarBreadthStudy(history,sorted(set(warm_dates) | set(dates)),len(symbols))
    evidence = []
    evaluator = partial(evaluate,history,None,0,evidence=evidence,universe_size=len(symbols),specialist=study)
    years = [rolling_period(evaluator,[d for d in prices if start<=d.origin<=end and d.origin[:4]==year],study)
             for year in sorted({s[:4] for s in expected})]
    tape = dict(symbols=symbols,days=evidence,version=CALENDAR_VERSION,batch=plan["batch"],bitOrder="little")
    report = dict(version=CALENDAR_VERSION,batch=plan["batch"],years=years,origins=len(expected),**provenance)
    report["precision"] = verify(tape,report,tape_prices,dates,symbols,expected,"rank_control")
    checked_write(calls,tape)
    report["callsSha256"] = sha(calls)
    checked_write(out,report)
    return report


def broad_panel(symbols,data,market,sessions):
    # Construct windows within each immutable price source. Avoid cross-vintage return jumps.
    early = panel([d for d in sessions if d<"2024-01-01"],symbols,partial(archived_bars,folder=LONG_CACHE,period=LONG_PERIOD))
    mid = panel([d for d in sessions if "2024-01-01"<=d<"2025-11-11"],symbols,archived_bars)
    latest = panel([d for d in sessions if d>="2024-01-01"],symbols,lambda s:local_bars(data,s,market))
    return [d for d in early if d.due and d.due<mid[0].origin]+[d for d in mid if d.due and d.due<latest[0].origin]+latest


def score_day(day,model,study,size,majority):
    p = study.components(model,day)
    ok = nonflat(day)
    y = day.outcome[ok]>0
    if not np.isfinite(p).all() or np.any((p<0)|(p>1)):
        raise ValueError("Invalid probability")
    indices = day.indices[ok]
    scores = {"rank_control":p[ok,0],"ensemble":p[ok,-1]}
    calls = dict(origin=day.origin,due=day.due,eligible=pack_mask(size,indices),
                 actualUp=pack_mask(size,indices[y]),upCalls={k:pack_mask(size,indices[v>=.5]) for k,v in scores.items()})
    return calls,{k:dict(origin=day.origin,**metric(v,y,majority)) for k,v in scores.items()}


def assess_transfer(verify_only=False):
    plan,receipt = prepare()
    _,symbols,data,market,sessions,source = baseline_data()
    requested = [s for a,b in plan["windows"] for s in sessions if a<=s<=b]
    specs = {k:p["selected"] for k,p in plan["portfolios"].items()}
    combined = [s for pool in specs.values() for s in pool]
    if len(set(combined))!=len(combined) or set(combined)&set(symbols):
        raise ValueError("Held-out securities overlap training or one another")
    dates = [d for d in sessions if PERIOD[0]<=d<PERIOD[1]]
    settled = set(dates[:-plan["horizon"]])
    expected = [s for s in requested if s in settled]
    pending = [s for s in requested if s not in settled]
    out = FOLDER / ("transfer-"+CALENDAR_VERSION+".json")
    calls_path = out.with_suffix(".settled-calls.json")
    provenance = dict(inputSha256=sha(RECEIPT),referenceSourceSha256=source,designSha256=sha(REGISTER),
                      pendingOrigins=pending, requestedOrigins=len(requested), settledOrigins=len(expected))
    if not out.is_file():
        if verify_only:
            raise FileNotFoundError(out)
        broad = broad_panel(symbols,data,market,sessions)
        trainer = CalendarBreadthStudy(broad,sessions,len(symbols))
        datasets = {}
        studies = {}
        results = {}
        calls = {}
        for name,stocks in specs.items():
            # Only sealed source files are eligible. Later downloads cannot enter this replay.
            days = panel(dates,stocks,lambda s:archived_bars(s,PRICES,PERIOD) if s in receipt["files"] else ())
            datasets[name] = {d.origin:d for d in days}
            studies[name] = CalendarBreadthStudy(days,dates,len(stocks))
            results[name] = dict(version=CALENDAR_VERSION,batch=plan["batch"],years=[])
            calls[name] = dict(batch=plan["batch"],symbols=stocks,version=CALENDAR_VERSION,bitOrder="little",days=[])
        for a,b in plan["windows"]:
            origins = [s for s in expected if a<=s<=b]
            chunks = []
            daily = {name:{k:[] for k in ("rank_control","ensemble")} for name in specs}
            for i in range(0,len(origins),plan["refit"]):
                chunk = origins[i:i+plan["refit"]]
                fit,_,inner,through,majority = trainer.fit_outer(broad,chunk[0],None)
                if through>=chunk[0]:
                    raise ValueError("Unsettled training outcome")
                chunks.append(dict(start=chunk[0],end=chunk[-1],trainThrough=through,inner=inner))
                for name,stocks in specs.items():
                    for origin in chunk:
                        row,stats = score_day(datasets[name][origin],fit,studies[name],len(stocks),majority)
                        calls[name]["days"].append(row)
                        for k,rec in stats.items():
                            daily[name][k].append(rec)
                print("External origins through",chunk[-1],flush=True)
            for name,rows in daily.items():
                results[name]["years"].append(dict(start=origins[0],end=origins[-1],refits=chunks,
                    days=rows["ensemble"],methods={k:total(v) for k,v in rows.items()}))
        checked_write(calls_path,calls)
        report = dict(version=CALENDAR_VERSION,batch=plan["batch"],cohorts=results,callsSha256=sha(calls_path),**provenance)
    else:
        report = read(out)
    if any(report[k]!=v for k,v in provenance.items()) or report["callsSha256"]!=sha(calls_path):
        raise ValueError("External replay provenance changed")
    calls = read(calls_path)
    for name,stocks in specs.items():
        stored = report["cohorts"][name]
        tape = close_tape(stocks,set(receipt["files"]),dates,PRICES)
        measured = verify(calls[name],stored,tape,dates,stocks,expected,"rank_control")
        measured["requestedStocks"] = len(stocks)
        measured["archivedStocks"] = len(set(stocks)&receipt["files"].keys())
        distinct = 0
        for row in calls[name]["days"]:
            distinct |= int.from_bytes(base64.b64decode(row["eligible"]),"little")
        measured["scoredStocks"] = distinct.bit_count()
        measured["possibleStockOrigins"] = len(expected)*len(stocks)
        if "precision" in stored and measured!=stored["precision"]:
            raise ValueError("External scores differ from replay")
        stored["precision"] = measured
    checked_write(out,report)
    return report


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("challenge",choices=("historical","transfer"))
    args=cli.parse_args()
    report=historical() if args.challenge=="historical" else assess_transfer()
    print(report.get("precision") or {k:v["precision"] for k,v in report["cohorts"].items()})
