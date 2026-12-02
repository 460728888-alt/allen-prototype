import importlib.util
import json
import math
import subprocess
import sys
import zipfile
from collections import Counter
from pathlib import Path
from statistics import mean

ENTRY_ENGINE = Path(__file__).with_name("compare-ashare-github.py")
SPEC = importlib.util.spec_from_file_location("entry_engine", ENTRY_ENGINE)
entry = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(entry)
HALVES = (("early", entry.START, "2025-06-30"), ("late", "2025-07-01", entry.END))
TARGETS = {
    "short": {"history": 80, "exit_sessions": (5, 10), "split": True},
    "medium": {"history": 120, "exit_sessions": (20, 40, 60), "split": True},
    "long_price_only": {"history": 251, "exit_sessions": (90,), "split": True},
    "long_price_only_full_year": {"history": 251, "exit_sessions": (120,), "split": False},
}


def peak_to_trough(close):
    peak, worst = close[0], 0
    for value in close:
        peak = max(peak, value)
        worst = min(worst, value / peak - 1)
    return worst


def medium_rule(prices):
    _, _, _, close, volume = prices
    last = close[-1]
    m20, m60 = mean(close[-20:]), mean(close[-60:])
    slope = m60 / mean(close[-80:-20]) - 1
    ret60, position = last / close[-61] - 1, last / m20 - 1
    volume_ratio = mean(volume[-20:]) / mean(volume[-40:-20])
    score = 10 * sum((last > m20, last > m60, m20 > m60))
    score += 15 * (slope > 0) + 10 * (ret60 > 0)
    score += 20 * (-0.03 <= position <= 0.08)
    score += 15 * (0.8 <= volume_ratio <= 1.8)
    score += 10 * (peak_to_trough(close) >= -0.20)
    return score, score >= 70 and last > m60 and m20 > m60


def long_price_rule(prices):
    _, _, _, close, _ = prices
    m120, m250 = mean(close[-120:]), mean(close[-250:])
    prior120 = mean(close[-180:-60])
    return (close[-1] > m120 >= m250 and m120 > prior120
            and peak_to_trough(close[-120:]) >= -0.20)


def verify_medium_original(samples):
    program = """
import {buildHorizonResearch} from './horizon-score.js';
const chunks=[];
for await (const part of process.stdin) chunks.push(part);
const cases=JSON.parse(Buffer.concat(chunks).toString('utf8'));
const results=cases.map(({stock,date})=>{
  const r=buildHorizonResearch(stock,null,{asOf:date+'T15:15:00+08:00'}).periods.medium;
  if(r.state!=='ok') throw Error(r.reason);
  return [r.score,r.reviewCandidate];
});
process.stdout.write(JSON.stringify(results));
"""
    original = subprocess.run(
        ["node", "--input-type=module", "-e", program], check=True,
        input=json.dumps([item for item, _ in samples]), text=True, capture_output=True,
    )
    assert json.loads(original.stdout) == [list(answer) for _, answer in samples]


def valid_quote(bar):
    return bar is not None and all(
        type(bar.get(key)) in (int, float) and math.isfinite(bar[key]) and bar[key] > 0
        for key in ("open", "high", "low", "close", "volume")
    ) and bar["low"] <= min(bar["open"], bar["close"]) <= max(bar["open"], bar["close"]) <= bar["high"]


def outcome(stock, future_dates):
    first_date, last_date = future_dates[0], future_dates[-1]
    bars = [stock["byDate"].get(date) for date in future_dates]
    if not all(valid_quote(bar) for bar in bars):
        return None, "missing_or_invalid_future_quote"
    if any(first_date <= action["date"] <= last_date for action in stock["actions"]):
        return None, "corporate_action_during_target"
    start = bars[0]["open"]
    return {"rawReturn": bars[-1]["close"] / start - 1,
            "adversePriceExcursion": min(bar["low"] for bar in bars) / start - 1}, None


def summarize(rows, baseline):
    by_day, by_baseline_day = entry.daily(rows), entry.daily(baseline)
    matched_base = [row for row in baseline if row["date"] in by_day]
    return {
        "rows": len(rows),
        "dates": len(by_day),
        "grossUpRatio": mean(x["rawReturn"] > 0 for x in rows) if rows else None,
        "afterCostUpRatio": mean(entry.net(x) > 0 for x in rows) if rows else None,
        "dateWeightedNet30bps": mean(by_day.values()) if by_day else None,
        "adverseFivePercentRatio": mean(x["adversePriceExcursion"] <= -.05 for x in rows) if rows else None,
        "adverseTenPercentRatio": mean(x["adversePriceExcursion"] <= -.10 for x in rows) if rows else None,
        "sameDayAllStockDifference30bps": mean(v - by_baseline_day[d] for d, v in by_day.items()) if by_day else None,
        "sameDayBaselineRows": len(matched_base),
        "sameDayBaselineNet30bps": mean(by_baseline_day[d] for d in by_day) if by_day else None,
    }


