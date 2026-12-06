"""Freeze the public price inputs for three previously unscored calendar years."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from functools import partial
from datetime import date
from urllib.request import Request,urlopen
from urllib.parse import urlencode
import gzip
import hashlib
import json

from workstation_data import PRIVATE,active_site
from workstation_direction_history import CACHE,LONG_CACHE,archive,download
from workstation_forward import create_once,read

# Include January closes so every December forecast can mature within this archive.
PERIOD=("2006-01-01","2012-02-01")
YEARS=(2009,2010,2011)
FOLDER=PRIVATE/"direction-history"/"20060101-20120131"
INDICES=("000001.SS","399001.SZ")


def first_trade(symbol):
    for folder in (LONG_CACHE,CACHE):
        path=archive(symbol,folder)
        if path.exists():
            with gzip.open(path,"rt",encoding="utf8") as stream:
                meta=json.load(stream)["chart"]["meta"]
            if meta["symbol"]!=symbol:
                raise ValueError("Listing identity mismatch")
            stamp=meta.get("firstTradeDate")
            if stamp:
                return datetime.fromtimestamp(stamp,timezone.utc).date().isoformat()
    return None


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def listing_audit(receipt,inputs):
    path=receipt.with_name(receipt.name.replace(".sources.json",".listings.json"))
    if not path.exists():
        endpoint="https://datacenter-web.eastmoney.com/api/data/v1/get"
        symbols=inputs["symbols"]; found={}
        for start in range(0,len(symbols),50):
            chunk=symbols[start:start+50]
            codes=[s.replace(".SS",".SH") for s in chunk]
            filters="(SECUCODE in ("+",".join('"'+s+'"' for s in codes)+"))"
            query=urlencode(dict(reportName="RPT_F10_BASIC_ORGINFO",columns="SECUCODE,LISTING_DATE",filter=filters,pageSize=100))
            with urlopen(Request(endpoint+"?"+query,headers={"User-Agent":"Mozilla/5.0"}),timeout=15) as f:
                response=json.load(f)
            data=response.get("result")
            if not response.get("success") or not data or data["pages"]!=1 or len(data["data"])!=data["count"]:
                raise ValueError("Could not check historical listing coverage")
            for row in data["data"]:
                code=row["SECUCODE"]
                s=code.replace(".SH",".SS")
                if code not in codes or s in found:
                    raise ValueError("Unexpected listing record")
                if row.get("LISTING_DATE"):
                    found[s]=date.fromisoformat(row["LISTING_DATE"][:10]).isoformat()
        create_once(path,dict(inputSha256=sha(receipt),table="RPT_F10_BASIC_ORGINFO",endpoint=endpoint,dates=found))
    evidence=read(path)
    if evidence["inputSha256"]!=sha(receipt):
        raise ValueError("Listing cohort differs from the historical archive")
    dates=evidence["dates"]
    absent=set(inputs["symbols"])-set(inputs["included"])
    later={s for s in absent if s in dates and dates[s]>f"{YEARS[-1]}-12-31"}
    missing_early={s for s in absent if s in dates and s not in later}
    return dict(sourceSha256=sha(path),archived=len(inputs["included"]),verifiedLater=len(later),
                missingEarly=sorted(missing_early),unverified=sorted(absent-later-missing_early))


def prepare(symbols):
    folder=FOLDER/"indices"
    folder.mkdir(parents=True,exist_ok=True)
    cohort=hashlib.sha256(",".join(symbols).encode()).hexdigest()[:20]
    path=FOLDER/(cohort+".sources.json")
    if not path.exists():
        for symbol in INDICES:
            if not download(symbol,folder,PERIOD):
                raise ValueError("Historical index unavailable: "+symbol)
        listings={s:first_trade(s) for s in symbols}
        later=[s for s,date in listings.items() if date and date>f"{YEARS[-1]}-12-31"]
        eligible=sorted(set(symbols)-set(later))
        with ThreadPoolExecutor(max_workers=4) as pool:
            ok=list(pool.map(partial(download,folder=FOLDER,period=PERIOD),eligible))
        missing=[s for s,flag in zip(eligible,ok,strict=True) if not flag]
        # Do not silently omit a company known to have traded during the evaluation.
        unexpectedly_missing=[s for s in missing if listings[s] is not None]
        if unexpectedly_missing:
            raise ValueError("Unresolved historical prices for known listings: "+",".join(unexpectedly_missing))
        included=[s for s,flag in zip(eligible,ok,strict=True) if flag]
        if not included:
            raise ValueError("No historical stock inputs")
        files=[archive(s,FOLDER) for s in included]+[archive(s,folder) for s in INDICES]
        create_once(path,dict(symbols=symbols,included=included,laterListings=later,unresolved=missing,
                              years=YEARS,period=PERIOD,files={p.relative_to(FOLDER).as_posix():sha(p) for p in files}))
    doc=read(path)
    if doc["symbols"]!=symbols or doc["years"]!=list(YEARS) or any(sha(FOLDER/name)!=digest for name,digest in doc["files"].items()):
        raise ValueError("Sealed historical prices changed")
    return path,doc


if __name__=="__main__":
    market=read(active_site()/"data/market.json")
    symbols=sorted(s["symbol"] for s in market["stocks"] if s["data"]["state"]=="ok")
    _,data=prepare(symbols)
    print("Historical universe",len(symbols),"archived",len(data["included"]),"later listings",len(data["laterListings"]),"unresolved",len(data["unresolved"]))
