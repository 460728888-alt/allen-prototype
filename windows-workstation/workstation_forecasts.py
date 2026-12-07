"""Five-session research forecasts shared by walk-forward audits and local inference."""
import hashlib
import json
import numpy as np
from workstation_data import PRIVATE

LGB_VERSION = "return-median-direction-v2"
CHRONOS_VERSION = "five-session-range-v2"
DIRECTION_VERSION = "breadth-calibrated-v1"
CROSS_VERSION = "crossmarket-nested-v1"
MARGIN_VERSION = "crossmarket-margin-v1"
STOCK_MARGIN_VERSION = "stock-margin-nested-v1"
ADAPTIVE_VERSION = "crossmarket-adaptive-v1"
PEER_VERSION = "price-peer-regime-v1"
FLOW_VERSION = "index-session-pressure-v1"
ONLINE_VERSION = "online-two-horizon-v1"
SEQUENCE_VERSION = "temporal-stock-market-v1"
SEQUENCE_METHODS = ("sequence_market","sequence_relative","sequence_direct","ensemble")
REGIME_VERSION = "macro-regime-pooling-v1"
DISTRIBUTION_VERSION = "macro-return-distribution-v1"
FUND_VERSION = "domestic-fund-leadership-v1"
HIT_VERSION = "macro-direction-selection-v1"
EXPOSURE_VERSION = "fixed-market-exposure-v1"
FILING_VERSION = "filing-calibration-v1"
FILING_METHODS = ("exposure_control","unit_residuals","past_calibration","financial_calibration","ensemble")
TRANSITION_VERSION = "breadth-transition-v1"
TRANSITION_METHODS = ("observed_market","observed_groups","ensemble")
PATH_VERSION = "breadth-path-mixture-v1"
FUTURES_VERSION = "if-curve-breadth-v1"
RANK_VERSION = "conditional-stock-rank-v1"
RANK_METHODS = ("transition_control","relative_rank","risk_rank","ensemble")
TREND_VERSION = "index-trend-rank-v1"
TREND_METHODS = ("rank_control","trend_market","trend_rank","ensemble")
BOOST_VERSION = "purged-lambdarank-v1"
BOOST_METHODS = ("rank_control","boost_rank","calibrated_rank","ensemble")
VOTE_VERSION = "matured-market-vote-v1"
VOTE_METHODS = ("rank_control","global_vote","regime_vote","ensemble")
CALENDAR_VERSION = "calendar-breadth-bag-v1"
CALENDAR_METHODS = ("rank_control","calendar_market","calendar_stock","ensemble")


def doubled_ranks(scores):
    from scipy.stats import rankdata
    scores=np.asarray(scores,dtype=float)
    if not np.isfinite(scores).all() or len(scores)>32767:
        raise ValueError("Invalid stock ranking inputs")
    return (2*rankdata(scores,method="average")).astype("<u2")


def ranking_auc(ranks,up):
    up=np.asarray(up,dtype=bool)
    n=int(up.sum()); pairs=n*(len(up)-n)
    if not pairs:
        return None
    return (int(ranks[up].sum())-n*(n+1))/(2*pairs)
PATH_METHODS = ("transition_control","regime_market","regime_groups","ensemble")
FEATURES = ("return_1", "return_5", "return_20", "volatility_20", "range_position",
            "relative_volatility", "mean_distance", "return_10")


def price_features(windows):
    """Each row ends at its forecast origin and contains exactly 21 closes."""
    prices = np.atleast_2d(np.asarray(windows, dtype=float))
    if prices.shape[1] != 21:
        raise ValueError("Expected 21 observed closes")
    current = prices[:, -1]
    changes = prices[:, 1:] / prices[:, :-1] - 1
    vol = changes.std(axis=1)
    low = prices.min(axis=1)
    span = prices.max(axis=1) - low
    location = np.divide(current - low, span, out=np.full(len(prices), 0.5), where=span > 0)
    return np.column_stack((changes[:, -1], current / prices[:, -6] - 1, current / prices[:, 0] - 1,
                            vol, location, changes[:, -5:].std(axis=1) / np.maximum(vol, .001),
                            current / prices.mean(axis=1) - 1, current / prices[:, -11] - 1))


def chronos_five(prices, lower, median, upper):
    """Shrink the five-day median and compare model widths with recent five-day moves."""
    history = np.asarray(prices[-125:], dtype=float)
    last = history[-1]
    returns = history[5:] / history[:-5] - 1
    q10, middle, q90 = np.quantile(returns, [.1, .5, .9])
    center = last + .25 * (median - last)
    lo = center - max(median - lower, last * (middle - q10))
    hi = center + max(upper - median, last * (q90 - middle))
    return max(0., float(lo)), float(center), float(hi)


def fit_path(batch):
    key = hashlib.sha256(batch.encode()).hexdigest()
    return PRIVATE / "model-audits" / f"{LGB_VERSION}-{key}.fit.json"


