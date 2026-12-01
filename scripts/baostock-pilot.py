import json
import socket
from pathlib import Path
from statistics import median
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import baostock as bs

# Two known failures, four hash-selected failures, and two exchange/board controls.
SYMBOLS = (
    "300750.SZ", "002384.SZ", "001400.SZ", "300413.SZ",
    "002179.SZ", "301029.SZ", "600519.SS", "688981.SS",
)
START, THROUGH = "2025-05-31", "2026-12-01"
KEYS = ("date", "code", "open", "high", "low", "close", "volume", "amount", "adjustflag", "tradestatus", "isST")


def price_volume(raw):
    values = tuple(float(raw[key]) for key in ("open", "high", "low", "close", "volume"))
    if not all(v > 0 and v < float("inf") for v in values):
        raise ValueError("invalid_price_or_volume")
    op, hi, lo, cl, _ = values
    if hi < max(op, lo, cl) or lo > min(op, hi, cl):
        raise ValueError("invalid_ohlc")
    return values


def tencent(symbol, official_days):
    code = ("sh" if symbol.endswith(".SS") else "sz") + symbol[:6]
    variable = "allen_raw_kline"
    params = urlencode({"_var": variable, "param": f"{code},day,{START},{THROUGH},640,",
                        "r": "0.8205512681390605"})
    endpoint = "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get"
    req = Request(endpoint + "?" + params, headers={"User-Agent": "Mozilla/5.0 AllenPublicResearch/1",
                                                      "Referer": "https://gu.qq.com/"})
    with urlopen(req, timeout=10) as response:
        payload = response.read(2_000_001)
    if len(payload) > 2_000_000:
        raise ValueError("response_too_large")
    text = payload.decode("utf-8").strip()
    if text.startswith(variable + "="):
        text = text[len(variable) + 1:].removesuffix(";")
    parsed = json.loads(text)
    if parsed["code"] != 0 or not isinstance(parsed["data"][code]["day"], list):
        raise ValueError("bad_tencent_raw_payload")
    volume_unit = 1 if symbol.startswith(("688", "689")) else 100
    out = {}
    for raw in parsed["data"][code]["day"]:
        date, op, cl, hi, lo, volume = raw[:6]
        if date < START or date > THROUGH:
            continue
        if date in out or date not in official_days:
            raise ValueError("invalid_or_duplicate_tencent_session")
        out[date] = price_volume({"open": op, "high": hi, "low": lo, "close": cl, "volume": float(volume) * volume_unit})
    return out


def baostock(symbol, official_days):
    code = ("sh." if symbol.endswith(".SS") else "sz.") + symbol[:6]
    query = bs.query_history_k_data_plus(code, ",".join(KEYS), start_date=START, end_date=THROUGH,
                                        frequency="d", adjustflag="3")
    if query.error_code != "0":
        raise RuntimeError(f"baostock_query_{query.error_code}")
    if list(query.fields) != list(KEYS):
        raise ValueError("baostock_fields_mismatch")
    result = {}
    while query.next():
        row = dict(zip(KEYS, query.get_row_data()))
        date = row["date"]
        if (row["code"] != code or date in result or date not in official_days or row["adjustflag"] != "3"
                or row["tradestatus"] not in ("0", "1") or row["isST"] not in ("0", "1")):
            raise ValueError("baostock_symbol_date_or_status_not_verified")
        if row["tradestatus"] == "0":
            result[date] = {"tradestatus": "0", "isST": row["isST"]}
            continue
        values = price_volume(row)
        amount = float(row["amount"])
        average_fill = amount / values[-1]
        if not values[2] * .995 <= average_fill <= values[1] * 1.005:
            raise ValueError("baostock_amount_volume_units_unverified")
        result[date] = {"tradestatus": "1", "isST": row["isST"], "pricesAndShares": values, "amount": amount}
    return result


def compare(first, second, dates):
    counts = {"matchedPriceAndVolumeSessions": 0, "matchedPriceSessions": 0, "firstFailure": None}
    for date in reversed(dates):
        tx, confirmed = first.get(date), second.get(date)
        if not tx or not confirmed or confirmed["tradestatus"] != "1":
            counts["firstFailure"] = {"date": date, "reason": "missing_or_suspended"}
            break
        bs = confirmed["pricesAndShares"]
        if any(abs(a - b) > .005 for a, b in zip(tx[:4], bs[:4])):
            counts["firstFailure"] = {"date": date, "reason": "price_disagreement"}
            break
        counts["matchedPriceSessions"] += 1
        if abs(tx[-1] - bs[-1]) > max(100, max(tx[-1], bs[-1]) * .001):
            if counts["firstFailure"] is None:
                counts["firstFailure"] = {"date": date, "reason": "volume_disagreement", "tencentShares": tx[-1], "baoStockShares": bs[-1]}
        if counts["firstFailure"] is None:
            counts["matchedPriceAndVolumeSessions"] += 1
    return counts


def main():
    socket.setdefaulttimeout(8)
    calendar = json.loads(Path("data/calendar.json").read_text(encoding="utf-8"))
    dates = [d for d in calendar["sessions"] if START <= d <= THROUGH]
    result = {"through": THROUGH, "requested": list(SYMBOLS), "stocks": [], "confirmedLiveCoverage": False}
    out = Path("baostock-evidence")
    out.mkdir()
    public_rows = {}
    try:
        login = bs.login()
        if login.error_code != "0":
            raise RuntimeError(f"baostock_login_{login.error_code}")
        result["state"] = "received"
        for symbol in SYMBOLS:
            try:
                second = baostock(symbol, dates)
                public_rows[symbol] = second
                first = tencent(symbol, dates)
                result["stocks"].append({"symbol": symbol, "state": "received", **compare(first, second, dates),
                                         "baostockLatest": second.get(THROUGH), "tencentLatest": first.get(THROUGH),
                                         "fetchedRawRows": len(second), "suspended": sum(v["tradestatus"] == "0" for v in second.values()),
                                         "stRows": sum(v["isST"] == "1" for v in second.values())})
            except Exception as error:
                result["stocks"].append({"symbol": symbol, "state": "failed", "reason": f"{type(error).__name__}: {error}"[:160]})
    except Exception as error:
        result.update({"state": "failed", "reason": f"{type(error).__name__}: {error}"[:160]})
    finally:
        (out / "report.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        (out / "raw-proof.json").write_text(json.dumps(public_rows, allow_nan=False) + "\n", encoding="utf-8")
        print("BAOSTOCK_PILOT " + json.dumps(result, ensure_ascii=False))
        if result["state"] == "received":
            bs.logout()


if __name__ == "__main__":
    main()
