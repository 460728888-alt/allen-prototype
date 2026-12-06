"""Walk-forward LightGBM research using the locally saved public market snapshot."""
import hashlib
import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

import lightgbm as lgb
import numpy as np
from workstation_data import active_site
from workstation_forecasts import FEATURES, LGB_VERSION, price_features, fit_path

ROOT = Path(__file__).resolve().parent
DATA = active_site() / "data"
PARAMS = {"objective": "regression", "num_threads": 4, "verbosity": -1,
          "seed": 0, "num_leaves": 15, "min_data_in_leaf": 60}
MEDIAN_PARAMS = {**PARAMS, "objective":"regression_l1", "num_leaves":15,
                 "min_data_in_leaf":400, "learning_rate":.035, "deterministic":True, "force_col_wise":True}


def fit_median(rows):
    # Fit the shrinkage exclusively on matured outcomes before the outer test.
    dates = sorted({row[0] for row in rows})
    boundary = dates[-25]
    early = [r for r in rows if r[1] < boundary]
    calibration = [r for r in rows if r[0] >= boundary]
    def train(data):
        return lgb.train(MEDIAN_PARAMS, lgb.Dataset(np.asarray([r[2] for r in data]),
                         label=[r[3] for r in data], feature_name=list(FEATURES)), num_boost_round=70)
    inner = train(early)
    forecast = inner.predict(np.asarray([r[2] for r in calibration]), num_threads=4)
    actual = np.asarray([r[3] for r in calibration])
    weight = min((0.,.25,.5,1.), key=lambda w: np.abs(actual-w*forecast).mean())
    return train(rows), weight


def atomic_json(path, document):
    temp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        with temp.open("x", encoding="utf8") as out:
            json.dump(document,out,ensure_ascii=False,allow_nan=False,separators=(",",":"))
        os.replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)


def fit_direction(x,y):
    # A separate sign target. Unchanged realized closes have no binary label.
    keep = y != 0
    return lgb.train({**MEDIAN_PARAMS,"objective":"binary"},lgb.Dataset(x[keep],label=(y[keep]>0),
                     feature_name=list(FEATURES)),num_boost_round=70)


def read_json(path):
    payload = path.read_bytes()
    return json.loads(payload), hashlib.sha256(payload).hexdigest()


