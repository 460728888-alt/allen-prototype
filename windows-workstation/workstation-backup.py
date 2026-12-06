"""Create local backups and rehearse a restore in an isolated directory."""
import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from contextlib import closing
from pathlib import Path

from workstation_data import PRIVATE, ROOT, SITE, active_site
from workstation_direction_history import CACHE, LONG_CACHE
from workstation_market_factors import FACTORDIR, FACTORS
from workstation_margin_factors import DIRECTORY as MARGIN_DIR
from workstation_stock_margin import ROOT as STOCK_MARGIN_DIR, TABLE as STOCK_MARGIN_TABLE

FOLDER = PRIVATE / "backups"
LIVE = ("local-news.json", "local-buy-review-notices.json")
SAFE_PART = re.compile(r'[^<>:"/\\|?*\x00-\x1f]{1,255}\Z')
RESERVED_NAMES = {"CON","PRN","AUX","NUL"} | {f"{prefix}{i}" for prefix in ("COM","LPT") for i in range(1,10)}
NODE = ROOT / "runtime/node-v22.22.0-win-x64/node.exe"
IMPORT_TEST = """
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createPersonalStore} from './personal-store.js';
const dir = process.argv[1];
if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) {
  const payload = fs.readFileSync(path.join(dir,name), 'utf8');
  let saved = null;
  const store = createPersonalStore({storage:{getItem:()=>saved,setItem:(_,v)=>{saved=v;}}});
  store.importJSON(payload);
  const actual = JSON.parse(store.exportJSON()), expected = JSON.parse(payload);
  for (const key of ['research','portfolio','notes','watchlist','riskBudget']) assert.deepEqual(actual[key],expected[key]);
}
"""


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def expected_hash(archive):
    payload = Path(str(archive) + ".sha256.txt").read_bytes()
    encoding = "utf-16" if payload.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    hashes = re.findall(r"\b[0-9a-fA-F]{64}\b", payload.decode(encoding))
    if len(hashes) != 1:
        raise ValueError("Unrecognized backup digest")
    return hashes[0].lower()


def historical_asset(name):
    stock=re.fullmatch(r"direction-history/(?:20120101-20231231|20240101-20251110)/(\d{6}\.(?:SS|SZ))\.json\.gz",name)
    if stock:
        return ("chart",stock[1])
    factor=re.fullmatch(r"direction-history/market-factors/\d{4}-\d{2}-\d{2}-([a-z_]+)\.json\.gz",name)
    if factor and factor[1] in FACTORS:
        return ("chart",FACTORS[factor[1]][0])
    margin=re.fullmatch(r"direction-history/margin-factors/(\d{4}-\d{2}-\d{2})\.json\.gz",name)
    if margin:
        return ("margin",margin[1])
    stock_margin=re.fullmatch(r"direction-history/stock-margin/(\d{6}\.(?:SS|SZ)|\d{4}-\d{2}-\d{2})\.json\.gz",name)
    if stock_margin:
        return ("stock-margin",stock_margin[1])
    return None


