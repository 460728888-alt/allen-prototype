"""Observed mainland index sessions and foreign closes available before the A-share close."""
from bisect import bisect_left, bisect_right
from datetime import date, datetime, timedelta, timezone
import gzip
import json
import os
import uuid
from urllib.parse import quote
from urllib.request import Request, urlopen

import numpy as np
from workstation_data import PRIVATE

FACTORS = {
    "shanghai": ("000001.SS","CNY","Asia/Shanghai"),
    "shenzhen": ("399001.SZ","CNY","Asia/Shanghai"),
    "hongkong": ("^HSI","HKD","Asia/Hong_Kong"),
    "china_etf": ("FXI","USD","America/New_York"),
    "us_equity": ("SPY","USD","America/New_York"),
    "us_volatility": ("^VIX","USD","America/Chicago"),
}
FACTORDIR = PRIVATE / "direction-history" / "market-factors"
MAINLAND = ("shanghai","shenzhen")
MACRO_FACTORS = {symbol.lower():(symbol,"USD","America/New_York")
                 for symbol in ("UUP","CPER","USO","IEF","HYG","GLD")}
FUND_FACTORS = {"fund"+symbol[:6]:(symbol,"CNY","Asia/Shanghai")
                for symbol in ("510050.SS","510300.SS","510500.SS","159915.SZ","159919.SZ","159901.SZ")}
SOURCES = {**FACTORS,**MACRO_FACTORS,**FUND_FACTORS}


def snapshot(name, through):
    symbol,currency,zone = SOURCES[name]
    file = FACTORDIR / (through+"-"+name+".json.gz")
    if not file.exists():
        FACTORDIR.mkdir(parents=True,exist_ok=True)
        start=int(datetime(2011,10,1,tzinfo=timezone.utc).timestamp())
        end=int((datetime.fromisoformat(through).replace(tzinfo=timezone.utc)+timedelta(days=1)).timestamp())
        last=None
        for host in ("query1.finance.yahoo.com","query2.finance.yahoo.com"):
            url=f"https://{host}/v8/finance/chart/{quote(symbol,safe='')}?period1={start}&period2={end}&interval=1d"
            tmp=file.with_suffix("."+uuid.uuid4().hex+".tmp")
            try:
                with urlopen(Request(url,headers={"User-Agent":"Mozilla/5.0 AllenStockResearch/1.0"}),timeout=30) as r:
                    item=json.load(r)["chart"]["result"][0]
                meta=item["meta"]
                if (meta["symbol"]!=symbol or meta["currency"]!=currency or meta["exchangeTimezoneName"]!=zone
                    or not item.get("timestamp")):
                    raise ValueError(f"{symbol} metadata differs: {meta.get('symbol')} {meta.get('currency')} {meta.get('exchangeTimezoneName')}")
                with gzip.open(tmp,"wt",encoding="utf8",compresslevel=3) as out:
                    json.dump({"url":url,"fetched":datetime.now(timezone.utc).isoformat(),"chart":item},out,
                              allow_nan=False,separators=(",",":"))
                try:
                    os.link(tmp,file)
                except FileExistsError:
                    pass
                break
            except (OSError,KeyError,ValueError,TypeError,IndexError) as exc:
                last=exc
            finally:
                tmp.unlink(missing_ok=True)
        else:
            raise RuntimeError("Missing source for "+name) from last
    with gzip.open(file,"rt",encoding="utf8") as stream:
        chart=json.load(stream)["chart"]
    if (chart["meta"]["symbol"],chart["meta"]["currency"],chart["meta"]["exchangeTimezoneName"])!=(symbol,currency,zone):
        raise ValueError("Source identity changed")
    rows=[]
    eastern_asia=zone in ("Asia/Shanghai","Asia/Hong_Kong")
    for ts,c in zip(chart["timestamp"],chart["indicators"]["quote"][0]["close"],strict=True):
        # US daily bars are timestamped at the regular opening, whose UTC date equals the US session date.
        zone=timezone(timedelta(hours=8)) if eastern_asia else timezone.utc
        day=datetime.fromtimestamp(ts,zone).date().isoformat()
        if day<=through and c is not None and np.isfinite(c) and c>0:
            rows.append((day,c))
    days=[d for d,_ in rows]
    if not days or days!=sorted(set(days)):
        raise ValueError("Missing, unordered or duplicate factor dates for "+name)
    return days,np.array([c for _,c in rows],dtype=float)


def observed_sessions(factors, calendar, through):
    sh,sz=[set(factors[n][0]) for n in MAINLAND]
    verified={d for d in calendar if "2024-01-01"<=d<=through}
    for ds in (sh,sz):
        if {d for d in ds if "2024-01-01"<=d<=through}!=verified:
            raise ValueError("Index dates differ from the workstation exchange calendar")
    early={d for d in sh|sz if "2012-01-01"<=d<"2024-01-01"}
    # A day on either trading tape counts as a session. Never compress a one-sided gap.
    return sorted(early),len([d for d in early if d not in sh or d not in sz])


def known_moves(series, origin, mainland):
    dates,price=series
    i=(bisect_right if mainland else bisect_left)(dates,origin)-1
    if i<60 or (date.fromisoformat(origin)-date.fromisoformat(dates[i])).days>12:
        return np.full(5,np.nan)
    return np.array([*(price[i]/price[i-h]-1 for h in (1,5,20,60)),
                     np.std(np.diff(np.log(price[i-20:i+1])))])


if __name__=="__main__":
    from workstation_data import active_site
    data=active_site()/"data"
    current=json.loads((data/"status.json").read_bytes())["dataThrough"]
    factors={n:snapshot(n,current) for n in FACTORS}
    print({n:(v[0][0],v[0][-1],len(v[0])) for n,v in factors.items()})
    calendar=json.loads((data/"calendar.json").read_bytes())["sessions"]
    dates,unmatched=observed_sessions(factors,calendar,current)
    print(len(dates),"sessions before 2024;",unmatched,"one-sided index dates")
