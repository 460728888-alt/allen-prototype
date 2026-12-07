"""Register two disclosed ETF portfolios before retrieving prices for external validation."""
import hashlib
import os
import re
from datetime import datetime
from urllib.request import Request,urlopen
from uuid import uuid4

from workstation_data import PRIVATE, active_site
from workstation_direction_history import archive, ensure_history
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION, RANK_VERSION, direction_path
from workstation_forward import CHINA, create_once, read

ROOT = PRIVATE / "direction-history" / "etf-20231231"
PRICES = ROOT / "prices-20200101-20261204"
PERIOD = ("2020-01-01", "2026-12-05")
WINDOWS = [["2024-04-01", "2024-12-31"], ["2025-01-01", "2025-12-31"], ["2026-01-01", "2026-11-30"]]
URLS = {
    "510300": "https://www.sse.com.cn/disclosure/fund/announcement/c/new/2024-03-30/510300_20240330_437H.pdf",
    "512100": "https://www.sse.com.cn/disclosure/fund/announcement/c/new/2024-03-30/512100_20240330_Y64O.pdf",
}
PDF_HASHES={"510300":"cbe1900cb617a67a804dc463e6658f662917b04361266bef51b7bd139a6433be",
            "512100":"cb3160f886046dd04a193dfb2e5cbc2ec4aa1f422e08430d1726ec37490a14f0"}
REGISTER = ROOT / "transfer-design-v1.json"
RECEIPT = ROOT / "transfer-inputs-v1.json"


def index_holdings(pdf, expected):
    from pypdf import PdfReader
    text = "\n".join(page.extract_text() or "" for page in PdfReader(pdf).pages)
    start = list(re.finditer(r"(?m)^8\.3\.1\s+", text))[-1].end()
    stop = re.search(r"(?m)^8\.3\.2\s+", text[start:]).start()
    rows = re.findall(r"(?m)^\s*(\d{1,4})\s+(\d{6})\s+", text[start:start+stop])
    if [int(rank) for rank, _ in rows] != list(range(1, expected + 1)):
        raise ValueError("Incomplete index-investment table")
    codes = [code for _, code in rows]
    if len(set(codes)) != expected or any(not re.fullmatch(r"(?:60|68|00|30)\d{4}", code) for code in codes):
        raise ValueError("Unexpected securities in index-investment table")
    return sorted(code + (".SS" if code[0] == "6" else ".SZ") for code in codes)


def register():
    if REGISTER.is_file():
        saved=read(REGISTER)
        if any(sha(ROOT/(k+".pdf"))!=PDF_HASHES[k] or p["pdfSha256"]!=PDF_HASHES[k]
               for k,p in saved["portfolios"].items()):
            raise ValueError("Registered ETF publication changed")
        return saved
    ROOT.mkdir(parents=True,exist_ok=True)
    batch = read(active_site() / "data/status.json")["generatedAt"]
    model = direction_path(batch, CALENDAR_VERSION).with_suffix(".protocol.json")
    control = direction_path(batch, RANK_VERSION).with_suffix(".calls.json")
    training = read(control)["symbols"]
    excluded = set(training)
    portfolios = {}
    for name, size in (("510300", 300), ("512100", 999)):
        path = ROOT / (name + ".pdf")
        if not path.is_file():
            with urlopen(Request(URLS[name],headers={"User-Agent":"Mozilla/5.0"}),timeout=30) as stream:
                raw=stream.read(16*1024*1024)
            if hashlib.sha256(raw).hexdigest()!=PDF_HASHES[name]:
                raise ValueError("Downloaded annual report differs from the registered publication")
            tmp=ROOT/(uuid4().hex+".tmp")
            tmp.write_bytes(raw)
            os.replace(tmp,path)
        if sha(path)!=PDF_HASHES[name]:
            raise ValueError("Annual report checksum differs")
        holdings = index_holdings(path, size)
        choices = set(holdings) - excluded
        order = sorted(choices, key=lambda s: hashlib.sha256(("external-v1|" + s).encode()).digest())
        selected = sorted(order[:192])
        portfolios[name] = dict(url=URLS[name], pdfSha256=sha(path), holdings=holdings,
                                poolExcluded=len(set(holdings) & set(training)), selected=selected)
        excluded.update(selected)
    if not all(p["selected"] for p in portfolios.values()):
        raise ValueError("No disjoint portfolio for transfer validation")
    create_once(REGISTER, dict(version=CALENDAR_VERSION, batch=batch, registered=datetime.now(CHINA).isoformat(),
                               modelProtocolSha256=sha(model), controlCallsSha256=sha(control), windows=WINDOWS,
                               refit=35, threshold=.5, horizon=5, portfolios=portfolios, pricePeriod=PERIOD,
                               selection="lowest 192 SHA256(external-v1|symbol) per disclosed ETF, no replacement",
                               training="original public universe only", target=.60, priceBasis="adjusted close",
                               promotion="research only pending independent historical and settled forward evidence"))
    return read(REGISTER)


def prepare():
    plan = register()
    names = sorted(s for p in plan["portfolios"].values() for s in p["selected"])
    if not RECEIPT.is_file():
        PRICES.mkdir(exist_ok=True, parents=True)
        for attempt in range(2):
            missing = [s for s in names if not archive(s, PRICES).is_file()]
            if not missing:
                break
            print("Download round", attempt+1, "requested", len(missing), flush=True)
            ensure_history(missing, PRICES, PERIOD)
        files = {s: sha(archive(s, PRICES)) for s in names if archive(s, PRICES).exists()}
        create_once(RECEIPT, dict(design=sha(REGISTER), files=files, missing=sorted(set(names)-files.keys())))
    receipt = read(RECEIPT)
    if (receipt["design"] != sha(REGISTER) or set(names) != set(receipt["files"]) | set(receipt["missing"])
            or set(receipt["files"]) & set(receipt["missing"])
            or any(sha(archive(s, PRICES)) != h for s,h in receipt["files"].items())):
        raise ValueError("External validation inputs changed")
    return plan, receipt


if __name__ == "__main__":
    plan, receipt = prepare()
    print("Selected", {name:len(p["selected"]) for name,p in plan["portfolios"].items()},
          "archived", len(receipt["files"]), "missing", len(receipt["missing"]), flush=True)
