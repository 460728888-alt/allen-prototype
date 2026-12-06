"""Build and validate one complete local release before publishing its pointer."""
import argparse
import hashlib
import json
import msvcrt
import os
import re
import shutil
import subprocess
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from workstation_data import PRIVATE, RELEASES, ROOT, SITE, active_site
from workstation_calendar import prepare_calendar

NODE = ROOT / "runtime/node-v22.22.0-win-x64/node.exe"
CHINA = timezone(timedelta(hours=8))
NEWS = SITE / "data/local-news.json"


def read(path):
    return json.loads(path.read_bytes())


def atomic_json(path, data):
    temp = path.with_suffix("." + uuid.uuid4().hex + ".tmp")
    with temp.open("x", encoding="utf8") as stream:
        json.dump(data, stream, ensure_ascii=False)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, path)


def validate_release(site):
    data = site / "data"
    status = read(data / "status.json")
    market = read(data / "market.json")
    batch = status["generatedAt"]
    date = status["expectedThrough"]
    check = status["closingCheck"]
    if (not date or market["generatedAt"] != batch or not date == market["dataThrough"] == status["dataThrough"]
            or check["date"] != date or check["counts"]["match"] != status["coverage"]["usable"]):
        raise ValueError("Closing check and market batch do not agree")
    symbols = set()
    usable = 0
    for stock in market["stocks"]:
        symbol = stock["symbol"]
        if not re.fullmatch(r"(?:6\d{5}\.SS|[03]\d{5}\.SZ)", symbol) or symbol in symbols:
            raise ValueError("Invalid or duplicate market symbol")
        symbols.add(symbol)
        detail = read(data / "stocks" / (symbol + ".json"))
        if detail["symbol"] != symbol or detail["generatedAt"] != batch or detail["data"] != stock["data"]:
            raise ValueError("Stock detail does not match the market index")
        if stock["data"]["state"] == "ok":
            if detail["source"].get("closingCheck", {}).get("state") != "match":
                raise ValueError("Usable detail has no checked closing quote")
            usable += 1
    if usable != status["coverage"]["usable"] or usable <= 0:
        raise ValueError("Inconsistent market coverage")
    index = read(data / "opportunities.json")
    research = read(data / "research-index.json")
    manifest = read(data / "universe/manifest.json")
    reminders = read(data / "buy-reminders.json")
    if not (batch == index["marketGeneratedAt"] == manifest["marketGeneratedAt"] == reminders["marketGeneratedAt"]
            and research["generatedAt"] == index["researchGeneratedAt"] == manifest["researchGeneratedAt"]
            and date == manifest["dataThrough"] == index["priceDataThrough"] == research["priceDataThrough"]
            and manifest["state"] == "ok"):
        raise ValueError("Dependent publication batches differ")
    for name in ("snapshot", "relations"):
        digest = hashlib.sha256((data / "universe" / (name + ".json")).read_bytes()).hexdigest()
        if digest != manifest["assets"][name]["sha256"]:
            raise ValueError("Universe asset digest differs")
    return check


