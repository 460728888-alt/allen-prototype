"""Transfer the reproducible peer model to both complete held-out ETF cohorts."""
import argparse
import gc
import os
from pathlib import Path
import time

os.environ.setdefault("OPENBLAS_NUM_THREADS","1")
import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,broad_panel,checked_write,pack_mask
from workstation_crossmarket_study import historical_precision
from workstation_direction_study import archived_bars,nonflat
from workstation_disclosed_challenge import panel_for_members
from workstation_early_history import sha
from workstation_early_study import close_tape
from workstation_factor_reconciliation import CONTROL,RECEIPT,run as recovered_inputs
from workstation_filing_history import snapshot as filing_snapshot
from workstation_forward import FOLDER,read
from workstation_neural_challenge import replay_bytes
from workstation_peer_challenge import save_npz
from workstation_recovered_challenge import fill_recovered
from workstation_recovered_transfer import WORK as REFERENCE
from workstation_stable_peer_challenge import DESIGN as STABLE_DESIGN,WORK as STABLE
from workstation_stable_peers import PROTOCOL,StablePeerDisclosure
from workstation_transfer_universe import PERIOD,PRICES,prepare


WORK=FOLDER/"stable-peer-etf-transfer"
DESIGN=WORK/"design.json"


def cohorts(plan,inputs,dates):
    pos={s:i for i,s in enumerate(dates)};out={}
    for name,spec in plan["portfolios"].items():
        stocks=spec["selected"];idx=np.arange(len(stocks));old=set(stocks)&inputs["files"].keys()
        prices=close_tape(stocks,old,dates,PRICES)
        cube=np.full((len(dates),len(stocks),5),np.nan)
        for j,s in enumerate(stocks):
            if s in old:
                for d,bar in archived_bars(s,PRICES,PERIOD):
                    if d in pos:
                        cube[pos[d],j]=bar
        fill_recovered(cube,prices,dates,stocks,sorted(set(stocks)-old))
        out[name]=panel_for_members(cube,dates,dict.fromkeys(dates,idx))
    return out


