"""Exercise local model runtimes with the published A-share daily bars."""
import argparse
import json
import os
import sys
from pathlib import Path
from workstation_data import active_site, CHRONOS_REVISION

import numpy as np

ROOT = Path(__file__).resolve().parent
STOCKS = active_site() / "data" / "stocks"


def load_bars(symbol):
    with (STOCKS / f"{symbol}.json").open(encoding="utf-8") as stream:
        data = json.load(stream)
    return [row for row in data["history"] if row.get("complete") and row["close"] > 0]


def validate_forecast_data(stock, status, calendar, now):
    date = now.date().isoformat()
    sessions = calendar.get("sessions", [])
    if not calendar.get("validFrom", "") <= date <= calendar.get("validThrough", ""):
        raise ValueError("Trading calendar expired")
    if not sessions or sessions != sorted(set(sessions)):
        raise ValueError("Trading calendar is invalid")
    eligible = [day for day in sessions if day < date or
                (day == date and (now.hour, now.minute) >= (15, 5))]
    if not eligible:
        raise ValueError("Trading calendar has no preceding session")
    expected = eligible[-1]
    quality = stock.get("data", {})
    if (status.get("state") not in ("ok", "partial") or
            quality.get("state") != "ok" or quality.get("complete") is not True or
            stock.get("dataThrough") != expected or status.get("dataThrough") != expected or
            not stock.get("generatedAt") or stock.get("generatedAt") != status.get("generatedAt")):
        raise ValueError("Stock data is incomplete, stale, or from a different batch")
    history = stock.get("history", [])[-512:]
    if len(history) < 100:
        raise ValueError("Not enough daily history")
    dates = [row.get("date") for row in history]
    if not all(isinstance(day, str) for day in dates) or dates[-1] != expected:
        raise ValueError("Daily history dates are invalid")
    required = [day for day in sessions if dates[0] <= day <= expected]
    if dates != required:
        raise ValueError("Daily history has missing, duplicated, or out-of-order sessions")
    prices = []
    for row in history:
        price = row.get("close")
        if (not row.get("complete") or row.get("missingSession") or
                isinstance(price, bool) or not isinstance(price, (int, float)) or
                not np.isfinite(price) or price <= 0):
            raise ValueError("Daily history contains an invalid bar")
        prices.append(float(price))
    return prices


