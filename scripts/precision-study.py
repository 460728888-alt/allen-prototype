import argparse
import json
import os
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

FEATURES = [
    "eligible", "confirmed", "score", "strength", "priorRise", "pullback", "volumeRatio", "rangeRatio",
    "width", "gap", "held", "ret1", "ret5", "ret20", "relative20", "ma20Distance", "dayVolumeRatio",
    "index5", "index20", "breadth",
]
PERIODS = {
    "train": ("2021-01-01", "2022-12-31"),
    "tune": ("2023-01-01", "2023-12-31"),
    "check": ("2024-01-01", "2024-12-31"),
    "review": ("2025-01-01", "2025-12-31"),
}
COST, STRESS = .003, .006
QUANTILES = (.50, .65, .80, .90)
BLOCK, REPLICATES, SEED = 10, 2000, 20261201
TARGET, MIN_COMPLETED, MIN_QUARTERS = .70, 40, 3


def read_inputs(csv_path, meta_path):
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta["sourceRun"] != 42733142406 or meta["sourceArtifact"] != 13726081098 or meta["excludedFinalTest"] is not True:
        raise ValueError("Frozen experiment provenance required")
    dates = meta["datesByPartition"]
    frame = pd.read_csv(csv_path, dtype={k: str for k in ("symbol", "date", "partition", "outcome")}, low_memory=False)
    required = set(FEATURES) | {"symbol", "date", "partition", "outcome", "gross", "indexGross", "delayed", "adverse"}
    if required - set(frame.columns):
        raise ValueError("Missing columns: " + ",".join(sorted(required - set(frame.columns))))
    if not set(frame["partition"]).issubset(PERIODS) or not set(frame["outcome"]).issubset({"completed", "notEntered", "unresolved"}):
        raise ValueError("Unexpected partition or outcome")
    if not frame["symbol"].str.fullmatch(r"\d{6}\.(SS|SZ)").fillna(False).all() or frame.duplicated(["date", "symbol"]).any():
        raise ValueError("Invalid or duplicate stock-date rows")
    for key, (start, end) in PERIODS.items():
        ordered = dates[key]
        if (not ordered or sorted(set(ordered)) != ordered
            or not all(isinstance(day, str) and start <= day <= end for day in ordered)
            or not set(frame.loc[frame["partition"].eq(key), "date"]).issubset(ordered)):
            raise ValueError("Invalid frozen calendar " + key)
        if int(frame["partition"].eq(key).sum()) != meta["coverage"][key]["rows"]:
            raise ValueError("Candidate coverage differs from metadata")
    numeric = set(FEATURES) | {"gross", "indexGross", "adverse", "delayed"}
    for col in numeric:
        frame[col] = pd.to_numeric(frame[col], errors="raise").replace([np.inf, -np.inf], np.nan)
    for col in ("eligible", "confirmed", "held"):
        if not frame[col].isin([0, 1]).all():
            raise ValueError("Invalid binary column " + col)
    if not ((frame["eligible"] == 1) | (frame["confirmed"] == 1)).all():
        raise ValueError("Unexpected background rows")
    complete = frame["outcome"].eq("completed")
    if frame.loc[complete, "gross"].isna().any() or frame.loc[~complete, "gross"].notna().any():
        raise ValueError("Outcomes do not agree with returns")
    return frame, meta


def choose_top(frame, column, permitted=None, threshold=None):
    pool = frame if permitted is None else frame.loc[permitted]
    pool = pool.loc[pool[column].notna()]
    if threshold is not None:
        pool = pool.loc[pool[column] >= threshold]
    return pool.sort_values(["date", column, "symbol"], ascending=[True, False, True]).drop_duplicates("date", keep="first")


def number(value):
    return float(value) if pd.notna(value) and np.isfinite(value) else None


def interval(returns, dates, *, event=True):
    if not returns.index.is_unique or not set(returns.index).issubset(dates):
        raise ValueError("Comparison dates must be unique and in the frozen calendar")
    values = returns.reindex(dates).to_numpy(dtype=float)
    known = np.isfinite(values)
    result = {"low": None, "high": None, "dates": int(known.sum()), "blockSessions": BLOCK}
    if known.sum() < 20 or len(dates) // BLOCK < 8:
        return result
    if event:
        values = np.where(known, values > 0, np.nan)
    rng = np.random.default_rng(SEED)
    blocks = int(np.ceil(len(dates) / BLOCK))
    points = (rng.integers(len(dates), size=(REPLICATES, blocks, 1)) + np.arange(BLOCK)) % len(dates)
    paths = values[points.reshape(REPLICATES, -1)[:, :len(dates)]]
    counts = np.isfinite(paths).sum(axis=1)
    usable = counts > 0
    if usable.sum() < REPLICATES * .95:
        return result
    lo, hi = np.quantile(np.nansum(paths[usable], axis=1) / counts[usable], [.025, .975])
    return {**result, "low": float(lo), "high": float(hi)}


