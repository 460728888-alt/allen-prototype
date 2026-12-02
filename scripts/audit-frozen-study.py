import hashlib
import json
import math
import sys
import zipfile
from collections import defaultdict
from pathlib import Path
from statistics import mean

START, END = "2025-01-09", "2025-12-31"
MODELS = ("logistic", "lightgbm", "catboost")
REGIMES = ("short_core", "long_core", "long_expanded")
EXPECTED_DATASET = "79d0ef7bc81d6b8a3b3e11965abee51df80a65c333175c55e748d28405a7b5d5"
EXPECTED_CORE = "ec739a4f4ed59bfdf8501a7678cfd78beee7123bf58b2b6bf6d4eab46601e170"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def equal_weight_by_date(rows, value):
    by_date = defaultdict(list)
    for row in rows:
        by_date[row["date"]].append(value(row))
    return {date: mean(values) for date, values in by_date.items()}


def same(actual, expected):
    assert math.isclose(actual, expected, rel_tol=0.0, abs_tol=1e-12), (actual, expected)


def assess(rows, probabilities):
    def error(row):
        probability = probabilities[row["id"]]
        assert math.isfinite(probability) and 0 <= probability <= 1
        return (probability - (row["rawReturn"] > 0)) ** 2

    daily_errors = equal_weight_by_date(rows, error)
    return mean(daily_errors.values()), daily_errors


def apply_cost(row):
    # The published arithmetic applies a 15 bps cost to either side. Execution is unknown.
    return (1 + row["rawReturn"]) * (1 - 0.0015) / (1 + 0.0015) - 1


def contrast_fixed_development_rule(core, feature_names):
    # This fixed development-only rule uses daily bars through the signal date, after close.
    fields = ("ret20", "ret5", "volume5vs20", "range5vs20")
    assert len(set(feature_names)) == len(feature_names) and set(fields).issubset(feature_names)
    columns = [feature_names.index(field) for field in fields]
    selected = []
    missing = 0
    for row in core:
        features = row.get("features")
        if not isinstance(features, list) or len(features) != len(feature_names):
            missing += 1
            continue
        values = [features[index] for index in columns]
        if not all(type(value) in (float, int) and math.isfinite(value) for value in values):
            missing += 1
            continue
        ret20, ret5, volume_ratio, range_ratio = values
        if volume_ratio <= 0 or range_ratio < 0:
            missing += 1
            continue
        if ret20 > 0 and ret5 <= 0 and volume_ratio <= 0.90 and range_ratio <= 0.65:
            selected.append(row)

    def evaluate(rows):
        if not rows:
            return {"rows": 0, "dates": 0, "positiveRatio": None,
                    "dateWeightedPositiveRatio": None, "dateWeightedAssumed30bps": None}
        positive_by_date = equal_weight_by_date(rows, lambda row: int(row["rawReturn"] > 0))
        net_by_date = equal_weight_by_date(rows, apply_cost)
        return {"rows": len(rows), "dates": len(net_by_date),
                "positiveRatio": mean(int(row["rawReturn"] > 0) for row in rows),
                "dateWeightedPositiveRatio": mean(positive_by_date.values()),
                "dateWeightedAssumed30bps": mean(net_by_date.values())}

    chosen_dates = {row["date"] for row in selected}
    same_dates = [row for row in core if row["date"] in chosen_dates]
    selection = evaluate(selected)
    matched_base = evaluate(same_dates)
    excess = (selection["dateWeightedAssumed30bps"] - matched_base["dateWeightedAssumed30bps"]
              if chosen_dates else None)
    quarters = []
    for quarter in range(1, 5):
        in_quarter = lambda row: (int(row["date"][5:7]) - 1) // 3 + 1 == quarter
        sub = evaluate([row for row in selected if in_quarter(row)])
        baseline = evaluate([row for row in same_dates if in_quarter(row)])
        sub["sameDayExcess30bps"] = (sub["dateWeightedAssumed30bps"] - baseline["dateWeightedAssumed30bps"]
                                    if sub["dates"] else None)
        quarters.append({"quarter": quarter, **sub})

    return {"ruleVersion": "fixed-trend-pullback-volume-range-20261202",
            "rule": {"ret20GreaterThan": 0, "ret5AtMost": 0,
                     "volume5vs20AtMost": 0.90, "range5vs20AtMost": 0.65},
            "featureUnavailableRows": missing, "baseline": evaluate(core), "selected": selection,
            "baselineOnSelectedDates": matched_base, "sameDayExcess30bps": excess,
            "quarters": quarters, "simulatedExecutable": False, "finalTestOpened": False}


