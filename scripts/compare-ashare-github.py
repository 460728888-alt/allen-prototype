import hashlib
import json
import math
import random
import sys
import zipfile
from collections import defaultdict
from pathlib import Path
from statistics import mean


START = "2025-01-09"
END = "2025-12-31"
DATASET_SHA = "79d0ef7bc81d6b8a3b3e11965abee51df80a65c333175c55e748d28405a7b5d5"
COHORT_SHA = "ec739a4f4ed59bfdf8501a7678cfd78beee7123bf58b2b6bf6d4eab46601e170"
RULES = {
    "allen": "https://github.com/460728888-alt/allen-prototype/blob/62146b5ea42050c41c731c803f76f4d0eff5079c/scripts/audit-frozen-study.py#L47-L69",
    "ai_stock": "https://github.com/zenzenzense520-bit/ai-stock/blob/1c58f248076f68ae726bfeb4166a23d6bc674e60/src/ai_stock/strategy.py#L24-L29",
    "qtrade": "https://github.com/moyang11111/qtrade/blob/b8cf00efb11abfcc71a8d23b519b9b46994809a9/src/qtrade/strategy/rule/pullback_20d.py#L26-L60",
    "short_term_S01": "https://github.com/Leq2468/a-stock-short-term-backtest/blob/d15d162f34cfda77c77b491bd520e7aa740620bb/backtest_engine_v2.py#L192-L195",
    "short_term_S03": "https://github.com/Leq2468/a-stock-short-term-backtest/blob/d15d162f34cfda77c77b491bd520e7aa740620bb/backtest_engine_v2.py#L200-L205",
    "jef_dual_ma": "https://github.com/jefxff/quant/blob/95d84070e28636a369b266f07583e7d6bba28416/src/quant/strategy/dual_ma.py#L38-L64",
    "t1_top10": "https://github.com/HanYang544/t1-stock-lab/blob/518739dc923e8accd225da18afaecc8e28f0dcdc/src/t1lab/real_backtest.py#L36-L93",
}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def net(row):
    return (1 + row["rawReturn"]) * (1 - 0.0015) / (1 + 0.0015) - 1


def daily(rows):
    by_date = defaultdict(list)
    for row in rows:
        by_date[row["date"]].append(net(row))
    return {date: mean(values) for date, values in by_date.items()}


def price_window(series, session_dates, date, count):
    if len(session_dates) != count or session_dates[-1] != date:
        return None
    symbols = series["byDate"]
    raw = [symbols.get(day) for day in session_dates]
    if not all(row and all(
        type(row.get(field)) in (int, float) and math.isfinite(row[field]) and row[field] > 0
        for field in ("open", "high", "low", "close", "volume", "adjustmentFactor")
    ) and row["low"] <= min(row["open"], row["close"]) <= max(row["open"], row["close"]) <= row["high"] for row in raw):
        return None
    if any(entry["type"] == "splits" and session_dates[0] <= entry["date"] <= date for entry in series["actions"]):
        return None
    anchor = raw[-1]["adjustmentFactor"]
    prices = [[row[field] * row["adjustmentFactor"] / anchor for row in raw]
              for field in ("open", "high", "low", "close")]
    return (*prices, [row["volume"] for row in raw])


def signals(row, feature_names, prices):
    f = dict(zip(feature_names, row["features"], strict=True))
    assert all(type(value) in (float, int) and math.isfinite(value) for value in f.values())
    observed_open, high, _, close, volume = prices
    last = close[-1]
    ma5, ma10, ma20, ma60 = (mean(close[-n:]) for n in (5, 10, 20, 60))
    vol20 = mean(volume[-20:])
    # The windows match the public entry expressions. Exit and execution are common to all.
    drawdown = (max(close[-60:]) - last) / max(close[-60:])
    near_support = min(abs(last / ma10 - 1), abs(last / ma20 - 1)) < .02
    assert math.isclose(f["ret5"], last / close[-6] - 1, abs_tol=1e-12)
    assert math.isclose(f["ret20"], last / close[-21] - 1, abs_tol=1e-12)
    assert math.isclose(f["aboveMa20"], last / ma20 - 1, abs_tol=1e-12)
    assert math.isclose(f["volume5vs20"], mean(volume[-5:]) / vol20, abs_tol=1e-12)
    return {
        "allen": f["ret20"] > 0 and f["ret5"] <= 0 and f["volume5vs20"] <= .90 and f["range5vs20"] <= .65,
        "ai_stock": f["ret20"] > 0 and f["aboveMa20"] > 0,
        "jef_dual_ma": ma20 > ma60,
        "qtrade": last > ma60 and .15 <= drawdown <= .40 and mean(volume[-5:]) / vol20 < .70
        and ma60 >= mean(close[:60]),
        "short_term_S01": ma5 > ma10 > ma20 and last > max(high[-21:-1]) and volume[-1] > vol20 * 1.3,
        "short_term_S03": near_support and last > observed_open[-1]
        and volume[-1] < mean(volume[-5:]) * .9 and ma20 > mean(close[-23:-3]),
    }