def summarize(picks, dates, current=None, detail=True):
    complete = picks.loc[picks["outcome"].eq("completed")]
    net = complete["gross"] - COST
    stress = complete["gross"] - STRESS
    quarters = pd.PeriodIndex(complete["date"], freq="Q")
    paired_index = complete.loc[complete["indexGross"].notna()]
    result = {
        "sessions": len(dates), "selected": int(len(picks)), "completed": int(len(complete)),
        "notEntered": int(picks["outcome"].eq("notEntered").sum()),
        "unresolved": int(picks["outcome"].eq("unresolved").sum()),
        "delayed": int(complete["delayed"].eq(1).sum()), "completedQuarters": len(set(quarters)),
        "coverage": len(picks) / len(dates),
        "grossUp": number(complete["gross"].gt(0).mean()), "win30": number(net.gt(0).mean()),
        "win60": number(stress.gt(0).mean()), "meanNet30": number(net.mean()), "meanNet60": number(stress.mean()),
        "meanLoss30": number(net[net <= 0].mean()), "worstNet30": number(net.min()), "medianNet30": number(net.median()),
        "adverseObserved": int(complete["adverse"].count()), "worstAdverse": number(complete["adverse"].min()),
        "indexMatches": int(len(paired_index)),
        "excessVsIndexSameWindow": number((paired_index["gross"] - paired_index["indexGross"]).mean()),
        "winsPerSelected": float(net.gt(0).sum() / len(picks)) if len(picks) else None,
    }
    if detail:
        by_date = pd.Series(net.to_numpy(dtype=float), index=complete["date"], dtype=float)
        result["win30Interval95"] = interval(by_date, dates)
        result["quarterly"] = {}
        for quarter in sorted({pd.Period(day, freq="Q") for day in dates}):
            group = net[np.asarray(quarters == quarter, dtype=bool)]
            selected = int((pd.PeriodIndex(picks["date"], freq="Q") == quarter).sum())
            result["quarterly"][str(quarter)] = {"selected": selected, "completed": int(len(group)),
                                                "win30": number(group.gt(0).mean()), "meanNet30": number(group.mean())}
        if current is not None:
            base = current.loc[current["outcome"].eq("completed")].set_index("date")["gross"] - COST
            difference = by_date.subtract(base).dropna()
            result["sameDayCurrent"] = {"pairs": int(len(difference)), "meanDifference": number(difference.mean()),
                                        "interval95": interval(difference, dates, event=False)}
    return result


def has_support(metrics):
    return (metrics["completed"] >= MIN_COMPLETED and metrics["completedQuarters"] >= MIN_QUARTERS
            and metrics["coverage"] >= .10 and metrics["unresolved"] <= .05 * metrics["selected"])


def meets_target(metrics):
    return (has_support(metrics) and metrics["win30"] is not None and metrics["win30"] >= TARGET
            and metrics["meanNet60"] is not None and metrics["meanNet60"] > 0)


def fit_models(train):
    samples = train.loc[train["outcome"].eq("completed")]
    target = samples["gross"].gt(COST).astype(int)
    if min(int(target.eq(1).sum()), int(target.eq(0).sum())) < 40:
        raise ValueError("Insufficient training labels")
    models = {
        "logistic": make_pipeline(SimpleImputer(strategy="median", add_indicator=True, keep_empty_features=True),
                                  StandardScaler(), LogisticRegression(C=.25, max_iter=500, random_state=SEED)),
        "shallowTree": HistGradientBoostingClassifier(max_iter=100, learning_rate=.05, max_leaf_nodes=7,
                                                      min_samples_leaf=60, l2_regularization=1,
                                                      random_state=SEED, early_stopping=False),
    }
    for model in models.values():
        model.fit(samples[FEATURES], target)
    return models


def predict(frame, model):
    if frame.empty:
        return frame.assign(rankScore=pd.Series(dtype=float))
    return frame.assign(rankScore=model.predict_proba(frame[FEATURES])[:, 1])


def choose_model(models, tune, dates):
    trials = []
    for name, model in models.items():
        ranked = choose_top(predict(tune, model), "rankScore")
        if ranked.empty:
            continue
        for quantile in QUANTILES:
            value = float(ranked["rankScore"].quantile(quantile))
            metrics = summarize(ranked.loc[ranked["rankScore"] >= value], dates, detail=False)
            trials.append({"model": name, "quantile": quantile, "threshold": value,
                           "metrics": metrics, "tuneTargetMet": bool(meets_target(metrics))})
    supported = [trial for trial in trials if has_support(trial["metrics"])]
    def priority(trial):
        m = trial["metrics"]
        win = m["win30"] if m["win30"] is not None else -1
        edge = m["meanNet60"] if m["meanNet60"] is not None else -1
        return (trial["tuneTargetMet"], win, edge, m["completed"], -trial["quantile"], trial["model"])
    if not trials:
        return None, []
    lock = max(supported or trials, key=priority)
    return {key: lock[key] for key in ("model", "quantile", "threshold", "tuneTargetMet")}, trials