def direction_path(batch,version=DIRECTION_VERSION):
    key = hashlib.sha256(batch.encode()).hexdigest()
    return PRIVATE / "model-audits" / f"direction-{version}-{key}.json"


def breadth_direction(symbol, status, version=DIRECTION_VERSION):
    try:
        report = json.loads(direction_path(status["generatedAt"],version).read_bytes())
        if (report["version"]!=version or report["batch"]!=status["generatedAt"]
            or report["origin"]!=status["dataThrough"] or report["fitThrough"]>report["origin"]):
            return None
        for row in report["predictions"]:
            if row["symbol"]==symbol and row["direction"] in (-1,1):
                return "up" if row["direction"]==1 else "down"
    except (OSError, ValueError, TypeError, KeyError):
        # Optional batch research can be unavailable while the core models remain usable.
        return None
    return None


def frozen_calendar_direction(symbol,status,sessions):
    from datetime import date,datetime
    try:
        origin=date.fromisoformat(status["dataThrough"]).isoformat()
        index=sessions.index(origin)
        ledger=json.loads((PRIVATE/"model-audits"/f"forward-{CALENDAR_VERSION}-{origin}.json").read_bytes())
        if (ledger["version"]!=CALENDAR_VERSION or ledger["marketGeneratedAt"]!=status["generatedAt"]
                or ledger["origin"]!=origin or ledger["due"]!=sessions[index+5]):
            return None
        sealed=datetime.fromisoformat(ledger["asOf"])
        close=datetime.fromisoformat(origin+"T15:05:00+08:00")
        open_cutoff=datetime.fromisoformat(sessions[index+1]+"T09:15:00+08:00")
        if not close<=sealed<open_cutoff:
            return None
        directions={row["symbol"]:row["direction"] for row in ledger["predictions"]}
        if (len(directions)!=len(ledger["predictions"]) or len(directions)!=ledger["stocks"]
                or type(directions[symbol])!=int or directions[symbol] not in (-1,1)):
            return None
        return "up" if directions[symbol]==1 else "down"
    except (OSError,ValueError,TypeError,KeyError,IndexError):
        return None


def frozen_stock_rank(symbol,status):
    from datetime import date
    try:
        origin=date.fromisoformat(status["dataThrough"]).isoformat()
        ledger=json.loads((PRIVATE/"model-audits"/f"forward-{RANK_VERSION}-{origin}.json").read_bytes())
        if ledger["version"]!=RANK_VERSION or ledger["marketGeneratedAt"]!=status["generatedAt"] or ledger["origin"]!=origin:
            return None
        rows=ledger["predictions"]
        scores={r["symbol"]:r["rankScore"] for r in rows}
        if len(scores)!=len(rows) or len(rows)!=ledger["stocks"] or any(not 0<=x<=1 for x in scores.values()):
            return None
        score=scores[symbol]
        first=1+sum(x>score for x in scores.values())
        return dict(first=first,last=first+sum(x==score for x in scores.values())-1,stocks=len(rows),origin=origin,due=ledger["due"])
    except (OSError,ValueError,TypeError,KeyError):
        return None


def load_tree_fit(status):
    import lightgbm as lgb
    file = fit_path(status["generatedAt"])
    if not file.exists():
        return None
    fit = json.loads(file.read_bytes())
    if (fit["version"] != LGB_VERSION or fit["market_generated_at"] != status["generatedAt"]
            or fit["data_through"] != status["dataThrough"] or fit["features"] != list(FEATURES)
            or fit["latest_label"] > status["dataThrough"]):
        return None
    if hashlib.sha256(fit["model"].encode()).hexdigest() != fit["sha256"]:
        raise ValueError("Invalid LightGBM artifact digest")
    tree = fit["direction_model"]
    if hashlib.sha256(tree.encode()).hexdigest() != fit["direction_sha256"]:
        raise ValueError("Invalid direction model digest")
    return lgb.Booster(model_str=fit["model"]), lgb.Booster(model_str=tree), fit["weight"]


def lightgbm_five(prices, status):
    fit = load_tree_fit(status)
    if fit is None:
        return None
    model, direction, weight = fit
    vector = price_features(prices[-21:])
    value = float(model.predict(vector, num_threads=2)[0]) * weight if weight else 0.
    score = float(direction.predict(vector,num_threads=2)[0])
    if not 0 <= score <= 1:
        raise ValueError("Invalid direction score")
    if not np.isfinite(value) or value <= -1:
        raise ValueError("Invalid return forecast")
    return {"version":LGB_VERSION, "days":5, "medianPrice":round(prices[-1]*(1+value),4),
            "expectedReturnPct":round(value*100,3), "weight":weight,
            "direction":"up" if score>.5 else "down" if score<.5 else "flat"}
