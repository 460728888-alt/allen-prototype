"""Replay fixed direction models over common, previously omitted dates at two archive seams."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import hashlib
import json
from pathlib import Path

from workstation_boost_rank import BoostRankStudy
from workstation_crossmarket_study import evaluate, rank_summary, rolling_period
from workstation_data import PRIVATE, active_site
from workstation_direction_history import LONG_CACHE, LONG_PERIOD, archive, download
from workstation_direction_study import archived_bars, panel
from workstation_early_history import INDICES, prepare, listing_audit, sha
from workstation_early_study import close_tape, verify
from workstation_forecasts import BOOST_VERSION, VOTE_VERSION, direction_path
from workstation_forward import FOLDER, create_once, read
from workstation_market_vote import MarketVoteStudy


ROOT = PRIVATE/"direction-history"/"20231101-20251223"
PERIOD = ("2023-11-01","2025-12-24")
WINDOWS = [["2024-01-02","2024-01-29"],["2025-11-03","2025-12-12"]]
MODELS = {BOOST_VERSION:BoostRankStudy,VOTE_VERSION:MarketVoteStudy}


def require_document(path, contents):
    create_once(path,contents)
    if read(path)!=contents:
        raise ValueError("Existing challenge evidence differs: "+path.name)


def prices(symbols, batch, verify_only):
    ROOT.mkdir(parents=True,exist_ok=True)
    key=hashlib.sha256(",".join(symbols).encode()).hexdigest()[:20]
    early,info=prepare(symbols)
    coverage=listing_audit(early,info)
    if coverage["unverified"] or coverage["missingEarly"]:
        raise ValueError("Unverified listing dates")
    listing_file=early.with_name(early.name.replace(".sources.json",".listings.json"))
    listings=read(listing_file)["dates"]
    eligible=[s for s in symbols if listings[s]<=WINDOWS[-1][1]]
    if set(listings)!=set(symbols):
        raise ValueError("Incomplete current universe listing evidence")
    baseline=direction_path(batch,BOOST_VERSION)
    proof=ROOT/(key+".protocol.json")
    if verify_only and not proof.is_file():
        raise ValueError("Recent challenge registration missing")
    require_document(proof,dict(batch=batch,windows=WINDOWS,models={v:sha(direction_path(batch,v).with_suffix(".protocol.json")) for v in MODELS},
                                threshold=.5,horizon=5,control="rank_control",listingSha256=sha(listing_file),
                                baselineSha256=sha(baseline),warmupReceiptSha256=sha(baseline.with_suffix(".sources.json")),
                                sourceSha256=sha(Path(__file__))))
    folder=ROOT/"indices"
    folder.mkdir(exist_ok=True)
    for s in INDICES:
        if verify_only and not archive(s,folder).is_file():
            raise ValueError("Missing registered exchange calendar")
        if not download(s,folder,PERIOD):
            raise ValueError("Missing calendar index "+s)
    receipt=ROOT/(key+".sources.json")
    if not receipt.is_file():
        if verify_only:
            raise ValueError("Recent price receipt missing")
        with ThreadPoolExecutor(max_workers=4) as pool:
            flags=list(pool.map(partial(download,folder=ROOT,period=PERIOD),eligible))
        missing=[s for s,ok in zip(eligible,flags,strict=True) if not ok]
        if missing:
            raise ValueError(f"Missing {len(missing)} dated price histories: "+",".join(missing[:6]))
    paths=[archive(s,ROOT) for s in eligible]+[archive(s,folder) for s in INDICES]
    require_document(receipt,dict(protocolSha256=sha(proof),period=list(PERIOD),included=eligible,
                                  files={p.relative_to(ROOT).as_posix():sha(p) for p in paths}))
    return eligible,receipt


def run(verify_only=False):
    ref=FOLDER/("historical-"+BOOST_VERSION+".json")
    batch=read(ref)["batch"]
    reference=direction_path(batch,BOOST_VERSION)
    symbols=read(reference.with_suffix(".calls.json"))["symbols"]
    eligible,receipt=prices(symbols,batch,verify_only)
    indexes=[{d for d,_ in archived_bars(s,ROOT/"indices",PERIOD)} for s in INDICES]
    dates=sorted(set.union(*indexes))
    expected=[d for d in dates if any(a<=d<=b for a,b in WINDOWS)]
    if set(expected)&(indexes[0]^indexes[1]):
        raise ValueError("Exchange calendars disagree within the challenge")
    prev=read(reference)
    if any(a["start"]<=d<=a["end"] for a in prev["folds"]+prev["holdouts"] for d in expected):
        raise ValueError("New origins overlap a previous direction window")
    included=set(eligible)
    prices_array=close_tape(symbols,included,dates,ROOT)
    days=None
    summaries={}
    parent_tape=None
    for version,kind in MODELS.items():
        output=FOLDER/("recent-seams-"+version+".json")
        evidence_file=output.with_suffix(".calls.json")
        if not output.exists():
            if verify_only:
                raise ValueError("Recent challenge missing")
            if days is None:
                # Include genuine earlier training days from 2012 onward. A price window
                # and its five-day outcome must lie entirely inside one archive.
                from workstation_crossmarket_study import FACTORS, observed_sessions, snapshot
                data=active_site()/"data"
                factors={name:snapshot(name,prev["origin"]) for name in FACTORS}
                long_dates,_=observed_sessions(factors,read(data/"calendar.json")["sessions"],prev["origin"])
                source_hashes=read(reference.with_suffix(".sources.json"))["archives"]
                warm_paths=[archive(s,LONG_CACHE) for s in symbols if archive(s,LONG_CACHE).is_file()]
                if len(warm_paths)!=prev["archived"] or any(sha(p)!=source_hashes.get(p.relative_to(PRIVATE).as_posix()) for p in warm_paths):
                    raise ValueError("Warmup prices differ from the registered common comparison")
                warm=panel(long_dates,symbols,partial(archived_bars,folder=LONG_CACHE,period=LONG_PERIOD))
                modern=panel(dates,symbols,lambda s: archived_bars(s,ROOT,PERIOD) if s in included else ())
                days=[d for d in warm if d.due and d.due<modern[0].origin]+modern
                sessions=sorted(set(long_dates).union(dates))
            study=kind(days,sessions,len(symbols))
            evidence=[]
            evaluator=partial(evaluate,days,None,0,evidence=evidence,universe_size=len(symbols),specialist=study)
            periods=[rolling_period(evaluator,[d for d in days if a<=d.origin<=b],study) for a,b in WINDOWS]
            tape=dict(symbols=symbols,version=version,batch=batch,days=evidence,bitOrder="little")
            report=dict(version=version,batch=batch,years=periods,origins=len(evidence),requested=len(symbols),
                        archived=len(included),inputSha256=sha(receipt))
            report["precision"]=verify(tape,report,prices_array,dates,symbols,expected,"rank_control")
            if version==BOOST_VERSION:
                report["ranking"]=rank_summary(periods)
            require_document(evidence_file,tape)
            report["callsSha256"]=sha(evidence_file)
            require_document(output,report)
        report=read(output)
        evidence=read(evidence_file)
        if (report["inputSha256"]!=sha(receipt) or report["callsSha256"]!=sha(evidence_file)
                or verify(evidence,report,prices_array,dates,symbols,expected,"rank_control")!=report["precision"]):
            raise ValueError("Recent direction study fails stock-level replay")
        matched=[(d["origin"],d["due"],d["eligible"],d["actualUp"],d["upCalls"]["rank_control"]) for d in evidence["days"]]
        if parent_tape is not None and matched!=parent_tape:
            raise ValueError("New models did not use identical settled stocks and control calls")
        parent_tape=matched
        summaries[version]=report["precision"]
    return summaries


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--verify",action="store_true")
    print(json.dumps(run(parser.parse_args().verify)))
