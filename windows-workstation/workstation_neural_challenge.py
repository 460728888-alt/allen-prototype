"""Time-bounded, restartable CUDA experiment. Only full matched windows count toward the target."""
import argparse
import json
import os
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from workstation_calendar_challenge import baseline_data, broad_panel, checked_write, score_day
from workstation_crossmarket_study import historical_precision, total
from workstation_early_history import sha
from workstation_forecasts import RANK_VERSION, direction_path
from workstation_forward import FOLDER, create_once, read
from workstation_transfer_universe import REGISTER


NAME = "neural-breadth-shrink-v1"
WORK = FOLDER / NAME
DESIGN = WORK / "design.json"
STATE = WORK / "status.json"
REPORT = FOLDER / ("research-"+NAME+".json")


def status(**fields):
    tmp = WORK / (uuid.uuid4().hex+".tmp")
    tmp.write_text(json.dumps({**fields,"updated":datetime.now(timezone.utc).isoformat()}),encoding="utf8")
    os.replace(tmp,STATE)


def seal():
    from workstation_neural_breadth import PROTOCOL,VERSION
    plan,symbols,_,_,_,source = baseline_data()
    ref_path = direction_path(plan["batch"],RANK_VERSION)
    baseline = read(ref_path)
    extras = {p["start"] for p in baseline["transitionComparison"]["extraPeriods"]}
    periods = [p for p in baseline["holdouts"] if p["start"] not in extras]
    # Interleave early, middle, and recent windows to give interim work wider calendar coverage.
    order = list(range(len(periods)))
    order = order[::3]+order[1::3]+order[2::3]
    folds = [dict(start=q["start"],end=q["end"],trainThrough=q["trainThrough"],window=i)
             for i in order for q in periods[i]["refits"]]
    dependencies = ["neural_breadth","calendar_breadth","relative_rank","transition_study","direction_study","neural_challenge"]
    design = dict(version=VERSION,protocol=PROTOCOL,batch=plan["batch"],symbols=symbols,
                  sourceSha256=source,controlSha256=sha(ref_path),refits=folds,
                  dependencies={s:sha(Path(__file__).with_name("workstation_"+s+".py")) for s in dependencies},
                  target=.60,gate="all 18 registered windows; complete same-coverage replay; no interim promotion",
                  control=RANK_VERSION, forecasts="research only", bitOrder="little")
    checked_write(DESIGN,design)
    return design,periods


def replay_bytes(row,size):
    import base64
    masks={k:int.from_bytes(base64.b64decode(v,validate=True),"little") for k,v in
           dict(eligible=row["eligible"],actualUp=row["actualUp"],**row["upCalls"]).items()}
    ok=masks["eligible"]
    if ok.bit_length()>size or any(v&~ok for v in masks.values()):
        raise ValueError("Incorrect prediction bitset")
    up=masks["actualUp"]
    out={}
    for k in ("rank_control","ensemble"):
        v=masks[k]
        out[k]=dict(rows=ok.bit_count(),hits=(ok&~(v^up)).bit_count(),up=up.bit_count(),
                    upCalls=v.bit_count(),upHits=(v&up).bit_count())
    return out


def collect(design,periods):
    group={i:[] for i in range(len(periods))}
    count=0
    digest=sha(DESIGN)
    by_date={d["origin"]:d for p in periods for d in p["days"]}
    for f in design["refits"]:
        file=WORK / (f["start"]+".json")
        if not file.exists():
            continue
        chunk=read(file)
        if (chunk["design"]!=digest or chunk["fold"]!=f or chunk["trainThrough"]!=f["trainThrough"]
                or f["trainThrough"]>=f["start"]):
            raise ValueError("Invalid checkpoint identity")
        expected=[d["origin"] for d in periods[f["window"]]["days"] if f["start"]<=d["origin"]<=f["end"]]
        if expected!=[r["origin"] for r in chunk["calls"]] or expected!=[r["origin"] for r in chunk["days"]]:
            raise ValueError("Checkpoint origin coverage differs")
        for call,row in zip(chunk["calls"],chunk["days"],strict=True):
            counts=replay_bytes(call,len(design["symbols"]))
            ref=by_date[row["origin"]]
            if any(counts["rank_control"][key]!=ref[key] for key in counts["rank_control"]):
                raise ValueError("Control differs from complete pre-existing reference")
            if any(counts["ensemble"][key]!=row[key] for key in counts["ensemble"]):
                raise ValueError("Stock-level evidence does not reproduce counts")
        group[f["window"]].extend(chunk["days"])
        count+=1
    full=[]
    base=[]
    for i,group_rows in group.items():
        rows=sorted(group_rows,key=lambda r:r["origin"])
        p=periods[i]
        if [r["origin"] for r in rows]==[r["origin"] for r in p["days"]]:
            full.append(dict(start=p["start"],end=p["end"],days=rows))
            base.append(p)
    stats=historical_precision(dict(holdouts=full),dict(holdouts=base)) if full else None
    return dict(completedRefits=count,totalRefits=len(design["refits"]),fullWindows=len(full),
                plannedWindows=len(periods),fullWindowScores=stats)