def main():
    published = json.loads(Path("long-training-review.json").read_text())
    with zipfile.ZipFile(sys.argv[1]) as archive:
        dataset_bytes = archive.read("experiment-out/dataset.json")
        assert sha256(dataset_bytes) == EXPECTED_DATASET
        dataset = json.loads(dataset_bytes)
        del dataset_bytes
        calendar = json.loads(archive.read("research/calendar.json"))
        archived = json.loads(archive.read("experiment-out/training/report.json"))
        assert archived["datasetByteSha256"] == EXPECTED_DATASET
        assert archived["coreCohortHash"] == EXPECTED_CORE == published["summary"]["coreCohortHash"]
        assert archived["calendarByteSha256"] == sha256(archive.read("research/calendar.json"))
        assert archived["approved"] is False and archived["winner"] is None
        with archive.open("experiment-out/training/predictions.jsonl") as stream:
            predictions = {}
            for line in stream:
                row = json.loads(line)
                assert row["id"] not in predictions, "Repeated prediction ID"
                assert row["approved"] is False and row["probabilitiesEnabled"] is False
                predictions[row["id"]] = row

    days = calendar["sessions"]
    positions = {date: index for index, date in enumerate(days)}
    observed = set()
    for row in dataset["rows"]:
        assert row["id"] == row["symbol"] + "@" + row["date"]
        assert row["id"] not in observed, "Repeated price label ID"
        observed.add(row["id"])
        offset = positions[row["date"]]
        assert "2020-01-01" <= row["date"] < row["labelThrough"] <= END
        assert row["dataThrough"] == row["date"]
        assert days[offset + 1] == row["entryDate"] and days[offset + 5] == row["labelThrough"]

    core_symbols = set(dataset["protocol"]["coreSymbols"])
    assert len(core_symbols) == 32
    expanded = [row for row in dataset["rows"] if START <= row["date"] <= END]
    expanded.sort(key=lambda row: (row["date"], row["symbol"], row["id"]))
    core = [row for row in expanded if row["symbol"] in core_symbols]
    assert len(expanded) == len(predictions) == published["summary"]["expandedDevelopmentStockDays"] == 50858
    assert len(core) == published["summary"]["coreDevelopmentStockDays"] == 6944
    ids = {row["id"] for row in core}
    canonical_core = json.dumps([row["id"] for row in core], separators=(",", ":"), ensure_ascii=False)
    assert sha256(canonical_core.encode()) == EXPECTED_CORE
    assert set(predictions) == {row["id"] for row in expanded}
    for row in expanded:
        saved = predictions[row["id"]]
        for field in ("symbol", "date", "labelThrough", "rawReturn"):
            assert row[field] == saved[field], (field, "Prediction row does not match the label")

    scores, daily = {}, {}
    for regime in REGIMES:
        baseline = archived["regimes"][regime]["baselines"]["core_common"]
        for model in MODELS:
            for scope, rows in (("core_common", core), ("expanded_readable", expanded)):
                if scope == "expanded_readable" and regime != "long_expanded":
                    continue
                probabilities = {row["id"]: predictions[row["id"]]["forecasts"][regime]["models"][model]["researchProbability"]
                                 for row in rows}
                score, by_date = assess(rows, probabilities)
                release = published["summary"]["regimes"][regime]["models"][model]["scopes"][scope]
                assert release["stockDays"] == len(rows)
                same(score, release["brier"])
                if scope == "core_common":
                    daily[f"{regime}/{model}"] = by_date
                scores[f"{regime}/{model}/{scope}"] = score
        constant_value = {key: predictions[key]["forecasts"][regime]["constantProbability"] for key in ids}
        constant_score, _ = assess(core, constant_value)
        same(constant_score, baseline["constant"]["scores"]["brier"])
        scores[f"{regime}/constant/core_common"] = constant_score
        core_net = mean(equal_weight_by_date(core, apply_cost).values())
        same(core_net, baseline["allReadable"]["costScenarios"][1]["dailyEqualWeightMeanAssumedPriceReturn"])

    for published_pair in published["summary"]["pairedCoreBrierDifferences"]:
        a, b = daily[published_pair["a"]], daily[published_pair["b"]]
        assert set(a) == set(b) and len(a) == 233
        same(mean(a[date] - b[date] for date in a), published_pair["difference"])

    rule = contrast_fixed_development_rule(core, dataset["protocol"]["featureNames"])
    same(rule["baseline"]["dateWeightedAssumed30bps"], core_net)
    print("FIXED_RULE_DEVELOPMENT " + json.dumps(rule, sort_keys=True, allow_nan=False))

    print("FROZEN_SAMPLE_REVIEW " + json.dumps({
        "state": "same_cohort_metrics_reproduced", "datasetSha256": EXPECTED_DATASET,
        "coreCohortSha256": EXPECTED_CORE, "labelRowsChecked": len(observed),
        "developmentCoreRows": len(core), "developmentExpandedRows": len(expanded),
        "developmentCoreDates": len({row["date"] for row in core}),
        "lastLabelThrough": max(row["labelThrough"] for row in dataset["rows"]),
        "finalTestOpened": False, "actualTradingReturn": None,
        "assumed30bpsCoreMean": core_net, "brier": scores,
        "pairedDifferenceChecks": len(published["summary"]["pairedCoreBrierDifferences"]),
    }, sort_keys=True, allow_nan=False))


if __name__ == "__main__":
    main()
