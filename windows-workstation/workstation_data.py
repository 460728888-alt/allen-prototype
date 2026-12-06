"""Locate the last published, complete Windows market release."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "allen-prototype" / "allen-prototype-main"
PRIVATE = ROOT / "workstation-private"
RELEASES = PRIVATE / "market-releases"
CHRONOS_REVISION = "a0e552de83495b5c28c14c71c374f3e33280b340"


def active_site():
    try:
        key = json.loads((PRIVATE / "market-release.json").read_bytes())["release"]
    except FileNotFoundError:
        return SITE
    if not isinstance(key, str) or not re.fullmatch(r"\d{8}T\d{12}Z", key):
        raise ValueError("Invalid market release pointer")
    site = RELEASES / key
    if not (site / "data" / "status.json").is_file():
        raise ValueError("Published market release is missing")
    return site


if __name__ == "__main__":
    print(active_site())