def main():
    market, market_hash = read_json(DATA / "market.json")
    status, status_hash = read_json(DATA / "status.json")
    calendar, calendar_hash = read_json(DATA / "calendar.json")
    sessions = calendar["sessions"]
    if not sessions or sessions != sorted(set(sessions)):
        raise ValueError("Exchange calendar is invalid")
    if market.get("generatedAt") != status.get("generatedAt"):
        raise ValueError("Market and status batches differ")
    session_index = {date: index for index, date in enumerate(sessions)}
    samples = []
    hashes = {}
    skipped = {"unavailable": 0, "batch_mismatch": 0, "no_valid_windows": 0}
    seen = set()
    for candidate in market.get("stocks", []):
        symbol = candidate.get("symbol")
        if candidate.get("data", {}).get("state") != "ok" or not symbol or symbol in seen:
            continue
        seen.add(symbol)
        try:
            stock, digest = read_json(DATA / "stocks" / (symbol + ".json"))
        except (OSError, ValueError):
            skipped["unavailable"] += 1
            continue
        if (stock.get("data", {}).get("state") != "ok" or
                stock.get("generatedAt") != status.get("generatedAt") or
                stock.get("dataThrough") != status.get("dataThrough")):
            skipped["batch_mismatch"] += 1
            continue
        history = stock.get("history", [])
        if len(history) < 26:
            skipped["no_valid_windows"] += 1
            continue
        closes = np.array([r["close"] if isinstance(r.get("close"),(float,int)) and not isinstance(r["close"],bool)
                           and np.isfinite(r["close"]) and r["close"]>0 else 1. for r in history])
        features_by_origin = price_features(np.lib.stride_tricks.sliding_window_view(closes,21))
        accepted = 0
        for i in range(20, len(history) - 5):
            window = history[i - 20:i + 6]
            dates = [row.get("date") for row in window]
            indices = [session_index.get(date) for date in dates]
            if any(index is None for index in indices):
                continue
            if any(indices[j] != indices[0] + j for j in range(len(indices))):
                continue
            if any(not row.get("complete") or row.get("missingSession") or
                   isinstance(row.get("close"), bool) or
                   not isinstance(row.get("close"), (int, float)) or
                   not np.isfinite(row["close"]) or row["close"] <= 0 for row in window):
                continue
            features = features_by_origin[i-20]
            target = closes[i+5] / closes[i] - 1
            samples.append((dates[20], dates[25], features, target, symbol))
            accepted += 1
        if accepted:
            hashes[symbol] = digest
        else:
            skipped["no_valid_windows"] += 1
    if not samples:
        raise ValueError("No eligible samples")
    dates = sorted({row[0] for row in samples})
    if len(dates) < 80:
        raise ValueError("Insufficient historical dates")
    boundaries = [int(len(dates) * fraction) for fraction in (0.55, 0.70, 0.85, 1.0)]
    folds = []
    predictions = []
    for fold in range(3):
        start, end = boundaries[fold], boundaries[fold + 1]
        test_start = dates[start]
        test_end = dates[end - 1]
        train = [row for row in samples if row[1] < test_start]
        test = [row for row in samples if test_start <= row[0] <= test_end]
        if not train or not test:
            raise ValueError("Empty chronological fold")
        train_x = np.asarray([row[2] for row in train], dtype=np.float64)
        train_y = np.asarray([row[3] for row in train], dtype=np.float64)
        test_x = np.asarray([row[2] for row in test], dtype=np.float64)
        test_y = np.asarray([row[3] for row in test], dtype=np.float64)
        model = lgb.train(PARAMS, lgb.Dataset(train_x[:,:4], label=train_y, feature_name=list(FEATURES[:4])),
                          num_boost_round=50)
        legacy = model.predict(test_x[:,:4], num_threads=4)
        upgraded, weight = fit_median(train)
        prediction = upgraded.predict(test_x, num_threads=4)*weight
        score = fit_direction(train_x,train_y).predict(test_x,num_threads=4)
        if not np.isfinite(score).all() or np.any((score<0)|(score>1)):
            raise ValueError("Invalid direction scores")
        if not np.isfinite(prediction).all():
            raise ValueError("Non-finite prediction")
        predictions.extend({
            "fold": fold + 1, "symbol": row[4], "origin": row[0], "outcome": row[1],
            "actual_return": float(row[3]), "predicted_return": float(value), "legacy_return":float(old),
            "direction_score":float(prob),
        } for row, value, old, prob in zip(test, prediction, legacy,score,strict=True))
        directional = test_y != 0
        majority = 1 if np.count_nonzero(train_y>0)>=np.count_nonzero(train_y<0) else -1
        folds.append({
            "fold": fold + 1, "train_rows": len(train), "test_rows": len(test),
            "train_latest_label": max(row[1] for row in train),
            "test_from": test_start, "test_through": test_end,
            "test_latest_label": max(row[1] for row in test),
            "weight":weight, "direction_rows":int(directional.sum()),
            "direction_hits":int(((np.sign(score-.5)==np.sign(test_y)) & directional).sum()),
            "legacy_direction_hits":int(((np.sign(legacy)==np.sign(test_y)) & directional).sum()),
            "majority_direction_hits":int(((majority==np.sign(test_y)) & directional).sum()),
            "direction_calls":int(((score!=.5)&directional).sum()),
            "legacy_mae_percentage_points":float(np.abs(legacy-test_y).mean()*100),
            "model_mae_percentage_points": float(np.mean(np.abs(prediction - test_y)) * 100),
            "zero_return_mae_percentage_points": float(np.mean(np.abs(test_y)) * 100),
        })
    total_test = sum(fold["test_rows"] for fold in folds)
    report = {
        "schema": 1, "created_at": datetime.now(timezone.utc).isoformat(),
        "data_through": status.get("dataThrough"), "market_generated_at": market["generatedAt"], "engine": "LightGBM",
        "method_version": LGB_VERSION, "lightgbm_version": lgb.__version__, "features": FEATURES, "parameters": MEDIAN_PARAMS,
        "boosting_rounds": 70, "target": "5-session close-to-close return",
        "selection": "current quality-approved stock pool",
        "limitations": [
            "Current universe and current adjusted history; not a point-in-time dataset.",
            "Close-to-close forecast error is not a trading backtest.",
            "No costs, slippage, survivorship correction, or execution assumptions.",
            "The three folds share expanding training histories and are not independent.",
        ],
        "stock_count": len(hashes), "sample_rows": len(samples), "skipped": skipped,
        "source_sha256": {"market": market_hash, "status": status_hash,
                          "calendar": calendar_hash, "stocks": hashes},
        "test_rows": total_test,
        "model_mae_percentage_points": sum(f["model_mae_percentage_points"] * f["test_rows"] for f in folds) / total_test,
        "zero_return_mae_percentage_points": sum(f["zero_return_mae_percentage_points"] * f["test_rows"] for f in folds) / total_test,
        "folds": folds,
        "predictions": predictions,
    }
    folder = ROOT / "workstation-private" / "model-audits"
    folder.mkdir(parents=True, exist_ok=True)
    report["legacy_mae_percentage_points"] = sum(f["legacy_mae_percentage_points"]*f["test_rows"] for f in folds)/total_test
    for label in ("direction_hits","legacy_direction_hits","majority_direction_hits","direction_calls","direction_rows"):
        report[label] = sum(f[label] for f in folds)
    final, final_weight = fit_median(samples)
    text = final.model_to_string()
    direction = fit_direction(np.asarray([r[2] for r in samples]),np.asarray([r[3] for r in samples])).model_to_string()
    atomic_json(fit_path(market["generatedAt"]),{"version":LGB_VERSION,"features":FEATURES,"data_through":status["dataThrough"],
        "market_generated_at":market["generatedAt"],"latest_label":max(r[1] for r in samples),"weight":final_weight,
        "model":text,"sha256":hashlib.sha256(text.encode()).hexdigest(),"direction_model":direction,
        "direction_sha256":hashlib.sha256(direction.encode()).hexdigest()})
    path = folder / datetime.now(timezone.utc).strftime("lightgbm-%Y%m%dT%H%M%S%fZ.json")
    atomic_json(path, report)
    summary = {key: value for key, value in report.items()
               if key not in ("predictions", "source_sha256")}
    atomic_json(path.with_suffix(".summary.json"), summary)
    print(json.dumps({k: report[k] for k in ("data_through", "stock_count", "sample_rows",
                      "test_rows", "model_mae_percentage_points", "zero_return_mae_percentage_points", "folds")},
                     indent=2))
    print("REPORT=" + str(path))


if __name__ == "__main__":
    main()
