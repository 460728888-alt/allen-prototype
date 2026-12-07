"""Repeat the historical-membership test with independently reconciled missing stocks."""
import argparse
import time
from pathlib import Path

import numpy as np

from workstation_calendar_breadth import CalendarBreadthStudy
from workstation_calendar_challenge import baseline_data,checked_write,score_day
from workstation_crossmarket_study import historical_precision
from workstation_delisted_history import CONTROL,RECEIPT,document,read_gz,run as recovered_inputs
from workstation_disclosed_challenge import (DESIGN as ORIGINAL,NEURAL,WORK as BASE,label_masks,membership,
                                            panel_for_members,price_data)
from workstation_disclosed_universe import INPUTS,prepare
from workstation_early_history import sha
from workstation_forecasts import CALENDAR_VERSION
from workstation_forward import FOLDER,read
from workstation_neural_challenge import replay_bytes
from base64 import b64decode


WORK=FOLDER/"reconciled-historical-universe"


def fill_recovered(cube,prices,sessions,symbols,selected):
    pos={s:i for i,s in enumerate(sessions)}
    symbol_index={s:i for i,s in enumerate(symbols)}
    active=bad=0
    for s in selected:
        j=symbol_index[s]
        if np.isfinite(prices[:,j]).any():
            raise ValueError("Supplement would overwrite an existing price series")
        loaded=read_gz(document("baostock",s))
        for row in loaded["adjusted"]:
            if row[0] not in pos or row[-1]!="1":
                continue
            try:
                op,hi,lo,cl,vol=map(float,row[2:7])
                if (not np.isfinite([op,hi,lo,cl,vol]).all() or min(op,hi,lo,cl)<=0 or vol<0
                        or hi+1e-7<max(op,lo,cl) or lo-1e-7>min(op,hi,cl)):
                    raise ValueError("Invalid adjusted price candle")
            except (ValueError,TypeError):
                bad+=1
                continue
            i=pos[row[0]]
            cube[i,j]=[cl,op,hi,lo,vol]
            prices[i,j]=float(row[5])
            active+=1
    return dict(activeBars=active,invalidBars=bad)


def bits(encoded):
    return int.from_bytes(b64decode(encoded,validate=True),"little")


def counts(mask,up,call):
    return dict(rows=mask.bit_count(),up=(mask&up).bit_count(),hits=(mask&~(up^call)).bit_count())


def verify(model,splits,labels,sessions,size,work):
    design_hash=sha(work/"design.json")
    output={};expected=0;finished=0
    for year,chunk in splits:
        expected+=len(chunk)
        group=output.setdefault(year,dict(dates=[],full=[],rank=[],former=[],common=[],gain=[],gainRank=[]))
        group["dates"].extend(chunk)
        path=work/model/(chunk[0]+".json")
        if not path.exists():
            continue
        prior=read(BASE/model/(chunk[0]+".calls.json"))
        current=read(path)
        if (current["design"]!=design_hash or current["origin"]!=chunk[0] or current["through"]>=chunk[0]
                or [d["origin"] for d in current["days"]]!=chunk or [d["origin"] for d in prior["days"]]!=chunk):
            raise ValueError("Historical comparison origins or training boundaries differ")
        for row,old in zip(current["days"],prior["days"],strict=True):
            s=row["origin"];ok,act,observed,living=labels[s]
            if row["due"]!=sessions[sessions.index(s)+5] or row["eligible"]!=ok or row["actualUp"]!=act:
                raise ValueError("Reported coverage differs from the complete source tape")
            replay_bytes(row,size)
            mask,up=bits(ok),bits(act)
            older=bits(old["eligible"])
            if older&~mask or (up&older)!=bits(old["actualUp"]):
                raise ValueError("Prices or labels changed for the already-covered historical stocks")
            added=mask&~older
            new=bits(row["upCalls"]["ensemble"]);rank=bits(row["upCalls"]["rank_control"])
            previous=bits(old["upCalls"]["ensemble"])
            for key,chosen,call in (("full",mask,new),("rank",mask,rank),("common",older,new),("former",older,previous),
                                     ("gain",added,new),("gainRank",added,rank)):
                group[key].append(dict(origin=s,**counts(chosen,up,call)))
            finished+=1
    full=[v for v in output.values() if [r["origin"] for r in v["full"]]==v["dates"]]
    def periods(key):
        return dict(holdouts=[dict(start=v["dates"][0],end=v["dates"][-1],days=v[key]) for v in full])
    scores={}
    if full:
        for name,new,old in (("all","full","rank"),("previouslyCovered","common","former"),("recovered","gain","gainRank")):
            if all(sum(r["rows"] for r in v[new]) for v in full):
                scores[name]=historical_precision(periods(new),periods(old))
    return dict(requested=expected,completed=finished,fullYears=len(full),scores=scores)


