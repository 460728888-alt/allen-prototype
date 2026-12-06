"""Repeatable rolling-origin Chronos research on saved public daily bars."""
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.environ.setdefault("HF_HOME", str(ROOT / "runtime" / "huggingface"))
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("CHRONOS_MODEL", "amazon/chronos-bolt-tiny")
os.environ.setdefault("OMP_NUM_THREADS", "4")

import numpy as np
import torch

sys.path.insert(0, str(ROOT / "AllenPt1" / "AllenPt1-main"))
from predictor_service import pipeline

DATA = ROOT / "allen-prototype" / "allen-prototype-main" / "data"
SYMBOLS = ("600036.SS", "600519.SS", "601318.SS")
OFFSETS = (20, 15, 10, 5)


def read_json(path):
    payload = path.read_bytes()
    return json.loads(payload), hashlib.sha256(payload).hexdigest()


def main():
    calendar, calendar_hash = read_json(DATA / "calendar.json")
    status, status_hash = read_json(DATA / "status.json")
    sessions = calendar["sessions"]
    if sessions != sorted(set(sessions)):
        raise ValueError("Invalid exchange calendar")
    cases = []
    sources = {}
    for symbol in SYMBOLS:
        stock, digest = read_json(DATA / "stocks" / (symbol + ".json"))
        sources[symbol] = digest
        if (stock.get("data", {}).get("state") != "ok" or
                stock.get("dataThrough") != status.get("dataThrough") or
                stock.get("generatedAt") != status.get("generatedAt")):
            raise ValueError("Data quality or batch mismatch for " + symbol)
        history = stock["history"]
        for offset in OFFSETS:
            index = len(history) - offset - 1
            window = history[index - 199:index + 6]
            if len(window) != 205:
                raise ValueError("Insufficient context for " + symbol)
            dates = [bar.get("date") for bar in window]
            expected = [day for day in sessions if dates[0] <= day <= dates[-1]]
            if dates != expected:
                raise ValueError("Missing or duplicate session for " + symbol)
            if any(not bar.get("complete") or bar.get("missingSession") or
                   not isinstance(bar.get("close"), (int, float)) or
                   isinstance(bar.get("close"), bool) or
                   not np.isfinite(bar["close"]) or bar["close"] <= 0 for bar in window):
                raise ValueError("Invalid bar for " + symbol)
            cases.append({"symbol": symbol, "origin": dates[199], "outcome": dates[204],
                          "prices": [bar["close"] for bar in window[:200]],
                          "actual": window[204]["close"]})
    context = torch.tensor([case["prices"] for case in cases], dtype=torch.float32)
    quantiles, _ = pipeline().predict_quantiles(
        context=context, prediction_length=5, quantile_levels=[0.5])
    predictions = quantiles[:, 4, 0].detach().cpu().numpy()
    results = []
    for case, prediction in zip(cases, predictions):
        if not np.isfinite(prediction):
            raise ValueError("Non-finite model output")
        last = case["prices"][-1]
        actual = case["actual"]
        results.append({
            "symbol": case["symbol"], "origin": case["origin"], "outcome": case["outcome"],
            "last_close": last, "actual_close": actual, "predicted_median": float(prediction),
            "model_absolute_error_pct_of_origin": abs(float(prediction) - actual) / last * 100,
            "baseline_absolute_error_pct_of_origin": abs(last - actual) / last * 100,
        })
    report = {
        "schema": 1, "created_at": datetime.now(timezone.utc).isoformat(),
        "model": os.environ["CHRONOS_MODEL"], "horizon_sessions": 5,
        "context_sessions": 200, "snapshot_data_through": status["dataThrough"],
        "sample_selection": "three stocks selected by current quality, four origins per stock",
        "limitations": [
            "Current adjusted historical data, not archived as-of each origin.",
            "The pretrained model's training cutoff has not been verified.",
            "Small selected sample; no fees, slippage, or trading strategy is evaluated.",
        ],
        "sha256": {"calendar": calendar_hash, "status": status_hash, "stocks": sources},
        "observations": len(results),
        "model_mae_pct_of_origin": float(np.mean([r["model_absolute_error_pct_of_origin"] for r in results])),
        "baseline_mae_pct_of_origin": float(np.mean([r["baseline_absolute_error_pct_of_origin"] for r in results])),
        "results": results,
    }
    folder = ROOT / "workstation-private" / "model-audits"
    folder.mkdir(parents=True, exist_ok=True)
    name = datetime.now(timezone.utc).strftime("chronos-%Y%m%dT%H%M%S%fZ.json")
    path = folder / name
    with path.open("x", encoding="utf8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write(chr(10))
    print(json.dumps({"report": str(path), "observations": len(results),
                      "model_mae_pct_of_origin": report["model_mae_pct_of_origin"],
                      "baseline_mae_pct_of_origin": report["baseline_mae_pct_of_origin"]}, indent=2))


if __name__ == "__main__":
    main()