def work(end):
    import torch
    from workstation_neural_breadth import NeuralBreadthStudy
    design,periods=seal()
    plan,symbols,data,market,sessions,_=baseline_data()
    snapshot=collect(design,periods)
    status(state="training",model=NAME,deadline=end,**snapshot)
    history=broad_panel(symbols,data,market,sessions)
    trainer=NeuralBreadthStudy(history,sessions,len(symbols))
    days={d.origin:d for d in history}
    device=torch.cuda.get_device_name(0)
    digest=sha(DESIGN)
    durations=[]
    for fold in design["refits"]:
        file=WORK / (fold["start"]+".json")
        if file.exists():
            continue
        if time.time()+max(durations[-2:],default=15)+5>=end:
            status(state="time_limit",model=NAME,device=device,deadline=end,**snapshot)
            return
        started=time.monotonic()
        status(state="training",model=NAME,device=device,deadline=end,origin=fold["start"],**snapshot)
        fit,through,majority=trainer.fit_outer(history,fold["start"])
        if through!=fold["trainThrough"]:
            raise ValueError("Neural fit differs from the original training cutoff")
        evidence=[]; summary=[]
        for record in periods[fold["window"]]["days"]:
            origin=record["origin"]
            if fold["start"]<=origin<=fold["end"]:
                row,stats=score_day(days[origin],fit,trainer,len(symbols),majority)
                if any(record[k]!=stats["rank_control"][k] for k in ("hits","up","rows","upCalls","upHits")):
                    raise ValueError("Day-level baseline control mismatch")
                evidence.append(row)
                summary.append(stats["ensemble"])
        elapsed=round(time.monotonic()-started,2)
        checked_write(file,dict(design=digest,fold=fold,trainThrough=through,calls=evidence,days=summary,
                                device=device,torch=str(torch.__version__),seconds=elapsed))
        durations.append(elapsed)
        snapshot=collect(design,periods)
        print(fold["start"],snapshot["completedRefits"],"/",snapshot["totalRefits"],elapsed,"sec",flush=True)
    if snapshot["fullWindows"]!=len(periods):
        raise ValueError("Missing registered windows")
    document=dict(version=NAME,designSha256=digest,batch=plan["batch"],device=device,**snapshot)
    checked_write(REPORT,document)
    status(state="complete",model=NAME,deadline=end,**document)


def supervise(end):
    WORK.mkdir(exist_ok=True)
    log=WORK / "training.log"
    if end<=time.time():
        raise ValueError("Deadline already elapsed")
    with log.open("a",encoding="utf8") as stream:
        child=subprocess.Popen([sys.executable,"-u",str(Path(__file__).resolve()),"--worker","--until",str(end)],
                               stdout=stream,stderr=subprocess.STDOUT,env=dict(os.environ,OPENBLAS_NUM_THREADS="1"))
        try:
            code=child.wait(timeout=max(.1,end-time.time()))
        except subprocess.TimeoutExpired:
            child.terminate()
            child.wait(timeout=20)
            prior=read(STATE) if STATE.exists() else {}
            status(**{**prior,"state":"time_limit","deadline":end,"updated":datetime.now(timezone.utc).isoformat()})
            return
    if code:
        prior=read(STATE) if STATE.exists() else {}
        status(**{**prior,"state":"failed","exitCode":code,"deadline":end})
        raise RuntimeError("GPU study failed; see training.log")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--until",type=float,required=True)
    parser.add_argument("--worker",action="store_true")
    args=parser.parse_args()
    (work if args.worker else supervise)(args.until)