def run_window(core, symbols, days, indexes, feature_names, kind, horizon, start, end):
    config = TARGETS[kind]
    history = config["history"]
    with_time = []
    baseline = []
    lost = Counter()
    seen = Counter()
    names = {
        "short": ("four_conditions", "s03", "intersection"),
        "medium": ("site_medium_score70_and_gate", "simple_same_time_trend"),
        "long_price_only": ("price_components_only",),
        "long_price_only_full_year": ("price_components_only",),
    }[kind]
    candidates = {name: [] for name in names}
    for row in core:
        date, symbol = row["date"], row["symbol"]
        if not start <= date <= end:
            continue
        seen["inputStockDays"] += 1
        offset = indexes[date]
        future_dates = days[offset + 1:offset + 1 + horizon]
        if len(future_dates) != horizon or future_dates[-1] > end:
            lost["purged_crossing_or_unavailable_within_period"] += 1
            continue
        with_time.append(date)
        stock = symbols[symbol]
        past_dates = days[max(0, offset - history + 1):offset + 1]
        assert all(day <= date for day in past_dates)
        assert date < future_dates[0] <= future_dates[-1] <= end <= entry.END
        prices = entry.price_window(stock, past_dates, date, history)
        if prices is None:
            lost["insufficient_consecutive_history"] += 1
            continue

        # Signals use only historical fields. The future window is consulted afterwards.
        if kind == "short":
            signals = entry.signals(row, feature_names, prices)
            first, second = signals["allen"], signals["short_term_S03"]
            matched = (first, second, first and second)
        elif kind == "medium":
            matched = (medium_rule(prices)[1], row["simpleTrend"] is True)
        else:
            matched = (long_price_rule(prices),)
        seen["featureEligible"] += 1
        for key, yes in zip(names, matched, strict=True):
            if yes:
                seen[key + "BeforeLabel"] += 1
        future, reason = outcome(stock, future_dates)
        if future is None:
            lost[reason] += 1
            for key, yes in zip(names, matched, strict=True):
                if yes:
                    seen[key + "MissingLabel"] += 1
            continue

        observed = {"date": date, **future}
        if horizon == 5:
            assert future_dates[-1] == row["labelThrough"]
            assert math.isclose(future["rawReturn"], row["rawReturn"], abs_tol=1e-12)
            assert math.isclose(future["adversePriceExcursion"], row["adversePriceExcursion"], abs_tol=1e-12)
        baseline.append(observed)
        for key, yes in zip(names, matched, strict=True):
            if yes:
                candidates[key].append(observed)

    assert len(baseline) + sum(lost.values()) == seen["inputStockDays"]
    return {
        "start": start, "end": end, "exitSession": horizon,
        "eligibleDecisionDatesBeforeDataChecks": len(set(with_time)),
        "inputStockDays": seen["inputStockDays"],
        "featureEligibleStockDays": seen["featureEligible"],
        "excluded": dict(sorted(lost.items())),
        "baseline": summarize(baseline, baseline),
        "rules": {
            name: {"matchedBeforeCheckingLabel": seen[name + "BeforeLabel"],
                   "matchedWithoutLabel": seen[name + "MissingLabel"],
                   **summarize(rows, baseline)} for name, rows in candidates.items()
        },
    }


