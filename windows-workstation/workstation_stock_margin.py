"""Dated public margin transactions for each stock, with immutable historical inputs."""
from concurrent.futures import ThreadPoolExecutor
import gzip
import json
import os
import re
import time
from urllib.parse import urlencode
from urllib.request import Request,urlopen
import uuid

import numpy as np
from workstation_data import PRIVATE

ROOT=PRIVATE/"direction-history"/"stock-margin"
BASE_END="2026-12-02"
TABLE="RPTA_WEB_RZRQ_GGMX"
ENDPOINT="https://datacenter-web.eastmoney.com/api/data/v1/get"
COLUMNS=("DATE","SCODE","TRADE_MARKET_CODE","RZYE","RZMRE","RZCHE","RQYE","SZ")
EXCHANGE={"069001001001":"SS","069001001006":"SS","069001002001":"SZ","069001002002":"SZ"}


def fetch(filters):
    records=[]
    page=1
    while True:
        params=dict(reportName=TABLE,columns=",".join(COLUMNS),filter=filters,pageNumber=page,
                    pageSize=500,sortColumns="DATE,SCODE",sortTypes="1,1")
        url=ENDPOINT+"?"+urlencode(params)
        for attempt in range(3):
            try:
                req=Request(url,headers={"User-Agent":"Mozilla/5.0 AllenStockResearch/1.0","Referer":"https://data.eastmoney.com/rzrq/"})
                with urlopen(req,timeout=25) as reply:
                    doc=json.load(reply)
                if doc.get("code")==9201 and page==1:
                    return []
                if not doc.get("success"):
                    raise ValueError("Public source returned "+str(doc.get("code")))
                result=doc["result"]
                break
            except (OSError,ValueError):
                if attempt==2:
                    raise
                time.sleep(1.5*(attempt+1))
        records.extend(result["data"])
        if page>=result["pages"]:
            if len(records)!=result["count"]:
                raise ValueError("Stock margin pagination incomplete")
            return records
        page+=1


def save_once(path,filters,symbol=None,repair=False):
    if path.exists() and not repair:
        return
    rows=[]
    seen=set()
    raw=fetch(filters)
    if not symbol and not raw:
        raise ValueError("Daily stock margin publication is not yet available")
    for r in raw:
        suffix=EXCHANGE.get(r["TRADE_MARKET_CODE"])
        if suffix is None:
            continue  # Exchange-listed funds use a different security classification.
        s=r["SCODE"]+"."+suffix
        d=r["DATE"][:10]
        if symbol and s!=symbol or (d,s) in seen:
            raise ValueError("Margin tape identity or date mismatch")
        if symbol and not "2012-01-01"<=d<=BASE_END or not symbol and d!=path.name[:10]:
            raise ValueError("Stock margin date does not match the request")
        seen.add((d,s))
        rows.append([d,s,*[r[k] for k in COLUMNS[3:]]])
    tmp=path.with_suffix("."+uuid.uuid4().hex+".tmp")
    try:
        with gzip.open(tmp,"wt",encoding="utf8",compresslevel=2) as file:
            json.dump(dict(schema=2,source=ENDPOINT,table=TABLE,filters=filters,rows=rows),file,allow_nan=False,separators=(",",":"))
        try:
            if repair:
                os.replace(tmp,path)
            elif os.name=="nt":
                os.rename(tmp,path)
            else:
                os.link(tmp,path)
        except FileExistsError:
            pass
    finally:
        tmp.unlink(missing_ok=True)


def base(symbol):
    if not re.fullmatch(r"\d{6}\.(?:SS|SZ)",symbol):
        raise ValueError("Invalid symbol")
    path=ROOT/(symbol+".json.gz")
    filters=f"""(SCODE="{symbol[:6]}")(DATE>='2012-01-01')(DATE<='{BASE_END}')"""
    repair=False
    if path.exists() and symbol.startswith(("3","688")):
        with gzip.open(path,"rt",encoding="utf8") as f:
            repair=json.load(f).get("schema",1)<2
    save_once(path,filters,symbol,repair)
    return path


def prepare(symbols):
    ROOT.mkdir(parents=True,exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(base,symbols))


def load_panel(symbols,sessions):
    base_files=prepare(symbols)
    dates={d:i for i,d in enumerate(sessions)}
    names={s:j for j,s in enumerate(symbols)}
    values=np.full((len(sessions),len(symbols),5),np.nan,dtype="float32")
    def fill(file):
        with gzip.open(file,"rt",encoding="utf8") as f:
            doc=json.load(f)
        if doc["table"]!=TABLE:
            raise ValueError("Stock margin source mismatch")
        for d,s,*row in doc["rows"]:
            if d in dates and s in names:
                values[dates[d],names[s]]=row
    for file in base_files:
        fill(file)
    for day in sessions[:-2]:
        if day>BASE_END:
            file=ROOT/(day+".json.gz")
            save_once(file,f"(DATE='{day}')")
            fill(file)
    return values


def stock_features(tape,i):
    # At origin i the newest eligible observation is i-2. No stale values are carried forward.
    out=np.full((tape.shape[1],8),np.nan,dtype="float32")
    if i<22:
        return out
    hist=tape[i-22:i-1].astype(float)
    balance,buy,repay,short,cap=np.moveaxis(hist,2,0)
    with np.errstate(invalid="ignore",divide="ignore"):
        flow=(buy-repay)/balance
        metrics=[balance[-1]/balance[-6]-1,balance[-1]/balance[0]-1,flow[-1],
                 flow[-5:].mean(axis=0),flow.mean(axis=0),buy[-1]/balance[-1],
                 short[-1]/balance[-1],balance[-1]/cap[-1]]
    out[:]=np.column_stack(metrics)
    out[~np.isfinite(out)]=np.nan
    return out


if __name__=="__main__":
    from workstation_data import active_site
    m=json.loads((active_site()/"data/market.json").read_bytes())
    print("Stock margin archive files",len(prepare(sorted({s["symbol"] for s in m["stocks"] if s["data"]["state"]=="ok"}))))