def run(deadline,phase):
    WORK.mkdir(exist_ok=True)
    plan,inputs=prepare();_,recovered=recovered_inputs()
    _,syms,data,market,sessions,_=baseline_data()
    asof=market["dataThrough"];dates=[s for s in sessions if PERIOD[0]<=s<PERIOD[1]]
    public={};names={k:v["selected"] for k,v in plan["portfolios"].items()}
    all_symbols=[s for pool in names.values() for s in pool]
    if len(set(all_symbols))!=len(all_symbols) or set(all_symbols)&set(syms):
        raise ValueError("Transfer population overlaps training")
    if not all(recovered["outcomes"][s]["accepted"] for s in list(CONTROL)+list(inputs["missing"])):
        raise ValueError("External histories are incomplete")
    for k,symbols in names.items():
        public[k]={p.name:sha(p) for p in filing_snapshot(symbols,asof)}
    folds=sorted(REFERENCE.glob("2*.json"))
    design=read(STABLE_DESIGN)
    checked_write(DESIGN,dict(peer=sha(STABLE_DESIGN),runtime=sha(STABLE/"cross-runtime.json"),prices=sha(RECEIPT),
                             reference=sha(REFERENCE/"results.json"),folds={p.name:sha(p) for p in folds},
                             filings=public,symbols=names,code=sha(Path(__file__)),protocol=design["protocol"],
                             rule="Fit only on the original 1169-company universe. Use the already-frozen transfer dates, stocks and labels. All eight members contribute equally."))
    digest=sha(DESIGN)
    if phase!="verify":
        external=cohorts(plan,inputs,dates)
        by={k:{d.origin:d for d in tape} for k,tape in external.items()}
        history=broad_panel(syms,data,market,sessions)
        if phase=="control":
            trainer=CalendarBreadthStudy(history,sessions,len(syms))
            models={k:CalendarBreadthStudy(tape,dates,len(names[k])) for k,tape in external.items()}
        else:
            trainer=StablePeerDisclosure(history,sessions,syms,asof)
            models={k:StablePeerDisclosure(tape,dates,names[k],asof) for k,tape in external.items()}
        for file in folds:
            if time.time()>deadline-75:
                break
            origin=file.stem;ref=read(file)
            save=WORK/(phase+"-"+origin+".json")
            if save.exists():
                continue
            npz=WORK/("control-"+origin+".npz")
            if phase=="control":
                fit,_,_,through,_=trainer.fit_outer(history,origin,None)
                if through!=ref["through"] or through>=origin:
                    raise ValueError("Unmatched external calendar fit")
                arrays={}
                for k,rows in ref["cohorts"].items():
                    values=[]
                    for row in rows:
                        d=by[k][row["origin"]];ok=nonflat(d);idx=d.indices[ok]
                        p=models[k].components(fit,d)[:,-1]
                        if pack_mask(len(names[k]),idx[p[ok]>=.5])!=row["upCalls"]["ensemble"]:
                            raise ValueError("External calendar probabilities do not match checked signs")
                        values.append(p)
                    arrays[k]=np.concatenate(values)
                save_npz(npz,**arrays);checked_write(save,dict(design=digest,digest=sha(npz)))
            else:
                if read(WORK/("control-"+origin+".json"))!=dict(design=digest,digest=sha(npz)):
                    raise ValueError("External calendar probabilities changed")
                p0={};total={}
                with np.load(npz,allow_pickle=False) as archive:
                    for k,rows in ref["cohorts"].items():
                        lengths=[len(by[k][v["origin"]].indices) for v in rows]
                        p0[k]=np.split(archive[k],np.cumsum(lengths)[:-1])
                        total[k]=[np.zeros(len(c)) for c in p0[k]]
                for seed in range(PROTOCOL["members"]):
                    fit=trainer.fit(origin,PROTOCOL["parent"]["seedStart"]+seed)
                    if fit[2]!=ref["through"] or fit[2]>=origin:
                        raise ValueError("Unmatched external peer fit")
                    for k,rows in ref["cohorts"].items():
                        for j,row in enumerate(rows):
                            day=by[k][row["origin"]]
                            pred=models[k].predict(fit,day,p0[k][j]).astype(np.float32)
                            if not np.isfinite(pred).all():
                                raise ValueError("Invalid external peer score")
                            total[k][j]+=pred
                records={}
                for k,rows in ref["cohorts"].items():
                    records[k]=[]
                    for row,v in zip(rows,total[k],strict=True):
                        d=by[k][row["origin"]];ok=nonflat(d);idx=d.indices[ok]
                        records[k].append(dict(origin=d.origin,due=d.due,eligible=pack_mask(len(names[k]),idx),
                                               actualUp=pack_mask(len(names[k]),idx[d.outcome[ok]>0]),upCalls={
                                                   "rank_control":row["upCalls"]["ensemble"],
                                                   "ensemble":pack_mask(len(names[k]),idx[v[ok]>=.5*PROTOCOL["members"]])}))
                checked_write(save,dict(design=digest,through=fit[2],cohorts=records))
            print(phase,origin,flush=True)
        del trainer,models,external,history,by
        gc.collect()
    result={}
    if all((WORK/("peer-"+f.name)).is_file() for f in folds):
        for k,symbols in names.items():
            groups={}
            for f in folds:
                current=read(WORK/("peer-"+f.name));ref=read(f)
                if current["design"]!=digest or current["through"]!=ref["through"] or current["through"]>=f.stem:
                    raise ValueError("Peer transfer cutoff differs")
                for row,old in zip(current["cohorts"][k],ref["cohorts"][k],strict=True):
                    if any(row[x]!=old[x] for x in ("origin","due","eligible","actualUp")) or row["upCalls"]["rank_control"]!=old["upCalls"]["ensemble"]:
                        raise ValueError("Transfer labels or baseline calls differ")
                    g=groups.setdefault(row["origin"][:4],dict(ensemble=[],rank_control=[]))
                    for n,v in replay_bytes(row,len(symbols)).items():
                        g[n].append(dict(origin=row["origin"],**v))
            def periods(n):
                return dict(holdouts=[dict(start=v[n][0]["origin"],end=v[n][-1]["origin"],days=v[n]) for v in groups.values()])
            result[k]=dict(symbols=len(symbols),precision=historical_precision(periods("ensemble"),periods("rank_control")))
        checked_write(WORK/"results.json",dict(design=digest,cohorts=result))
    return result


if __name__=="__main__":
    cli=argparse.ArgumentParser();cli.add_argument("--until",type=float,required=True);cli.add_argument("phase",choices=("control","peer","verify"))
    args=cli.parse_args();print(run(args.until,args.phase))
