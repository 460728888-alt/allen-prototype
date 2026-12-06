"""Extend the local calendar only from matching annual exchange notices."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
from datetime import date, datetime, timedelta, timezone
from html import unescape
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

from workstation_data import PRIVATE, ROOT, SITE

SSE = "https://www.sse.com.cn/disclosure/dealinstruc/closed/list/"
SZSE = "https://www.szse.cn/disclosure/notice/general/"
BASE = SITE / "lib/calendars/cn-equities-holidays.json"
CACHE = PRIVATE / "exchange-calendar.json"
STATUS = PRIVATE / "exchange-calendar-status.json"
HOLIDAYS = {"元旦", "春节", "清明节", "劳动节", "端午节", "中秋节", "国庆节"}
CN_DATE = r"(\d{1,2})月(\d{1,2})日[（(]星期([一二三四五六日天])[）)]"
CHINA = timezone(timedelta(hours=8))


def write_json(path, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf8", delete=False) as tmp:
        json.dump(value, tmp, ensure_ascii=False, separators=(",", ":"))
        tmp.flush()
        os.fsync(tmp.fileno())
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def fetch(url):
    host = urlsplit(url).hostname
    if host not in {"www.sse.com.cn", "www.szse.cn", "investor.szse.cn"} or urlsplit(url).scheme != "https":
        raise ValueError("Unknown exchange origin")
    with urlopen(Request(url, headers={"User-Agent": "Allen-Calendar/1.0"}), timeout=8) as reply:
        if urlsplit(reply.url).hostname != host or urlsplit(reply.url).scheme != "https":
            raise ValueError("Exchange redirect changed origin")
        packet = reply.read(2_000_001)
    if len(packet) > 2_000_000:
        raise ValueError("Unexpected exchange page size")
    return packet


def clean(fragment):
    return re.sub(r"\s+", "", unescape(re.sub(r"<[^>]+>", "", fragment)))


def annual_title(exchange, year):
    return f"关于{'上海证券交易所' if exchange == 'sse' else ''}{year}年部分节假日休市安排的通知"


def find_notice(exchange, year):
    title = annual_title(exchange, year)
    if exchange == "sse":
        page = fetch(SSE).decode("utf-8-sig")
        links = re.findall(r'<a\b[^>]*href="(/disclosure/announcement/general/c/c_\d+_\d+\.shtml)"[^>]*>(.*?)</a>', page, re.S)
        if not links:
            raise ValueError("Shanghai notices index changed")
        hits = {urljoin(SSE, path) for path, text in links if clean(text) == title}
    else:
        hits = set()
        for n in range(14):
            page = fetch(urljoin(SZSE, f"index_{n}.html" if n else "index.html")).decode("utf-8-sig")
            links = re.findall(r"var curHref\s*=\s*'(\./t(\d{8})_\d+\.html)';(?:(?!var curHref).)*?^\s*var curTitle\s*=\s*'([^']*)'", page, re.S | re.M)
            if not links:
                raise ValueError("Shenzhen notices index changed")
            hits.update(urljoin(SZSE, path) for path, _, text in links if clean(text) == title)
            if hits or min(day for _, day, _ in links) < f"{year-1}1101":
                break
    if len(hits) > 1:
        raise ValueError("Multiple annual notices require review")
    return next(iter(hits), None)


def checked_date(year, fields):
    month, day, weekday = fields
    value = date(year, int(month), int(day))
    if "一二三四五六日"[value.weekday()] != weekday.replace("天", "日"):
        raise ValueError("Weekday disagrees with date")
    return value


def periods(packet, exchange, year):
    page = packet.decode("utf-8-sig")
    titles = re.findall(r"<title[^>]*>(.*?)</title>", page, re.I | re.S)
    if not titles or clean(titles[0]).split("|")[0] != annual_title(exchange, year):
        raise ValueError("Unexpected annual notice title")
    seen, result = set(), []
    paragraphs = [clean(p) for p in re.findall(r"<p\b[^>]*>(.*?)</p>", page, re.I | re.S)]
    for paragraph in paragraphs:
        if "照常开市" not in paragraph:
            if re.search(r"\d+月\d+日", paragraph) and ("休市" in paragraph or "开市" in paragraph):
                raise ValueError("Additional dated exchange instruction requires review")
            continue
        match = re.fullmatch(r"[（(][一二三四五六七八]+[）)]([^：:]+)[：:]" + CN_DATE +
            "(?:至" + CN_DATE + ")?休市[，,]" + CN_DATE + r"起照常开市[。.]"
            r"(?:另外[，,](.+?)为周末休市[。.])?", paragraph)
        if not match:
            raise ValueError("Annual holiday wording requires review")
        groups = match.groups()
        holidays = set(re.split("[、和]", groups[0]))
        if not holidays <= HOLIDAYS or seen & holidays:
            raise ValueError("Repeated or unknown holiday")
        seen.update(holidays)
        start = checked_date(year, groups[1:4])
        end = checked_date(year, groups[4:7]) if groups[4] else start
        reopen = checked_date(year, groups[7:10])
        expected_open = end + timedelta(days=1)
        while expected_open.weekday() >= 5:
            expected_open += timedelta(days=1)
        if not start <= end or reopen != expected_open or (result and start.isoformat() <= result[-1][1]):
            raise ValueError("Holiday range or reopening date is inconsistent")
        if groups[10]:
            for text in groups[10].split("、"):
                extra = re.fullmatch(CN_DATE, text)
                if not extra or checked_date(year, extra.groups()).weekday() < 5:
                    raise ValueError("Additional closure is not a weekend")
        result.append([start.isoformat(), end.isoformat()])
    if seen != HOLIDAYS:
        raise ValueError("Annual holiday list is incomplete")
    return result


def verified_year(year):
    sources = [find_notice(exchange, year) for exchange in ("sse", "szse")]
    if not all(sources):
        return None
    schedules = []
    hashes = []
    for exchange, url in zip(("sse", "szse"), sources, strict=True):
        packet = fetch(url)
        schedules.append(periods(packet, exchange, year))
        hashes.append(hashlib.sha256(packet).hexdigest())
    if schedules[0] != schedules[1]:
        raise ValueError("Shanghai and Shenzhen holiday ranges disagree")
    return {"year":year, "sources":sources, "closures":schedules[0], "sourceSha256":hashes}


def expanded_calendar(definition):
    node = ROOT / "runtime/node-v22.22.0-win-x64/node.exe"
    script = ("import fs from 'node:fs'; import {buildMarketCalendar} from './lib/market-calendar.js';"
              "console.log(JSON.stringify(buildMarketCalendar(JSON.parse(fs.readFileSync(0,'utf8')))))")
    return json.loads(subprocess.check_output([node, "--input-type=module", "-e", script], cwd=SITE,
                                             input=json.dumps(definition).encode("utf8"), timeout=15))


def prepare_calendar():
    now = datetime.now(CHINA)
    base = json.loads(BASE.read_bytes())
    current = json.loads(CACHE.read_bytes()) if CACHE.is_file() else base
    if current is not base:
        # The bundled definition is authoritative when an upgrade incorporates a previously downloaded year.
        if current["validThrough"] <= base["validThrough"]:
            current = base
        else:
            for previous in base["years"]:
                matching = [y for y in current["years"] if y["year"] == previous["year"]]
                if len(matching) != 1 or matching[0]["closures"] != previous["closures"]:
                    raise ValueError("Cached calendar does not match the installed exchange definition")
            if expanded_calendar(current)["sessions"] != current["sessions"]:
                raise ValueError("Cached trading sessions differ from the exchange ranges")
    target = date.fromisoformat(current["validThrough"]).year + 1
    if (date(target, 1, 1) - now.date()).days > 60:
        return CACHE if current is not base else None
    last = json.loads(STATUS.read_bytes()) if STATUS.is_file() else {}
    if last.get("checkedOn") == now.date().isoformat() and last.get("target") == target and last.get("state") == "waiting":
        return CACHE if current is not base else None
    info = {"checkedOn":now.date().isoformat(), "target":target}
    try:
        extra = verified_year(target)
        if extra:
            years = [*current["years"], extra]
            start = date.fromisoformat(base["validFrom"]).year
            definition = {**base, "years":years, "validThrough":f"{target}-12-31", "version":f"cn-equities-{start}-{target}-verified",
                          "source":f"SSE/SZSE official annual holiday notices, {start}-{target}"}
            write_json(CACHE, expanded_calendar(definition))
            current = definition
        info["state"] = "verified" if extra else "waiting"
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        info.update(state="check_failed", reason=type(error).__name__)
    write_json(STATUS, info)
    return CACHE if current is not base else None


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify-installed", type=int)
    args = parser.parse_args()
    if args.verify_installed:
        checked = verified_year(args.verify_installed)
        existing = next(y for y in json.loads(BASE.read_bytes())["years"] if y["year"] == args.verify_installed)
        if not checked or checked["closures"] != existing["closures"]:
            raise ValueError("Installed calendar differs from the exchanges")
        print(json.dumps(checked, ensure_ascii=False))
    else:
        prepare_calendar()
        print(STATUS.read_text(encoding="utf8") if STATUS.is_file() else "Calendar outside renewal window")