def forecast_bars(symbol, holdout=0):
    os.environ["CHRONOS_MODEL"] = "amazon/chronos-bolt-tiny"
    os.environ["CHRONOS_REVISION"] = CHRONOS_REVISION
    sys.path.insert(0, str(ROOT / "AllenPt1/AllenPt1-main"))
    from predictor_service import ForecastRequest, forecast

    if holdout:
        bars = load_bars(symbol)
        training = bars[:-holdout]
        prices = [row["close"] for row in training]
    else:
        from datetime import datetime, timedelta, timezone

        with (STOCKS / f"{symbol}.json").open(encoding="utf-8") as stream:
            stock = json.load(stream)
        with (STOCKS.parent / "status.json").open(encoding="utf-8") as stream:
            status = json.load(stream)
        with (STOCKS.parent / "calendar.json").open(encoding="utf-8") as stream:
            calendar = json.load(stream)
        if stock.get("symbol") != symbol:
            raise InputUnavailable("Stock file contains a different symbol")
        try:
            prices = validate_forecast_data(
                stock, status, calendar, datetime.now(timezone(timedelta(hours=8))))
        except ValueError as exc:
            raise InputUnavailable(str(exc)) from exc
    horizons = [holdout] if holdout else [5, 20, 60]
    result = forecast(ForecastRequest(prices=prices, horizons=horizons))
    if not holdout:
        from predictor_service import pipeline
        device = next(pipeline().model.parameters()).device
        from workstation_forecasts import ADAPTIVE_VERSION, CHRONOS_VERSION, CROSS_VERSION, FLOW_VERSION, MARGIN_VERSION, ONLINE_VERSION, PEER_VERSION, SEQUENCE_VERSION, STOCK_MARGIN_VERSION, breadth_direction, chronos_five, lightgbm_five
        from workstation_forecasts import REGIME_VERSION, DISTRIBUTION_VERSION, FUND_VERSION, HIT_VERSION, EXPOSURE_VERSION, FILING_VERSION, TRANSITION_VERSION, PATH_VERSION, FUTURES_VERSION, RANK_VERSION, TREND_VERSION, BOOST_VERSION, VOTE_VERSION, frozen_stock_rank, frozen_calendar_direction
        study = None
        if len(prices)>=200:
            import torch
            quantiles,_ = pipeline().predict_quantiles(context=torch.tensor(prices[-200:],dtype=torch.float32),
                prediction_length=5,quantile_levels=[.1,.5,.9])
            raw=quantiles[0,4,:].detach().cpu().numpy()
            if not np.isfinite(raw).all() or not raw[0]<=raw[1]<=raw[2]:
                raise ValueError("Invalid five-session quantiles")
            low,mid,high=chronos_five(prices,*map(float,raw))
            study={"version":CHRONOS_VERSION,"days":5,"q10":round(low,4),"medianPrice":round(mid,4),"q90":round(high,4)}
        try:
            median_tree = lightgbm_five(prices,status)
        except (OSError, ValueError, KeyError, ImportError, RuntimeError):
            median_tree = None
        for item in result["horizons"]:
            values = [item[k] for k in ("lowPrice", "lowerMiddlePrice", "medianPrice", "upperMiddlePrice", "highPrice")]
            if not all(np.isfinite(values)) or values != sorted(values):
                raise ValueError("Invalid forecast quantiles")
        return {**result, "symbol": symbol, "dataThrough": stock["dataThrough"], "fiveDayStudy":study,
                "lightgbmFive":median_tree,"breadthDirection":breadth_direction(symbol,status),
                "crossmarketDirection":breadth_direction(symbol,status,CROSS_VERSION),
                "marginDirection":breadth_direction(symbol,status,MARGIN_VERSION),
                "stockMarginDirection":breadth_direction(symbol,status,STOCK_MARGIN_VERSION),
                "adaptiveDirection":breadth_direction(symbol,status,ADAPTIVE_VERSION),
                "peerDirection":breadth_direction(symbol,status,PEER_VERSION),
                "flowDirection":breadth_direction(symbol,status,FLOW_VERSION),
                "onlineDirection":breadth_direction(symbol,status,ONLINE_VERSION),
                "sequenceDirection":breadth_direction(symbol,status,SEQUENCE_VERSION),
                "regimeDirection":breadth_direction(symbol,status,REGIME_VERSION),
                "distributionDirection":breadth_direction(symbol,status,DISTRIBUTION_VERSION),
                "fundDirection":breadth_direction(symbol,status,FUND_VERSION),
                "hitDirection":breadth_direction(symbol,status,HIT_VERSION),
                "exposureDirection":breadth_direction(symbol,status,EXPOSURE_VERSION),
                "filingDirection":breadth_direction(symbol,status,FILING_VERSION),
                "transitionDirection":breadth_direction(symbol,status,TRANSITION_VERSION),
                "pathDirection":breadth_direction(symbol,status,PATH_VERSION),
                "curveDirection":breadth_direction(symbol,status,FUTURES_VERSION),
                "rankDirection":breadth_direction(symbol,status,RANK_VERSION),
                "stockRank":frozen_stock_rank(symbol,status),
                "boostDirection":breadth_direction(symbol,status,BOOST_VERSION),
                "voteDirection":breadth_direction(symbol,status,VOTE_VERSION),
                "calendarDirection":frozen_calendar_direction(symbol,status,calendar["sessions"]),
                "trendDirection":breadth_direction(symbol,status,TREND_VERSION),
                "marketGeneratedAt": status["generatedAt"], "device": device.type, "revision": CHRONOS_REVISION}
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


class InputUnavailable(ValueError):
    """The current market data cannot support this forecast."""


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("model", choices=("chronos", "lightgbm"))
    parser.add_argument("--forecast", metavar="SYMBOL")
    args = parser.parse_args()
    if args.forecast:
        import re

        if args.model != "chronos" or not re.fullmatch(r"\d{6}\.(?:SS|SZ)", args.forecast):
            parser.error("Invalid model or symbol")
        try:
            result = forecast_bars(args.forecast)
        except InputUnavailable as exc:
            print(str(exc), file=sys.stderr)
            sys.exit(3)
    else:
        result = forecast_bars("600036.SS", holdout=5) if args.model == "chronos" else lightgbm()
    print(json.dumps(result, indent=2))
