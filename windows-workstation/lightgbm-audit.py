"""Walk-forward LightGBM research using the locally saved public market snapshot."""
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import lightgbm as lgb
import numpy as np
from workstation_data import active_site

ROOT = Path(__file__).resolve().parent
DATA = active_site() / "data"
FEATURES = ("return_1", "return_5", "return_20", "volatility_20")
PARAMS = {"objective": "regression", "num_threads": 4, "verbosity": -1,
          "seed": 0, "num_leaves": 15, "min_data_in_leaf": 60}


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
            close = np.asarray([row["close"] for row in window], dtype=float)
            current = close[20]
            returns = close[1:21] / close[:20] - 1
            features = [current / close[19] - 1, current / close[15] - 1,
                        current / close[0] - 1, float(np.std(returns))]
            target = close[25] / current - 1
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
        model = lgb.train(PARAMS, lgb.Dataset(train_x, label=train_y, feature_name=list(FEATURES)),
                          num_boost_round=50)
        prediction = model.predict(test_x, num_threads=4)
        if not np.isfinite(prediction).all():
            raise ValueError("Non-finite prediction")
        predictions.extend({
            "fold": fold + 1, "symbol": row[4], "origin": row[0], "outcome": row[1],
            "actual_return": float(row[3]), "predicted_return": float(value),
        } for row, value in zip(test, prediction))
        folds.append({
            "fold": fold + 1, "train_rows": len(train), "test_rows": len(test),
            "train_latest_label": max(row[1] for row in train),
            "test_from": test_start, "test_through": test_end,
            "test_latest_label": max(row[1] for row in test),
            "model_mae_percentage_points": float(np.mean(np.abs(prediction - test_y)) * 100),
            "zero_return_mae_percentage_points": float(np.mean(np.abs(test_y)) * 100),
        })
    total_test = sum(fold["test_rows"] for fold in folds)
    report = {
        "schema": 1, "created_at": datetime.now(timezone.utc).isoformat(),
        "data_through": status.get("dataThrough"), "market_generated_at": market["generatedAt"], "engine": "LightGBM",
        "lightgbm_version": lgb.__version__, "features": FEATURES, "parameters": PARAMS,
        "boosting_rounds": 50, "target": "5-session close-to-close return",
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
    path = folder / datetime.now(timezone.utc).strftime("lightgbm-%Y%m%dT%H%M%S%fZ.json")
    with path.open("x", encoding="utf8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write(chr(10))
    summary = {key: value for key, value in report.items()
               if key not in ("predictions", "source_sha256")}
    with path.with_suffix(".summary.json").open("x", encoding="utf8") as stream:
        json.dump(summary, stream, indent=2, allow_nan=False)
        stream.write(chr(10))
    print(json.dumps({k: report[k] for k in ("data_through", "stock_count", "sample_rows",
                      "test_rows", "model_mae_percentage_points", "zero_return_mae_percentage_points", "folds")},
                     indent=2))
    print("REPORT=" + str(path))


if __name__ == "__main__":
    main()
