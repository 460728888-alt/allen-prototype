"""Additional historical origins for a controlled test of lagged IF futures data."""
import argparse
import hashlib
import json
from functools import partial
from pathlib import Path
import numpy as np
from workstation_breadth_path import BreadthPathStudy
from workstation_crossmarket_study import CURVE_PROTOCOL,evaluate,rolling_period
from workstation_direction_history import LONG_CACHE,archive
from workstation_direction_study import archived_bars,panel
from workstation_early_history import FOLDER as EARLY,INDICES,PERIOD,prepare,sha
from workstation_early_study import close_tape,verify
from workstation_forecasts import FUTURES_VERSION,direction_path
from workstation_forward import FOLDER,create_once,read
from workstation_futures_curve import FuturesCurveStudy,PARAMETERS,load_curve
from workstation_market_factors import FACTORDIR,MAINLAND,snapshot
from workstation_data import active_site


class PairedStudy:
    names=("previous_breadth","curve_breadth","ensemble")
    def __init__(self,days,sessions,values):
        self.models=(BreadthPathStudy(days,sessions),FuturesCurveStudy(days,sessions,values))

    def fit_outer(self,history,cutoff,combine):
        fits=[s.fit_outer(history,cutoff,combine) for s in self.models]
        if fits[0][3:]!=fits[1][3:]:
            raise ValueError("Paired training boundaries differ")
        return [(f[0],f[1]) for f in fits],np.array([0.,1.]),[],*fits[0][3:]

    def components(self,fits,day):
        return np.column_stack([s.components(f,day)@w for s,(f,w) in zip(self.models,fits,strict=True)])


def run(verify_only=False):
    out=FOLDER/("historical-"+FUTURES_VERSION+".json"); calls=out.with_suffix(".calls.json")
    if verify_only and not out.exists():
        raise ValueError("No completed curve challenge")
    if out.exists():
        batch=read(out)["batch"]
    else:
        batch=read(active_site()/"data/status.json")["generatedAt"]
    reference=direction_path(batch,FUTURES_VERSION)
    registration=reference.with_suffix(".protocol.json")
    proof=read(registration)
    if proof["parameters"]!=CURVE_PROTOCOL:
        raise ValueError("Missing registered futures study")
    for field,file in (("sourceSha256","workstation_futures_curve.py"),("breadthSha256","workstation_breadth_path.py"),
                       ("controlSha256","workstation_transition_study.py")):
        if sha(Path(__file__).with_name(file))!=proof[field]:
            raise ValueError("Registered model code changed")
    anchor=read(reference)
    symbols=read(reference.with_suffix(".calls.json"))["symbols"]
    early_receipt,early=prepare(symbols)
    bounds=PARAMETERS["additionalTest"]
    previously_scored={d["origin"] for p in [*anchor["folds"],*anchor["holdouts"]] for d in p["days"]}
    old_index_sets=[{d for d,_ in archived_bars(s,EARLY/"indices",PERIOD)} for s in INDICES]
    index_dates=[snapshot(name,anchor["origin"])[0] for name in MAINLAND]
    # September prices are used solely to settle late-August predictions.
    long_dates=sorted({d for tape in index_dates for d in tape if "2012-01-01"<=d<"2013-09-16"})
    expected=[d for d in long_dates if bounds[0]<=d<=bounds[1]]
    if previously_scored.intersection(expected):
        raise ValueError("Additional origins overlap an existing historical test")
    old_dates=sorted(set.union(*old_index_sets))
    sessions=sorted(set(long_dates).union(old_dates))
    curve,files=load_curve("2013-09-01",sessions)
    included={s for s in symbols if archive(s,LONG_CACHE).is_file()}
    sources=[early_receipt,*files,*[archive(s,LONG_CACHE) for s in sorted(included)],
             *[FACTORDIR/(anchor["origin"]+"-"+name+".json.gz") for name in MAINLAND]]
    hashes=[(str(p.relative_to(FOLDER.parent).as_posix()),sha(p)) for p in sources]
    source_sha=hashlib.sha256(json.dumps(hashes,separators=(",",":")).encode()).hexdigest()
    prices=close_tape(symbols,included,long_dates,LONG_CACHE)
    def recount(tape,r):
        return verify(tape,r,prices,long_dates,symbols,expected,"previous_breadth")
    if out.exists():
        report=read(out)
        if (report["inputSha256"]!=source_sha or report["protocolSha256"]!=sha(registration) or
                report["callsSha256"]!=sha(calls) or report["precision"]!=recount(read(calls),report)):
            raise ValueError("Futures challenge verification failed")
        return report
    early_names=set(early["included"])
    def old_bars(s):
        if s in early_names:
            yield from archived_bars(s,EARLY,PERIOD)
    early_days=panel(old_dates,symbols,old_bars)
    long=panel(long_dates,symbols,partial(archived_bars,folder=LONG_CACHE,period=("2012-01-01","2013-09-16")))
    days=[d for d in early_days if d.due and d.due<long[0].origin]+long
    study=PairedStudy(days,sessions,curve); evidence=[]; periods=[]
    evaluator=partial(evaluate,days,None,0,evidence=evidence,universe_size=len(symbols),specialist=study)
    for year in sorted({d[:4] for d in expected}):
        test=[d for d in long if bounds[0]<=d.origin<=bounds[1] and d.origin.startswith(year)]
        periods.append(rolling_period(evaluator,test,study))
    tape=dict(version=FUTURES_VERSION,batch=batch,bitOrder="little",symbols=symbols,days=evidence)
    report=dict(version=FUTURES_VERSION,batch=batch,years=periods,origins=len(evidence),requested=len(symbols),
                inputSha256=source_sha,protocolSha256=sha(registration),bounds=bounds)
    report["precision"]=recount(tape,report)
    create_once(calls,tape)
    if read(calls)!=tape:
        raise ValueError("Existing futures challenge evidence differs")
    report["callsSha256"]=sha(calls)
    create_once(out,report)
    return read(out)


if __name__=="__main__":
    args=argparse.ArgumentParser()
    args.add_argument("--verify",action="store_true")
    print(json.dumps(run(args.parse_args().verify)["precision"]))
