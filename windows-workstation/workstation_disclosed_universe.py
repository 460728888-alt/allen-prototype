"""Reconstruct an annual A-share research universe using original ETF annual reports."""
import hashlib
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
from functools import partial
from pathlib import Path
from urllib.request import Request,urlopen
from uuid import uuid4

from pypdf import PdfReader

from workstation_data import PRIVATE
from workstation_direction_history import LONG_CACHE,LONG_PERIOD,archive,ensure_history
from workstation_early_history import sha
from workstation_forward import create_once,read


ROOT=PRIVATE/"direction-history"/"disclosed-csi500"
PDFS=ROOT/"reports"
PRICES=ROOT/"prices-20120101-20261204"
DESIGN=ROOT/"design.json"
INPUTS=ROOT/"sources.json"
PERIOD=("2012-01-01","2026-12-05")
META="https://api.fund.eastmoney.com/f10/JJGG?fundcode=510500&pageIndex=1&pageSize=150&type=3"
KNOWN={
    2013:("2014-03-27","https://static.cninfo.com.cn/finalpage/2014-03-27/63735943.PDF"),
    2016:("2017-03-30","https://static.cninfo.com.cn/finalpage/2017-03-30/1203234762.PDF"),
    2019:("2020-03-30","https://www.sse.com.cn/disclosure/fund/announcement/c/2020-03-30/510500_2019_n.pdf"),
    2021:("2022-03-31","https://www.sse.com.cn/disclosure/fund/announcement/c/new/2022-03-31/510500_20220331_1_3qPQoPDA.pdf"),
    2025:("2026-03-31","https://www.sse.com.cn/disclosure/fund/announcement/c/new/2026-03-31/510500_20260331_Q394.pdf"),
}


def fetch(url):
    headers={"User-Agent":"Mozilla/5.0","Referer":"https://fundf10.eastmoney.com/"}
    with urlopen(Request(url,headers=headers),timeout=25) as response:
        return response.read(25*1024*1024)


def holdings(path,year):
    text="\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
    compact=re.sub(r"\s+","",text)
    if not all(s in compact for s in ("510500",str(year)+"年年度报告","南方基金","中证500交易型开放式指数证券投资基金")):
        raise ValueError(f"Unverified identity in year {year}")
    a=list(re.finditer(r"(?m)^\s*8\.3\.1\s+",text))[-1].end()
    stop=re.search(r"(?m)^\s*8\.3\.2\s+",text[a:])
    if stop is None:
        raise ValueError(f"Incomplete index holdings section in {year}")
    table=text[a:a+stop.start()]
    rows=re.findall(r"(?m)^\s*(\d{1,4})\s+(\d{6})\s+",table)
    if not 440<=len(rows)<=550 or [int(r) for r,_ in rows]!=list(range(1,len(rows)+1)):
        raise ValueError(f"Nonconsecutive portfolio ranks in {year}: {len(rows)} rows")
    names=[s+(".SS" if s[0]=="6" else ".SZ") for _,s in rows]
    if len(names)!=len(set(names)) or any(not re.fullmatch(r"(?:60|68|30|00)\d{4}",s) for _,s in rows):
        raise ValueError(f"Unsupported or duplicate security in {year}")
    return sorted(names)


