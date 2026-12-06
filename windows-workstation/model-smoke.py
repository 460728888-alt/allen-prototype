"""Exercise local model runtimes with the published A-share daily bars."""
import argparse
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
STOCKS = ROOT / "allen-prototype/allen-prototype-main/data/stocks"


def load_bars(symbol):
    with (STOCKS / f"{symbol}.json").open(encoding="utf-8") as stream:
        data = json.load(stream)
    return [row for row in data["history"] if row.get("complete") and row["close"] > 0]


def forecast_bars(symbol, holdout=0):
    sys.path.insert(0, str(ROOT / "AllenPt1/AllenPt1-main"))
    from predictor_service import ForecastRequest, forecast

    bars = load_bars(symbol)
    if not holdout:
        from datetime import datetime, timedelta, timezone

        with (STOCKS / f"{symbol}.json").open(encoding="utf-8") as stream:
            stock = json.load(stream)
        with (STOCKS.parent / "status.json").open(encoding="utf-8") as stream:
            market = json.load(stream)
        with (STOCKS.parent / "calendar.json").open(encoding="utf-8") as stream:
            calendar = json.load(stream)
        today = datetime.now(timezone(timedelta(hours=8)))
        date = today.date().isoformat()
        if not calendar["validFrom"] <= date <= calendar["validThrough"]:
            raise ValueError("Trading calendar expired")
        eligible = [d for d in calendar["sessions"] if d < date or
                    (d == date and (today.hour, today.minute) >= (15, 5))]
        expected = eligible[-1]
        quality = stock.get("data", {})
        if (quality.get("state") != "ok" or quality.get("complete") is not True or
                stock.get("dataThrough") != expected or market.get("dataThrough") != expected):
            raise ValueError("Stock data is incomplete or out of date")
        recent = stock.get("history", [])[-100:]
        if (len(recent) < 100 or any(not row.get("complete") or row.get("missingSession")
                                     for row in recent) or not bars or bars[-1]["date"] != expected):
            raise ValueError("Recent daily history is incomplete")
    training = bars[:-holdout] if holdout else bars
    horizons = [holdout] if holdout else [5, 20, 60]
    result = forecast(ForecastRequest(prices=[row["close"] for row in training], horizons=horizons))
    if not holdout:
        return {**result, "symbol": symbol, "dataThrough": training[-1]["date"]}
    estimate = result["horizons"][0]["medianPrice"]
    assert np.isfinite(estimate)
    return {"model": result["model"], "symbol": symbol,
            "input_through": training[-1]["date"], "actual_date": bars[-1]["date"],
            "estimate": estimate, "actual": bars[-1]["close"],
            "persistence_baseline": training[-1]["close"]}


def lightgbm():
    import lightgbm as lgb

    rows = []
    symbols = ("600036.SS", "600519.SS", "601318.SS")
    for symbol in symbols:
        with (STOCKS / f"{symbol}.json").open(encoding="utf-8") as stream:
            stock = json.load(stream)
        if stock.get("data", {}).get("state") != "ok":
            raise ValueError(f"Data quality is insufficient for {symbol}")
        bars = load_bars(symbol)
        for index in range(20, len(bars) - 5):
            price = bars[index]["close"]
            rows.append((bars[index]["date"], bars[index + 5]["date"],
                         [price / bars[index - lag]["close"] - 1 for lag in (1, 5, 20)],
                         bars[index + 5]["close"] / price - 1))
    dates = sorted({row[0] for row in rows})
    split = dates[int(len(dates) * 0.8)]
    train = [row for row in rows if row[1] < split]
    test = [row for row in rows if row[0] >= split]
    dataset = lgb.Dataset(np.asarray([row[2] for row in train]), label=[row[3] for row in train])
    model = lgb.train({"objective": "regression", "num_threads": 4, "verbosity": -1, "seed": 0},
                      dataset, num_boost_round=40)
    actual = np.asarray([row[3] for row in test])
    prediction = model.predict(np.asarray([row[2] for row in test]), num_threads=4)
    assert np.isfinite(prediction).all()
    return {"symbols": symbols, "sample_selection": "current quality filter; not a historical universe",
            "train_rows": len(train), "test_rows": len(test), "test_from": split,
            "mae_percentage_points": float(abs(prediction - actual).mean() * 100),
            "zero_return_mae_percentage_points": float(abs(actual).mean() * 100)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("model", choices=("chronos", "lightgbm"))
    parser.add_argument("--forecast", metavar="SYMBOL")
    args = parser.parse_args()
    if args.forecast:
        import re

        if args.model != "chronos" or not re.fullmatch(r"\d{6}\.(?:SS|SZ)", args.forecast):
            parser.error("Invalid model or symbol")
        result = forecast_bars(args.forecast)
    else:
        result = forecast_bars("600036.SS", holdout=5) if args.model == "chronos" else lightgbm()
    print(json.dumps(result, indent=2))