def evaluate(frame, dates, models, lock):
    selections = {
        "current": choose_top(frame, "score", permitted=frame["eligible"].eq(1)),
        "twoDayConfirmation": choose_top(frame, "dayVolumeRatio", permitted=frame["confirmed"].eq(1)),
        "relativeStrength": choose_top(frame, "relative20", permitted=frame["eligible"].eq(1)),
    }
    if lock is not None:
        selections["locked"] = choose_top(predict(frame, models[lock["model"]]), "rankScore", threshold=lock["threshold"])
    return {name: summarize(picks, dates, selections["current"] if name != "current" else None)
            for name, picks in selections.items()}, selections


def passes_check(metrics, lock):
    win_low = metrics["win30Interval95"]["low"]
    paired_low = metrics["sameDayCurrent"]["interval95"]["low"]
    return bool(lock["tuneTargetMet"] and meets_target(metrics) and win_low is not None and win_low >= TARGET
                and paired_low is not None and paired_low >= 0)


def write_json(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def pct(value):
    return "待核验" if value is None else f"{100 * value:.2f}%"


def make_summary(report):
    labels = {"current": "原首页榜首", "twoDayConfirmation": "先整理再等放量确认",
              "relativeStrength": "按相对指数强弱", "locked": "锁定模型与门槛"}
    years = {"tune": "2023 选型", "check": "2024 留出", "review": "2025 复核"}
    lines = [
        "## 五个交易日的扣费盈利率", "",
        "次交易日开盘入场，第五个交易日计划收盘退出。每种做法每天最多选一只，允许整天无信号。",
        "只用 2021–2022 年拟合，再用 2023 年选择模型和门槛。2024 和 2025 年原样检查。", "",
        "| 时段 | 做法 | 完成／信号／交易日 | 未入场／退出未决 | 扣费盈利率 | 日期分块95%区间 | 平均净收益 | 0.60%成本净收益 | 最差单笔 |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for period, group in report["results"].items():
        for label, m in group.items():
            ci = m["win30Interval95"]
            band = "样本不足" if ci["low"] is None else pct(ci["low"]) + " 至 " + pct(ci["high"])
            lines.append(f"| {years[period]} | {labels[label]} | {m['completed']}／{m['selected']}／{m['sessions']} | "
                         f"{m['notEntered']}／{m['unresolved']} | {pct(m['win30'])} | {band} | "
                         f"{pct(m['meanNet30'])} | {pct(m['meanNet60'])} | {pct(m['worstNet30'])} |")
    lines += ["", "是否通过稳定达到 70% 的研究门槛：" + ("通过" if report["checkPassed"] else "未通过"), "",
              "历史股票名单不完整。成交以日线估算。盈利率只按有完整出入场估算的信号，覆盖和未决记录另列。",
              "2025 年已有历史研究结果，作为复核。2026 年封存行情未读取。", ""]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser()
    for arg in ("csv", "meta", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    args.output.mkdir()
    frame, meta = read_inputs(args.csv, args.meta)
    dates = meta["datesByPartition"]
    split = {key: frame.loc[frame["partition"].eq(key)] for key in PERIODS}
    models = fit_models(split["train"])
    lock, trials = choose_model(models, split["tune"], dates["tune"])
    write_json(args.output / "precision-lock.json", {"lock": lock, "trials2023": trials, "features": FEATURES, "quantiles": QUANTILES})
    results, rows = {}, []
    for key in ("tune", "check", "review"):
        results[key], selections = evaluate(split[key], dates[key], models, lock)
        for method, picks in selections.items():
            rows.append(picks.assign(method=method))
    pd.concat(rows, ignore_index=True).to_csv(args.output / "selected-observations.csv", index=False)
    report = {"sourceRun": meta["sourceRun"], "sourceArtifact": meta["sourceArtifact"],
              "requested": meta["requested"], "received": meta["received"], "features": FEATURES,
              "trainCompleted": int(split["train"]["outcome"].eq("completed").sum()), "coverage": meta["coverage"],
              "lock": lock, "checkPassed": bool(lock and passes_check(results["check"]["locked"], lock)),
              "results": results, "final2026Used": False, "probabilityPublication": False}
    write_json(args.output / "precision-report.json", report)
    summary = make_summary(report)
    (args.output / "summary.md").write_text(summary, encoding="utf-8")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as file:
            file.write(summary)
    print("PRECISION_STUDY " + json.dumps(report, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
