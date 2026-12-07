"""Additional locked 2023 test and real minute-tape probes of the volume rule."""
import argparse
import json
from datetime import datetime
from pathlib import Path

import numpy as np

from workstation_entry_study import FOLDER,VERSION,fit,history,shortlist,summarize,digest
from workstation_data import active_site,RELEASES
from workstation_forward import CHINA,read,create_once


def run(verify=False):
    data=active_site()/'data'
    reg=FOLDER/'challenge-2023.protocol.json'
    if reg.exists():
        batch=read(reg)['batch']
        if read(data/'status.json')['generatedAt']!=batch:
            data=next((p/'data' for p in RELEASES.iterdir() if (p/'data/status.json').exists()
                       and read(p/'data/status.json')['generatedAt']==batch),None)
            if data is None:
                raise ValueError("Registered release no longer available locally")
    market=read(data/'market.json')
    symbols=sorted(s['symbol'] for s in market['stocks'] if s['data']['state']=='ok')
    sessions=read(data/'calendar.json')['sessions']
    rule=dict(version=VERSION,fromDate='2023-01-03',through='2023-10-31',batch=market['generatedAt'],
              modelSha256=digest(Path(__file__).with_name('workstation_entry_relative.py')),
              featureSha256=digest(Path(__file__).with_name('workstation_entry_model.py')))
    create_once(reg,rule)
    if read(reg)!=rule:
        raise ValueError('Use the registered market batch for the challenge')
    days=history(data,market,symbols,sessions)
    test=[d for d in days if rule['fromDate']<=d.origin<=rule['through']]
    if test[0].origin!=rule['fromDate'] or test[-1].origin!=rule['through']:
        raise ValueError('Incomplete additional period')
    rows=[]
    for i,d in enumerate(test):
        if i%35==0:
            model=fit(days,d.origin)
        ok=np.isfinite(d.returns)
        picks=[dict(**p,outcome=float(d.returns[j]) if ok[j] else None) for j,p in shortlist(model,d,symbols)]
        rows.append(dict(origin=d.origin,entry=d.entry,due=d.due,picks=picks,marketUp=float(np.mean(d.returns[ok]>0))))
    tape=FOLDER/'challenge-2023.calls.json'
    create_once(tape,rows)
    if read(tape)!=rows:
        raise ValueError('Additional period differs on replay')
    summary=dict(version=VERSION,**{'from':test[0].origin,'through':test[-1].origin},total=summarize(rows),
                 callsSha256=digest(tape),protocolSha256=digest(reg))
    out=FOLDER/'challenge-2023.json'
    create_once(out,summary)
    if read(out)!=summary:
        raise ValueError('Additional study totals changed')
    # Retrospective probe candidates never share a filename or schema with a live watchlist.
    if not verify:
        last=days[-6:]
        model=fit(days,last[0].origin)
        picks=[]
        for d in last:
            i=sessions.index(d.origin)
            picks.extend(dict(**p,origin=d.origin,entry=sessions[i+1]) for _,p in shortlist(model,d,symbols))
        probe=FOLDER/('replay-sample-'+market['dataThrough']+'.json')
        create_once(probe,dict(kind='retrospective',batch=market['generatedAt'],picks=picks))
    return summary


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--verify',action='store_true')
    print(json.dumps(run(parser.parse_args().verify)['total']))