def interval(differences, timeline):
    if len(differences) < 30:
        return None
    # Resample ten consecutive trading dates to retain overlapping five-session labels.
    series = [differences.get(date) for date in timeline]
    rng = random.Random(20261202)
    size = len(series)
    simulations = []
    for _ in range(2500):
        starts = [rng.randrange(size) for _ in range((size + 9) // 10)]
        indices = [((start + j) % size) for start in starts for j in range(10)][:size]
        sampled = [series[i] for i in indices if series[i] is not None]
        if sampled:
            simulations.append(mean(sampled))
    simulations.sort()
    return [simulations[int((len(simulations)-1) * p)] for p in (.025, .975)]


def compare(first, second, timeline):
    overlap = {date: first[date] - second[date] for date in first.keys() & second.keys()}
    return {"pairedDays": len(overlap), "meanDifference": mean(overlap.values()) if overlap else None,
            "dateBlockInterval95": interval(overlap, timeline)}


def summarize(rows, all_daily, allen_daily, timeline):
    values = daily(rows)
    quarters = []
    for quarter in range(1, 5):
        chosen = {d:v for d,v in values.items() if (int(d[5:7]) - 1) // 3 + 1 == quarter}
        quarters.append({"quarter":quarter, "days":len(chosen),
                         "net":mean(chosen.values()) if chosen else None,
                         "excess":mean(v - all_daily[d] for d,v in chosen.items()) if chosen else None})
    return {
        "stockDays":len(rows), "dates":len(values),
        "grossUpRatio":mean(row["rawReturn"] > 0 for row in rows) if rows else None,
        "netUpRatio":mean(net(row) > 0 for row in rows) if rows else None,
        "adverseFivePercentRatio":mean(row["adversePriceExcursion"] <= -.05 for row in rows) if rows else None,
        "dateWeightedNet":mean(values.values()) if values else None,
        "sameDayAllStockDifference":compare(values, all_daily, timeline),
        "sameDayVersusAllen":compare(values, allen_daily, timeline),
        "quarters":quarters,
    }


def main():
    with zipfile.ZipFile(sys.argv[1]) as archive:
        frozen = archive.read("experiment-out/dataset.json")
        assert digest(frozen) == DATASET_SHA
        dataset = json.loads(frozen)
        del frozen
        days = json.loads(archive.read("research/calendar.json"))["sessions"]
        frozen_series = archive.read("experiment-out/series.json")
        series_digest = digest(frozen_series)
        series = json.loads(frozen_series)
        del frozen_series
    positions = {date:i for i,date in enumerate(days)}
    assert len(positions) == len(days)
    core_symbols = set(dataset["protocol"]["coreSymbols"])
    assert len(core_symbols) == 32
    by_symbol = {}
    for stock in series:
        if stock["symbol"] not in core_symbols:
            continue
        prices = {bar["date"]:bar for bar in stock["rows"]}
        assert len(prices) == len(stock["rows"]) and max(prices) <= END
        by_symbol[stock["symbol"]] = {"byDate":prices, "actions":stock["actions"]}
    assert set(by_symbol) == core_symbols
    core = sorted((r for r in dataset["rows"] if START <= r["date"] <= END and r["symbol"] in core_symbols),
                  key=lambda r:(r["date"],r["symbol"],r["id"]))
    day_ids = json.dumps([r["id"] for r in core],ensure_ascii=False,separators=(",",":")).encode()
    assert len(core) == 6944 and digest(day_ids) == COHORT_SHA
    observed = {}
    examined_dates = sorted({row["date"] for row in core})
    challenge_days = {examined_dates[i] for i in (0, len(examined_dates)//2, len(examined_dates)-1)}
    causal_checks = 0
    common, exclusions = [], 0
    selected = {name:[] for name in RULES}
    for row in core:
        symbol, when = row["symbol"], row["date"]
        offset = positions[when]
        assert row["dataThrough"] == when and row["entryDate"] == days[offset+1]
        assert when < row["labelThrough"] == days[offset+5] <= END
        raw = by_symbol[symbol]["byDate"]
        observed_return = raw[row["labelThrough"]]["close"] / raw[row["entryDate"]]["open"] - 1
        assert math.isclose(observed_return,row["rawReturn"],abs_tol=1e-12), row["id"]
        prices = price_window(by_symbol[symbol],days[offset-79:offset+1],when,80)
        if prices is None:
            exclusions += 1
            continue
        decisions = signals(row,dataset["protocol"]["featureNames"],prices)
        if when in challenge_days:
            changed = {"byDate": {
                date:({**bar, "open":bar["open"]*3, "high":bar["high"]*3, "low":bar["low"]*3,
                       "close":bar["close"]*3, "volume":bar["volume"]*3}
                      if date > when and all(type(bar.get(field)) in (int,float)
                                             for field in ("open","high","low","close","volume")) else bar)
                for date,bar in raw.items()
            }, "actions":by_symbol[symbol]["actions"]}
            before = price_window(changed,days[offset-79:offset+1],when,80)
            assert before == prices
            assert decisions == signals(row,dataset["protocol"]["featureNames"],before)
            causal_checks += 1
        for name, match in decisions.items():
            if match:
                selected[name].append(row)
        common.append(row)
        observed[(when,symbol)] = row
    if exclusions == 0:
        assert len(selected["allen"]) == 595
    tested_days = sorted({row["date"] for row in core})
    timeline = [day for day in days if tested_days[0] <= day <= tested_days[-1]]
    missing_top10 = 0
    top10_candidates_from_past = 0
    # Rank the frozen list with the prices known at the signal date, before looking up outcomes.
    for when in tested_days:
        offset = positions[when]
        ranks = []
        for symbol in sorted(core_symbols):
            history = price_window(by_symbol[symbol],days[offset-5:offset+1],when,6)
            if history is not None:
                close = history[3]
                ranks.append((-(close[-1] / close[0] - 1),symbol))
        for _, symbol in sorted(ranks)[:10]:
            top10_candidates_from_past += 1
            row = observed.get((when,symbol))
            if row is None:
                missing_top10 += 1
            else:
                selected["t1_top10"].append(row)
    baseline, allen_daily = daily(common), daily(selected["allen"])
    report = {
        "schema":1, "scope":"frozen reconstructed 2025 development stock-days; entry rules only",
        "datasetSha256":DATASET_SHA,"seriesSha256":series_digest,"cohortSha256":COHORT_SHA,
        "originalStockDays":len(core), "commonStockDays":len(common), "commonDates":len(baseline),
        "missingCompleteComparableHistory":exclusions,
        "futurePriceMutationChecks":causal_checks,
        "afterCloseSignal":True, "entry":"next_session_open", "exit":"fifth_session_close",
        "assumedPerSideBps":15, "executabilityVerified":False, "finalTestOpened":False,
        "top10PointInTimeRanks":top10_candidates_from_past, "top10OutcomesMissingWithoutReplacement":missing_top10,
        "dateWeightedAllNet":mean(baseline.values()),
        "comparison":{name:{"source":RULES[name], **summarize(rows,baseline,allen_daily,timeline)}
                      for name,rows in selected.items()},
        "limitations":["fixed, currently selected stocks", "historical quotes retrieved after the research period",
                       "same hold for all entry rules", "no original stop rules, portfolio weighting or index gates",
                       "overlapping horizons, no real fill claims", "statistical intervals exploratory and not adjusted for multiple comparisons"],
    }
    output = Path("comparison") / "ashare-github-development.json"
    output.parent.mkdir(exist_ok=True)
    output.write_text(json.dumps(report,indent=2,ensure_ascii=False,allow_nan=False)+"\n")
    print("ASHARE_GITHUB_COMPARISON="+json.dumps(report,ensure_ascii=False,allow_nan=False))


if __name__ == "__main__":
    main()