def unpack(archive, destination):
    seen = set()
    with zipfile.ZipFile(archive) as bundle:
        for item in bundle.infolist():
            parts = item.filename.split("/")
            database = parts in (["database","personal.sqlite3"], ["database","entry-alerts.sqlite3"])
            history = historical_asset(item.filename)
            if (len(parts) < 2 or (not database and not history and parts[0] not in {"browser-exports", "model-audits", "data"}) or
                    not all(SAFE_PART.fullmatch(p) and not p.endswith((".", " ")) and
                            p.split(".")[0].upper() not in RESERVED_NAMES for p in parts) or
                    (not database and not history and not parts[-1].endswith(".json")) or
                    item.filename.casefold() in seen):
                raise ValueError("Unexpected backup entry")
            seen.add(item.filename.casefold())
            file = destination.joinpath(*parts)
            if not file.resolve().is_relative_to(destination.resolve()):
                raise ValueError("Restore path outside destination")
            file.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(item) as source, file.open("xb") as target:
                shutil.copyfileobj(source, target)
            if history:
                with gzip.open(file,"rt",encoding="utf8") as stream:
                    payload=json.load(stream)
                if history[0]=="chart" and (payload["chart"]["meta"]["symbol"]!=history[1] or not payload["chart"]["timestamp"]):
                    raise ValueError("Archived symbol does not match its daily prices")
                if history[0]=="margin" and (payload["through"]!=history[1] or
                    payload["query"]["reportName"]!="RPTA_RZRQ_LSHJ" or not payload["rows"]):
                    raise ValueError("Invalid margin history in backup")
                if history[0]=="stock-margin":
                    field=0 if "-" in history[1] else 1
                    if payload["table"]!=STOCK_MARGIN_TABLE or any(row[field]!=history[1] for row in payload["rows"]):
                        raise ValueError("Invalid stock margin identity in backup")
            elif not database:
                json.loads(file.read_bytes())
    digests={}
    for attestation in (destination/"model-audits").glob("direction-*.sources.json"):
        info=json.loads(attestation.read_bytes())
        report=attestation.with_name(attestation.name.replace(".sources.json",".json"))
        if sha(report)!=info["reportSha256"]:
            raise ValueError("Research report digest mismatch")
        if info.get("callsSha256") and sha(report.with_suffix(".calls.json"))!=info["callsSha256"]:
            raise ValueError("Per-stock prediction digest mismatch")
        for asset,digest in info["archives"].items():
            if not historical_asset(asset):
                raise ValueError("Invalid research source path")
            if asset not in digests:
                digests[asset]=sha(destination/asset)
            if digests[asset]!=digest:
                raise ValueError("Research source digest mismatch")
    alerts = destination / "database/entry-alerts.sqlite3"
    if alerts.is_file():
        with closing(sqlite3.connect(alerts.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Restored entry alert database integrity check failed")
            db.execute("SELECT channel,signal,at FROM delivered LIMIT 1")
            for key,payload in db.execute("SELECT signal,payload FROM observations"):
                if json.loads(payload)["key"] != key:
                    raise ValueError("Restored entry alert record has a different key")
    db_file = destination / "database/personal.sqlite3"
    if db_file.is_file():
        with closing(sqlite3.connect(db_file.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchall():
                raise ValueError("Restored private database integrity check failed")
            for digest, payload in db.execute("SELECT digest,payload FROM revisions"):
                if hashlib.sha256(payload.encode()).hexdigest() != digest:
                    raise ValueError("Private revision digest mismatch")
            for client,digest in db.execute("SELECT h.client,r.digest FROM heads h JOIN revisions r ON h.client=r.client AND h.revision=r.id"):
                if not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", client):
                    raise ValueError("Invalid stored backup client")
                if sha(destination / "browser-exports" / (client + ".json")) != digest:
                    raise ValueError("Personal export differs from database snapshot")
    data = destination / "data"
    def read(name):
        return json.loads((data / (name + ".json")).read_bytes())
    market, status = read("market"), read("status")
    if market["generatedAt"] != status["generatedAt"] or market["dataThrough"] != status["dataThrough"]:
        raise ValueError("Restored market batch mismatch")
    for stock in market["stocks"]:
        symbol = stock["symbol"]
        if not re.fullmatch(r"\d{6}\.(SS|SZ)", symbol):
            raise ValueError("Unrecognized stock")
        detail = read("stocks/" + symbol)
        if detail["symbol"] != symbol or detail["generatedAt"] != market["generatedAt"]:
            raise ValueError("Restored stock batch mismatch")
    manifest = read("universe/manifest")
    for asset in ("snapshot", "relations"):
        if sha(data / "universe" / (asset + ".json")) != manifest["assets"][asset]["sha256"]:
            raise ValueError("Restored universe digest mismatch")
    for key in ("calendar", "research-status", "research-index", "opportunities", "buy-reminders", "forward-study"):
        read(key)
    result = subprocess.run([NODE, "--input-type=module", "-e", IMPORT_TEST, destination / "browser-exports"],
                            cwd=SITE, capture_output=True, timeout=60)
    if result.returncode:
        raise ValueError("Restored personal export failed application import validation")
    return len(seen)


def verify(archive, digest, destination=None):
    if sha(archive) != digest:
        raise ValueError("Backup SHA-256 differs from recorded value")
    if destination is not None:
        destination.mkdir(parents=True, exist_ok=False)
        return unpack(archive, destination.resolve())
    with tempfile.TemporaryDirectory(prefix="restore-test-", dir=PRIVATE) as folder:
        return unpack(archive, Path(folder))


def receipt(archive, digest, files):
    st = archive.stat()
    result = {"archive": archive.name, "sha256": digest, "bytes": st.st_size,
              "modifiedMs": st.st_mtime_ns / 1e6, "files": files,
              "verifiedAt": datetime.now(timezone.utc).isoformat()}
    tmp = PRIVATE / ("backup-verification." + uuid.uuid4().hex + ".tmp")
    tmp.write_text(json.dumps(result), encoding="utf8")
    os.replace(tmp, PRIVATE / "backup-verification.json")
    return result


def create():
    FOLDER.mkdir(parents=True, exist_ok=True)
    archive = FOLDER / (datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d_%H%M%S") + ".zip")
    temp = FOLDER / (uuid.uuid4().hex + ".partial")
    sidecar = Path(str(archive) + ".sha256.txt")
    data = active_site() / "data"
    try:
        with tempfile.TemporaryDirectory(prefix="sqlite-snapshot-", dir=PRIVATE) as staging, \
                zipfile.ZipFile(temp, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as bundle:
            clients = set()
            db_file = PRIVATE / "personal.sqlite3"
            if db_file.is_file():
                snapshot = Path(staging) / "personal.sqlite3"
                with closing(sqlite3.connect(db_file.as_uri() + "?mode=ro", uri=True)) as live, \
                        closing(sqlite3.connect(snapshot)) as db:
                    live.backup(db)
                    db.execute("PRAGMA journal_mode=DELETE")
                    for client,payload in db.execute("SELECT h.client,r.payload FROM heads h JOIN revisions r ON h.client=r.client AND h.revision=r.id"):
                        name = client + ".json"
                        clients.add(name)
                        bundle.writestr("browser-exports/" + name, payload.encode())
                bundle.write(snapshot, "database/personal.sqlite3")
            alerts = PRIVATE / "entry-alerts.sqlite3"
            if alerts.is_file():
                snapshot = Path(staging) / alerts.name
                with closing(sqlite3.connect(alerts.as_uri() + "?mode=ro", uri=True)) as live, closing(sqlite3.connect(snapshot)) as db:
                    live.backup(db)
                bundle.write(snapshot, "database/" + alerts.name)
            for base in (data, PRIVATE / "browser-exports", PRIVATE / "model-audits"):
                for file in sorted(base.rglob("*.json")):
                    relative = file.relative_to(base)
                    if base == data and relative.as_posix() in LIVE:
                        continue
                    if base == PRIVATE / "browser-exports" and relative.as_posix() in clients:
                        continue
                    bundle.writestr((Path(base.name) / relative).as_posix(), file.read_bytes())
            for name in LIVE:
                file = SITE / "data" / name
                if file.exists():
                    bundle.writestr("data/" + name, file.read_bytes())
            for folder in (CACHE,LONG_CACHE,FACTORDIR,MARGIN_DIR,STOCK_MARGIN_DIR):
                for source in sorted(folder.glob("*.json.gz")):
                    relative=source.relative_to(PRIVATE).as_posix()
                    if historical_asset(relative):
                        bundle.write(source,relative,compress_type=zipfile.ZIP_STORED)
        digest = sha(temp)
        count = verify(temp, digest)
        with sidecar.open("x", encoding="ascii") as stream:
            stream.write(digest + "  " + archive.name + "\n")
        temp.rename(archive)
        return receipt(archive, digest, count)
    finally:
        temp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", type=Path)
    parser.add_argument("--restore-to", type=Path)
    args = parser.parse_args()
    if args.restore_to and not args.verify:
        parser.error("--restore-to requires --verify")
    if args.verify:
        digest = expected_hash(args.verify)
        count = verify(args.verify, digest, args.restore_to)
        result = {"sha256": digest, "files": count, "restored": True}
    else:
        result = create()
    print(json.dumps(result))