def main():
    with zipfile.ZipFile(sys.argv[1]) as archive:
        manifest = dict(reversed(line.split("  ", 1)) for line in
                        archive.read("experiment-out/SHA256SUMS").decode().splitlines())
        def checked(repo_path, filename):
            raw = archive.read(repo_path)
            assert entry.digest(raw) == manifest[filename]
            return raw
        raw_dataset = checked("experiment-out/dataset.json", "dataset.json")
        assert entry.digest(raw_dataset) == entry.DATASET_SHA
        dataset = json.loads(raw_dataset)
        del raw_dataset
        calendar = json.loads(checked("experiment-out/calendar.json", "calendar.json"))
        raw_series = checked("experiment-out/series.json", "series.json")
        series_digest = entry.digest(raw_series)
        series = json.loads(raw_series)
        del raw_series
    assert dataset["protocol"]["sealedTestFrom"] == "2026-01-01"
    days = [d for d in calendar["sessions"] if d <= entry.END]
    indexes = {date: offset for offset, date in enumerate(days)}
    assert len(indexes) == len(days)
    feature_names = dataset["protocol"]["featureNames"]
    core_symbols = set(dataset["protocol"]["coreSymbols"])
    core = sorted((row for row in dataset["rows"]
                   if row["symbol"] in core_symbols and entry.START <= row["date"] <= entry.END),
                  key=lambda row: (row["date"], row["symbol"], row["id"]))
    canonical = json.dumps([r["id"] for r in core], ensure_ascii=False, separators=(",", ":")).encode()
    assert len(core) == 6944 and entry.digest(canonical) == entry.COHORT_SHA
    symbols = {}
    for stock in series:
        if stock["symbol"] not in core_symbols:
            continue
        by_date = {bar["date"]: bar for bar in stock["rows"]}
        assert len(by_date) == len(stock["rows"]) and max(by_date) <= entry.END
        assert all(action["date"] <= entry.END for action in stock["actions"])
        symbols[stock["symbol"]] = {"byDate": by_date, "actions": stock["actions"]}
    del dataset, series
    assert len(symbols) == 32 and set(symbols) == core_symbols

    check_cases = []
    for row in core[::43]:
        date = row["date"]
        assert row["dataThrough"] == date
        stock = symbols[row["symbol"]]
        last = indexes[date]
        sample_days = days[max(0, last - 119):last + 1]
        prices = entry.price_window(stock, sample_days, date, 120)
        if prices is None:
            continue
        data = {"state": "ok", "complete": True, "expectedThrough": date, "corporateActions": stock["actions"]}
        hist = [dict(date=d, open=o, high=h, low=l, close=c, volume=v, complete=True)
                for d, o, h, l, c, v in zip(sample_days, *prices, strict=True)]
        check_cases.append(({"stock": {"symbol": row["symbol"], "dataThrough": date,
                                       "data": data, "history": hist}, "date": date}, medium_rule(prices)))
    assert len(check_cases) > 100
    verify_medium_original(check_cases)

    results = {}
    for kind, config in TARGETS.items():
        splits = (("full", entry.START, entry.END), *HALVES) if config["split"] else (("full", entry.START, entry.END),)
        for horizon in config["exit_sessions"]:
            results[f"{kind}_{horizon}"] = {
                segment: run_window(core, symbols, days, indexes, feature_names, kind, horizon, start, end)
                for segment, start, end in splits
            }
    assert results["short_5"]["full"]["rules"]["four_conditions"]["rows"] == 588
    assert results["short_5"]["full"]["rules"]["s03"]["rows"] == 417
    report = {
        "scope": "frozen 2025 development data, 32 stocks",
        "datasetSha256": entry.DATASET_SHA, "seriesSha256": series_digest, "cohortSha256": entry.COHORT_SHA,
        "coreSample": len(core), "siteMediumCodeCrosschecks": len(check_cases),
        "siteHorizonDefinitions": {"short": [5, 10], "medium": [20, 60], "long": [120, 250]},
        "label": "next session open to chosen session close",
        "entryAvailableAfterClose": True, "costPerSideBps": 15,
        "finalTestOpened": False, "actualTradingReturn": None, "officialLongCandidateAvailable": False,
        "longPrice90IsOutsideOfficialHorizon": True, "long120SplitUnavailable": True,
        "halfYearTradingDates": {key: len([d for d in days if a <= d <= b]) for key, a, b in HALVES},
        "limits": [
            "Current-list sample, reconstructed provider prices, overlapping horizons.",
            "The 90-session price-only exploration is shorter than the site's 120-250-session range.",
            "The 120-session price-only description cannot be split into two halves with complete outcomes.",
            "Financial reports verified as available on the decision dates were unavailable.",
            "The 5% and 10% down percentages count intraperiod lows relative to the assumed entry.",
            "Halts, limits, tradability, portfolio capital and execution are unverified.",
        ],
        "results": results,
    }
    output = Path("comparison") / "ashare-horizon-development.json"
    output.parent.mkdir(exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    print("ASHARE_HORIZON_DEVELOPMENT=" + json.dumps(report, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
