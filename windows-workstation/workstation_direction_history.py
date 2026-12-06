"""Cache an earlier, fixed research period for the current public stock universe."""
import gzip
import json
import os
import re
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from datetime import datetime, timezone
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from workstation_data import PRIVATE

CACHE = PRIVATE / "direction-history" / "20240101-20251110"
PERIOD = ("2024-01-01", "2025-11-11")  # Provider uses an exclusive end date.
LONG_PERIOD = ("2012-01-01", "2024-01-01")
LONG_CACHE = PRIVATE / "direction-history" / "20120101-20231231"


def archive(symbol, folder=CACHE):
    if not re.fullmatch(r"\d{6}\.(SS|SZ)", symbol):
        raise ValueError("Unexpected stock symbol")
    return folder / (symbol + ".json.gz")


def download(symbol, folder=CACHE, period=PERIOD):
    path = archive(symbol,folder)
    if path.is_file():
        return True
    bounds = [int(datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp()) for day in period]
    for attempt, host in enumerate(("query1.finance.yahoo.com", "query2.finance.yahoo.com")):
        url = (f"https://{host}/v8/finance/chart/{symbol}?period1={bounds[0]}&period2={bounds[1]}"
               "&interval=1d&events=history")
        req = Request(url, headers={"User-Agent": "Mozilla/5.0 AllenStockResearch/1.0"})
        tmp = path.with_suffix("." + uuid.uuid4().hex + ".tmp")
        try:
            with urlopen(req, timeout=18) as response:
                item = json.load(response)["chart"]["result"][0]
            meta = item["meta"]
            if meta["symbol"] != symbol or meta["currency"] != "CNY" or meta["exchangeTimezoneName"] != "Asia/Shanghai":
                raise ValueError("Archive identity mismatch")
            times = item["timestamp"]
            quote = item["indicators"]["quote"][0]
            adj = item["indicators"]["adjclose"][0]["adjclose"]
            if not times or len(adj) != len(times) or any(len(quote[k]) != len(times) for k in ("close","open","high","low","volume")):
                raise ValueError("Incomplete archive columns")
            with gzip.open(tmp, "wt", encoding="utf8",compresslevel=3) as stream:
                json.dump({"source":url,"fetched":datetime.now(timezone.utc).isoformat(),"chart":item},stream,
                          allow_nan=False,separators=(",",":"))
            os.replace(tmp,path)
            return True
        except (OSError, KeyError, TypeError, ValueError, IndexError) as exc:
            if isinstance(exc,HTTPError) and exc.code==429:
                time.sleep(10)
            elif not attempt:
                time.sleep(.5)
        finally:
            tmp.unlink(missing_ok=True)
    return False


def ensure_history(symbols, folder=CACHE, period=PERIOD):
    folder.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as workers:
        flags = list(workers.map(partial(download,folder=folder,period=period), symbols))
    return sum(flags)


if __name__ == "__main__":
    from workstation_data import active_site
    market = json.loads((active_site() / "data/market.json").read_bytes())
    symbols = sorted({r["symbol"] for r in market["stocks"] if r["data"]["state"]=="ok"})
    print("Cached historical series:",ensure_history(symbols),"/",len(symbols))
