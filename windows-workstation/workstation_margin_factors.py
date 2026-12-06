"""Archive and align historical aggregate margin trading balances to forecast origins."""
from bisect import bisect_left,bisect_right
from datetime import date, datetime, timezone
import gzip
import json
import os
from urllib.parse import urlencode
from urllib.request import Request,urlopen
import uuid

import numpy as np
from workstation_data import PRIVATE

DIRECTORY=PRIVATE/"direction-history"/"margin-factors"
FIELDS=("RZYE","RZMRE","RZCHE","RQYE","LTSZ")


def snapshot(through):
    path=DIRECTORY/(through+".json.gz")
    if not path.exists():
        DIRECTORY.mkdir(parents=True,exist_ok=True)
        params=dict(reportName="RPTA_RZRQ_LSHJ",columns="DIM_DATE,"+",".join(FIELDS),
                    sortColumns="DIM_DATE",sortTypes="1",pageSize=500,filter=f"(DIM_DATE<='{through}')")
        endpoint="https://datacenter-web.eastmoney.com/api/data/v1/get"
        rows=[]
        page=1
        while True:
            url=endpoint+"?"+urlencode({**params,"pageNumber":page})
            req=Request(url,headers={"User-Agent":"Mozilla/5.0 AllenStockResearch/1.0",
                                     "Referer":"https://data.eastmoney.com/rzrq/"})
            with urlopen(req,timeout=25) as r:
                response=json.load(r)
            if not response.get("success"):
                raise ValueError("Margin data request failed")
            content=response["result"]
            rows.extend(content["data"])
            if page>=content["pages"]:
                if len(rows)!=content["count"]:
                    raise ValueError("Incomplete margin archive")
                break
            page+=1
        days=[r["DIM_DATE"][:10] for r in rows]
        if not days or days!=sorted(set(days)) or days[-1]>through:
            raise ValueError("Dated margin rows are inconsistent")
        tmp=path.with_suffix("."+uuid.uuid4().hex+".tmp")
        try:
            with gzip.open(tmp,"wt",encoding="utf8",compresslevel=3) as f:
                json.dump(dict(source=endpoint,query=params,through=through,fetched=datetime.now(timezone.utc).isoformat(),
                               rows=rows),f,separators=(",",":"),allow_nan=False)
            os.replace(tmp,path)
        finally:
            tmp.unlink(missing_ok=True)
    with gzip.open(path,"rt",encoding="utf8") as stream:
        data=json.load(stream)
    if data["through"]!=through or data["query"]["reportName"]!="RPTA_RZRQ_LSHJ":
        raise ValueError("Margin archive metadata mismatch")
    return [r["DIM_DATE"][:10] for r in data["rows"]],np.array([[r[k] for k in FIELDS] for r in data["rows"]],float)


def known_margin(series,sessions,origin):
    day_index=bisect_left(sessions,origin)-2
    dates,values=series
    if day_index<0:
        return np.full(11,np.nan)
    cutoff=sessions[day_index]
    i=bisect_right(dates,cutoff)-1
    if i<60 or (date.fromisoformat(cutoff)-date.fromisoformat(dates[i])).days>10:
        return np.full(11,np.nan)
    values=values[i-60:i+1]
    with np.errstate(invalid="ignore",divide="ignore"):
        balance,buy,repay,short,cap=values.T
        net=(buy-repay)/balance
        features=[balance[-1]/balance[-1-n]-1 for n in (1,5,20,60)]
        features.extend([net[-1],net[-5:].mean(),net[-20:].mean(),
                         buy[-1]/balance[-1],short[-1]/balance[-1],balance[-1]/cap[-1],
                         balance[-1]/cap[-1]-(balance[-21]/cap[-21])])
    return np.where(np.isfinite(features),features,np.nan)