def run(force):
    previous = active_site()
    env = os.environ.copy()
    for key in ("DATABASE_URL", "GITHUB_SHA", "GITHUB_OUTPUT", "MARKET_CALENDAR_FILE"):
        env.pop(key, None)
    official = prepare_calendar()
    if official:
        env["MARKET_CALENDAR_FILE"] = str(official)
    if NEWS.is_file():
        env["UNIVERSE_NEWS_FILE"] = str(NEWS)
    # Run the existing readiness logic against the same snapshot the browser sees.
    ready_text = subprocess.check_output([NODE, previous / "scripts/market-refresh-readiness.mjs"], env=env, text=True)
    ready = json.loads(ready_text.strip().removeprefix("PUBLIC_REFRESH_READINESS="))
    calendar_script = "import {loadMarketCalendar} from './lib/market-calendar.js'; import {calendarExpectation} from './lib/data-contract.js'; console.log(JSON.stringify(calendarExpectation(loadMarketCalendar())))"
    calendar = json.loads(subprocess.check_output([NODE, "--input-type=module", "-e", calendar_script], cwd=SITE, env=env))
    date = calendar["expected"]
    try:
        published_calendar = read(previous / "data/calendar.json")
    except (OSError, ValueError):
        published_calendar = {}
    calendar_current = published_calendar.get("version") == calendar.get("version")
    if not calendar["verified"] or not date or (calendar_current and ready["expected"] and date != ready["expected"]):
        raise ValueError("Trading calendar cannot be verified")
    try:
        old = read(previous / "data/status.json")
    except (OSError, ValueError):
        old = {}
    final_time = datetime.fromisoformat(date + "T16:10:00+08:00")
    final_needed = (datetime.now(CHINA) >= final_time and
                    (not old.get("closingCheck") or datetime.fromisoformat(old["attemptedAt"]) < final_time))
    if not force and calendar_current and not ready["needed"] and not final_needed and old.get("closingCheck"):
        print("Current checked release already available")
        return
    key = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    stage = RELEASES / key
    stage.mkdir()
    progress = PRIVATE / "market-attempt.json"
    step = "prepare"
    published = False
    try:
        atomic_json(progress, {"release": key, "state": "building", "step": step, "expected": date,
                               "updatedAt":datetime.now(timezone.utc).isoformat()})
        if shutil.disk_usage(RELEASES).free < 2 * 1024 ** 3:
            raise ValueError("Insufficient disk space for a separate release")
        for source in SITE.iterdir():
            if source.is_file() and source.suffix in (".js", ".json") and not source.name.endswith(".test.js"):
                shutil.copy2(source, stage / source.name)
        for folder in ("scripts", "lib"):
            shutil.copytree(SITE / folder, stage / folder)
        shutil.copytree(previous / "data", stage / "data",
                        ignore=shutil.ignore_patterns("local-news.json", "local-buy-review-notices.json", "*.tmp-*"))
        for step in ("refresh-market", "closing-check", "refresh-research", "build-opportunities",
                     "build-forward-study", "build-buy-reminders", "build-universe"):
            atomic_json(progress, {"release": key, "state": "building", "step": step, "expected": date,
                                   "updatedAt":datetime.now(timezone.utc).isoformat()})
            cmd = [NODE, stage / "scripts" / (step + ".mjs")]
            if step == "closing-check":
                cmd = [NODE, ROOT / "workstation-close-check.mjs", stage / "data"]
            subprocess.run(cmd, cwd=stage, env=env, check=True, timeout=900)
        step = "validate"
        check = validate_release(stage)
        if check["date"] != date:
            raise ValueError("Completed session changed during build")
        if (old.get("dataThrough") == date and check["counts"]["request_failed"] and
                check["counts"]["match"] < old.get("coverage", {}).get("usable", 0)):
            raise ValueError("Incomplete acquisition would replace a better same-day release")
        verification = subprocess.check_output([NODE, stage / "scripts/market-refresh-readiness.mjs"], env=env, text=True)
        result = json.loads(verification.strip().removeprefix("PUBLIC_REFRESH_READINESS="))
        if result["needed"] or result["expected"] != date:
            raise ValueError("Published interface readiness failed")
        atomic_json(PRIVATE / "market-release.json", {"release": key})
        published = True
        atomic_json(progress, {"release": key, "state": "published", "expected": date, "step": step})
        print("Published", key, date, check["counts"])
    except BaseException:
        atomic_json(progress, {"release": key, "state": "failed", "step": step, "expected": date})
        raise
    finally:
        if not published and stage.resolve().parent == RELEASES.resolve() and stage != active_site():
            shutil.rmtree(stage)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    RELEASES.mkdir(parents=True, exist_ok=True)
    with (PRIVATE / "market-job.lock").open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            print("Another market refresh is running")
        else:
            run(args.force)
