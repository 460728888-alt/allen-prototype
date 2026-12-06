"""Repeatable rolling-origin Chronos research on saved public daily bars."""
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from workstation_data import active_site, CHRONOS_REVISION
from workstation_forecasts import CHRONOS_VERSION, chronos_five

ROOT = Path(__file__).resolve().parent
os.environ.setdefault("HF_HOME", str(ROOT / "runtime" / "huggingface"))
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ["CHRONOS_MODEL"] = "amazon/chronos-bolt-tiny"
os.environ["CHRONOS_REVISION"] = CHRONOS_REVISION
os.environ.setdefault("OMP_NUM_THREADS", "4")

import numpy as np
import torch

sys.path.insert(0, str(ROOT / "AllenPt1" / "AllenPt1-main"))
from predictor_service import pipeline

DATA = active_site() / "data"
OFFSETS = range(40, 0, -5)


def read_json(path):
    payload = path.read_bytes()
    return json.loads(payload), hashlib.sha256(payload).hexdigest()


def main():
    calendar, calendar_hash = read_json(DATA / "calendar.json")
    status, status_hash = read_json(DATA / "status.json")
    market, market_hash = read_json(DATA / "market.json")
    if market["generatedAt"] != status["generatedAt"] or market["dataThrough"] != status["dataThrough"]:
        raise ValueError("Inconsistent market and status")
    sessions = calendar["sessions"]
    if sessions != sorted(set(sessions)):
        raise ValueError("Invalid exchange calendar")
    cases = []
    sources = {}
    # Deterministic order independent of prices and outcomes. Balance Shanghai and Shenzhen.
    eligible = [s["symbol"] for s in market["stocks"] if s["data"]["state"] == "ok"]
    ordered = sorted(eligible, key=lambda s: hashlib.sha256(("chronos-v1|" + s).encode()).digest())
    sizes = {"SS": 0, "SZ": 0}
    for symbol in ordered:
        exchange = symbol[-2:]
        if sizes[exchange] >= 32:
            continue
        stock, digest = read_json(DATA / "stocks" / (symbol + ".json"))
        if (stock.get("data", {}).get("state") != "ok" or
                stock.get("dataThrough") != status.get("dataThrough") or
                stock.get("generatedAt") != status.get("generatedAt")):
            raise ValueError("Data quality or batch mismatch for " + symbol)
        history = stock["history"]
        full = history[-(200 + max(OFFSETS)):]
        if (len(full) < 200 + max(OFFSETS) or [r["date"] for r in full] != sessions[
                sessions.index(status["dataThrough"])-len(full)+1:sessions.index(status["dataThrough"])+1]
                or any(r.get("missingSession") or not r.get("complete") or not isinstance(r.get("close"), (int, float))
                       or isinstance(r["close"], bool) or not np.isfinite(r["close"]) or r["close"] <= 0 for r in full)):
            continue
        sizes[exchange] += 1
        sources[symbol] = digest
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
    if not cases:
        raise ValueError("No eligible complete windows")
    predictions = []
    for start in range(0, len(cases), 32):
        context = torch.tensor([c["prices"] for c in cases[start:start + 32]], dtype=torch.float32)
        quantiles, _ = pipeline().predict_quantiles(
            context=context, prediction_length=5, quantile_levels=[0.1, 0.5, 0.9])
        predictions.extend(quantiles[:, 4, :].detach().cpu().numpy())
    results = []
    for case, triplet in zip(cases, predictions, strict=True):
        low, prediction, high = map(float, triplet)
        if not np.isfinite(triplet).all() or not low <= prediction <= high:
            raise ValueError("Invalid model quantiles")
        last = case["prices"][-1]
        actual = case["actual"]
        revised_low, revised_mid, revised_high = chronos_five(case["prices"],low,prediction,high)
        def interval_score(lo,hi):
            return (hi-lo+10*max(lo-actual,0)+10*max(actual-hi,0))/last*100
        results.append({
            "symbol": case["symbol"], "origin": case["origin"], "outcome": case["outcome"],
            "last_close": last, "actual_close": actual, "predicted_median": float(prediction),
            "q10": low, "q90": high, "covered": low <= actual <= high,
            "model_absolute_error_pct_of_origin": abs(float(prediction) - actual) / last * 100,
            "baseline_absolute_error_pct_of_origin": abs(last - actual) / last * 100,
            "revised_q10":revised_low,"revised_median":revised_mid,"revised_q90":revised_high,
            "revised_error":abs(revised_mid-actual)/last*100,"revised_covered":revised_low<=actual<=revised_high,
            "revised_width":(revised_high-revised_low)/last*100,"raw_width":(high-low)/last*100,
            "revised_interval_score":interval_score(revised_low,revised_high),"raw_interval_score":interval_score(low,high),
        })
    report = {
        "schema": 1, "created_at": datetime.now(timezone.utc).isoformat(),
        "model": os.environ["CHRONOS_MODEL"], "model_revision":CHRONOS_REVISION, "horizon_sessions": 5,
        "context_sessions": 200, "snapshot_data_through": status["dataThrough"],
        "market_generated_at": market["generatedAt"], "stock_count": len(sources), "exchanges": sizes,
        "device": next(pipeline().model.parameters()).device.type, "torch_version": str(torch.__version__),
        "sample_selection": "First 32 symbols by fixed SHA256 order per exchange with 240 consecutive valid closes; eight 5-session origins",
        "limitations": [
            "Current adjusted historical data, not archived as-of each origin.",
            "The pretrained model's training cutoff has not been verified.",
            "Small selected sample; no fees, slippage, or trading strategy is evaluated.",
        ],
        "sha256": {"calendar": calendar_hash, "status": status_hash, "market": market_hash, "stocks": sources},
        "method_version":CHRONOS_VERSION,
        "five_day_research":{k:float(np.mean([r[k] for r in results])) for k in
            ("revised_error","revised_covered","revised_width","raw_width","revised_interval_score","raw_interval_score")},
        "interval_coverage": sum(row["covered"] for row in results) / len(results),
        "observations": len(results),
        "model_mae_pct_of_origin": float(np.mean([r["model_absolute_error_pct_of_origin"] for r in results])),
        "baseline_mae_pct_of_origin": float(np.mean([r["baseline_absolute_error_pct_of_origin"] for r in results])),
        "results": results,
    }
    folder = ROOT / "workstation-private" / "model-audits"
    folder.mkdir(parents=True, exist_ok=True)
    name = datetime.now(timezone.utc).strftime("chronos-%Y%m%dT%H%M%S%fZ.json")
    path = folder / name
    temp = path.with_suffix(".tmp")
    try:
        with temp.open("x", encoding="utf8") as stream:
            json.dump(report, stream, indent=2, allow_nan=False)
        os.replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)
    print(json.dumps({"report": str(path), "observations": len(results),
                      "model_mae_pct_of_origin": report["model_mae_pct_of_origin"],
                      "baseline_mae_pct_of_origin": report["baseline_mae_pct_of_origin"]}, indent=2))


if __name__ == "__main__":
    main()