def run(deadline,verify_only=False,multiplicative=False):
    plan,receipt=prepare()
    loader,supplement,work=recovered_inputs,RECEIPT,WORK
    if multiplicative:
        from workstation_factor_reconciliation import RECEIPT as factor_receipt,run as factor_inputs
        loader,supplement,work=factor_inputs,factor_receipt,FOLDER/"reconciled-multiplicative-universe"
    _,recovery=loader()
    if not all(recovery["outcomes"][s]["accepted"] for s in CONTROL):
        raise ValueError("Reconciliation failed at least one known-stock quality control")
    selected=sorted(s for s in receipt["missing"] if recovery["outcomes"][s]["accepted"])
    if not selected:
        raise ValueError("No independently reconciled missing stocks")
    _,_,_,_,sessions,_=baseline_data()
    names=receipt["symbols"]
    cohorts=membership(plan,names,sessions)
    specs=(CALENDAR_VERSION,NEURAL)
    work.mkdir(exist_ok=True)
    design=work/"design.json"
    checked_write(design,dict(input=sha(INPUTS),original=sha(ORIGINAL),supplement=sha(supplement),added=selected,
                             missing=len(receipt["missing"]),rule="Add only independently reconciled, previously absent series. Refit at identical boundaries.",
                             models=list(specs),evaluator=sha(Path(__file__))))
    cube,prices=price_data(sessions,names,receipt["files"])
    bars=fill_recovered(cube,prices,sessions,names,selected)
    history=panel_for_members(cube,sessions,cohorts);del cube
    days={d.origin:d for d in history}
    start,end=plan["evaluation"];origins=[s for s in sessions if start<=s<=end]
    pos={s:i for i,s in enumerate(sessions)}
    masks={s:label_masks(prices,pos[s],cohorts[s]) for s in origins}
    splits=[]
    for year in sorted({s[:4] for s in origins}):
        dates=[s for s in origins if s[:4]==year]
        splits.extend((year,dates[i:i+35]) for i in range(0,len(dates),35))
    evidence={}
    for name in specs:
        folder=work/name;folder.mkdir(exist_ok=True)
        summary=folder/"results.json"
        if not verify_only and not summary.exists():
            if name==NEURAL:
                from workstation_neural_breadth import NeuralBreadthStudy
                model=NeuralBreadthStudy(history,sessions,len(names))
            else:
                model=CalendarBreadthStudy(history,sessions,len(names))
            for i,(_,chunk) in enumerate(splits):
                path=folder/(chunk[0]+".json")
                if path.exists():
                    continue
                if time.time()>deadline-45:
                    break
                fit=model.fit_outer(history,chunk[0],None)
                if fit[-2]>=chunk[0]:
                    raise ValueError("Unsettled outcomes in augmented study")
                rows=[score_day(days[s],fit[0],model,len(names),fit[-1])[0] for s in chunk]
                checked_write(path,dict(design=sha(design),origin=chunk[0],through=fit[-2],days=rows))
                print(name,i+1,"/",len(splits),chunk[-1],flush=True)
            del model
        result=verify(name,splits,masks,sessions,len(names),work)
        result.update(addedStocks=len(selected),missingBefore=len(receipt["missing"]),**bars)
        if result["completed"]==result["requested"]:
            checked_write(summary,result)
        elif not verify_only:
            evidence[name]=result
            break
        evidence[name]=result
    output=work/"results.json"
    if all(name in evidence and evidence[name]["completed"]==evidence[name]["requested"] for name in specs):
        checked_write(output,evidence)
    return evidence


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--until",required=True,type=float)
    cli.add_argument("--verify",action="store_true")
    cli.add_argument("--multiplicative",action="store_true")
    args=cli.parse_args()
    print(run(args.until,args.verify,args.multiplicative))