def register():
    if not DESIGN.exists():
        PDFS.mkdir(exist_ok=True,parents=True)
        raw=fetch(META)
        announcements=json.loads(raw)
        if announcements["ErrCode"]!=0 or len(announcements["Data"])!=announcements["TotalCount"]:
            raise ValueError("Incomplete announcement list")
        refs={k:dict(date=d,url=u) for k,(d,u) in KNOWN.items()}
        for r in announcements["Data"]:
            title=re.sub(r"\s+","",r["TITLE"])
            m=re.fullmatch(r"中证500交易型开放式指数证券投资基金(20\d{2})年年度报告",title)
            if not m:
                continue
            year=int(m[1])
            if not 2013<=year<=2025:
                continue
            if r["FUNDCODE"]!="510500" or not re.fullmatch(r"AN\d{18}",r["ID"]):
                raise ValueError("Unexpected disclosure index")
            ref=refs.setdefault(year,dict(date=r["PUBLISHDATEDesc"],url="https://pdf.dfcfw.com/pdf/H2_"+r["ID"]+"_1.pdf"))
            ref["date"]=max(ref["date"],r["PUBLISHDATEDesc"])
        if set(refs)!=set(range(2013,2026)):
            raise ValueError("Missing one or more annual portfolio snapshots")
        def document(year):
            ref=refs[year];path=PDFS/f"{year}.pdf"
            if not path.exists():
                payload=fetch(ref["url"])
                if not payload.startswith(b"%PDF"):
                    raise ValueError(f"Annual report {year} is unavailable")
                tmp=PDFS/(uuid4().hex+".tmp");tmp.write_bytes(payload);os.replace(tmp,path)
            return str(year),dict(**ref,sha256=sha(path),members=holdings(path,year))
        with ThreadPoolExecutor(max_workers=3) as pool:
            portfolios=dict(pool.map(document,sorted(refs)))
        create_once(DESIGN,dict(registered=datetime.now(timezone.utc).isoformat(),reports=portfolios,
                                meta=hashlib.sha256(raw).hexdigest(),sourceIndex=META,
                                universe="Most recent disclosed year-end index-investment portfolio; effective strictly after publication.",
                                training="Historical constituent membership on every training origin. No requirement to survive to 2026.",
                                evaluation=["2016-01-01","2026-11-27"],horizon=5,threshold=.5,
                                models=["conditional-stock-rank-v1","calendar-breadth-bag-v1","neural-breadth-shrink-v1"],
                                refit=35,pricePeriod=list(PERIOD),priceMissing="keep unmatched names in coverage; no replacement"))
    plan=read(DESIGN)
    if any(sha(PDFS/(str(y)+".pdf"))!=d["sha256"] for y,d in plan["reports"].items()):
        raise ValueError("A disclosed historical portfolio publication changed")
    return plan


def prepare():
    plan=register()
    if not INPUTS.exists():
        names=sorted(set().union(*(set(p["members"]) for p in plan["reports"].values())))
        PRICES.mkdir(exist_ok=True,parents=True)
        for _ in range(2):
            missing=[s for s in names if not archive(s,PRICES).is_file()]
            if not missing:
                break
            print("Requesting full-period prices for",len(missing),"disclosed securities",flush=True)
            ensure_history(missing,PRICES,PERIOD)
        # A missing/delisted current quote may still have older data in verified long-period archives.
        # Use one archive throughout each symbol's lifetime; never splice price levels from two adjustment vintages.
        fallback=[PRIVATE/"direction-history"/"etf-20131231"/"prices",LONG_CACHE]
        files={}
        for s in names:
            for folder in (PRICES,*fallback):
                path=archive(s,folder)
                if path.is_file():
                    files[s]=dict(file=path.relative_to(PRIVATE).as_posix(),sha256=sha(path),
                                  period=list(PERIOD if folder==PRICES else LONG_PERIOD))
                    break
        create_once(INPUTS,dict(design=sha(DESIGN),files=files,missing=sorted(set(names)-files.keys()),symbols=names))
    receipt=read(INPUTS)
    if (receipt["design"]!=sha(DESIGN) or set(receipt["symbols"])!=set(receipt["files"])|set(receipt["missing"])
            or set(receipt["files"])&set(receipt["missing"]) or
            any(sha(PRIVATE/r["file"])!=r["sha256"] for r in receipt["files"].values())):
        raise ValueError("Disclosed-universe price manifest changed")
    return plan,receipt


if __name__=="__main__":
    p,r=prepare()
    print("Annual reports",len(p["reports"]),"securities",len(r["symbols"]),"archived",len(r["files"]),"unavailable",len(r["missing"]))
