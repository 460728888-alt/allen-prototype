"""Separate, listing-date-checked archives for the 2004–2005 market-timing challenge."""
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import hashlib

from workstation_data import PRIVATE,active_site
from workstation_direction_history import archive,download
from workstation_early_history import INDICES,listing_audit,prepare,sha
from workstation_forward import create_once,read

PERIOD=("2000-01-01","2006-02-01")
ROOT=PRIVATE/"direction-history"/"20000101-20060131"


def prepare_trend_history(symbols):
    early,info=prepare(symbols)
    listing_audit(early,info)
    listings=early.with_name(early.name.replace(".sources.json",".listings.json"))
    dates=read(listings)["dates"]
    if set(dates)!=set(symbols):
        raise ValueError("Incomplete listing-date evidence for the timing challenge")
    eligible=[s for s in symbols if dates[s]<"2006-01-01"]
    folder=ROOT/"indices"
    folder.mkdir(parents=True,exist_ok=True)
    cohort=hashlib.sha256(",".join(symbols).encode()).hexdigest()[:20]
    receipt=ROOT/(cohort+".sources.json")
    if not receipt.exists():
        for s in INDICES:
            if not download(s,folder,PERIOD):
                raise ValueError("Missing historical exchange index "+s)
        with ThreadPoolExecutor(max_workers=4) as pool:
            flags=list(pool.map(partial(download,folder=ROOT,period=PERIOD),eligible))
        if not all(flags):
            raise ValueError("Missing price tape for known historical listing: "+",".join(s for s,ok in zip(eligible,flags) if not ok))
        files=[archive(s,ROOT) for s in eligible]+[archive(s,folder) for s in INDICES]
        create_once(receipt,dict(symbols=symbols,included=eligible,later=len(symbols)-len(eligible),period=PERIOD,
                                 listingsSha256=sha(listings),files={p.relative_to(ROOT).as_posix():sha(p) for p in files}))
    doc=read(receipt)
    if (doc["symbols"]!=symbols or doc["included"]!=eligible or doc["listingsSha256"]!=sha(listings)
            or any(sha(ROOT/name)!=digest for name,digest in doc["files"].items())):
        raise ValueError("Historical market-timing sources changed")
    return receipt,doc


if __name__=="__main__":
    market=read(active_site()/"data/market.json")
    symbols=sorted(s["symbol"] for s in market["stocks"] if s["data"]["state"]=="ok")
    _,doc=prepare_trend_history(symbols)
    print("Historical listing coverage",len(doc["included"]),doc["later"])
