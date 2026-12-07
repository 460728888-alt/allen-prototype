"""Register, replay and prospectively seal the next-open shortlist."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import sqlite3

import numpy as np

from workstation_data import PRIVATE,ROOT,RELEASES,active_site
from workstation_entry_model import history
from workstation_entry_relative import RULE,VERSION,fit,shortlist
from workstation_forward import CHINA,create_once,read,verified_close

FOLDER=PRIVATE/"entry-plans"/"v2"


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def metric(values):
    v=np.array([x for x in values if x is not None],dtype=float)
    return dict(scored=len(v),up=int((v>0).sum()),flat=int((v==0).sum()),
                avgWin=float(v[v>0].mean()) if (v>0).any() else None,
                avgLoss=float(-v[v<0].mean()) if (v<0).any() else None,
                mean=float(v.mean()) if len(v) else None,
                meanNet=float(v.mean()-RULE['roundTripCost']) if len(v) else None)


def summarize(rows):
    selected=[p['outcome'] for r in rows for p in r['picks']]
    common=[r for r in rows if r['marketUp'] is not None]
    n=sum(sum(p['outcome'] is not None for p in r['picks']) for r in common)
    base=sum(r['marketUp']*sum(p['outcome'] is not None for p in r['picks']) for r in common)
    return dict(origins=len(rows),empty=sum(not r['picks'] for r in rows),selected=len(selected),
                unscored=sum(x is None for x in selected),baselineUp=base/n if n else None,**metric(selected))


def freeze(data,market,calendar,day,model,symbols,now,clock=lambda:datetime.now(CHINA)):
    origin=day.origin
    i=calendar.index(origin)
    if i+5>=len(calendar):
        return 'calendar_pending'
    entry,due=calendar[i+1],calendar[i+5]
    path=FOLDER/('watch-'+origin+'.json')
    if path.exists():
        return 'already_sealed'
    when=lambda d,t:datetime.fromisoformat(d+'T'+t+':00+08:00')
    if not when(origin,'15:05')<=now<when(entry,'09:15'):
        return 'outside_sealing_window'
    status=read(data/'status.json')
    if status.get('closingCheck',{}).get('date')!=origin or status['generatedAt']!=market['generatedAt']:
        raise ValueError("Unverified release for watchlist")
    permitted={s['symbol']:s['price'] for s in market['stocks'] if verified_close(s,market)}
    if not permitted:
        raise ValueError("No independently verified closes for pre-opening selection")
    names={s['symbol']:s['name'] for s in market['stocks']}
    picks=[dict(**p,name=names[p['symbol']]) for _,p in shortlist(model,day,symbols,permitted)]
    stamp=clock()
    if not when(origin,'15:05')<=stamp<when(entry,'09:15'):
        return 'outside_sealing_window'
    universe={symbols[idx]:permitted[symbols[idx]] for idx,c in zip(day.ids,day.close,strict=True)
              if symbols[idx] in permitted and abs(c-permitted[symbols[idx]])<=.005}
    if not universe:
        raise ValueError("No matching features and verified prices for the frozen benchmark")
    create_once(path,dict(version=VERSION,batch=market['generatedAt'],origin=origin,entry=entry,due=due,
                          sealedAt=stamp.isoformat(),rules=RULE,fit=model[3],picks=picks,universe=universe))
    return 'sealed'


def trigger_observations(origin):
    path=PRIVATE/'entry-alerts.sqlite3'
    if not path.is_file():
        return {}
    with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True) as db:
        rows=db.execute("SELECT signal,first_seen,payload FROM observations WHERE signal LIKE ?",
                        ('watchlive:%@'+origin,)).fetchall()
    return {key.split(':')[1].split('@')[0]:(first,json.loads(payload)) for key,first,payload in rows}


def settle(data,calendar,today):
    for path in FOLDER.glob('watch-????-??-??.json'):
        plan=read(path)
        out=path.with_suffix('.scored.json')
        if out.exists() or plan['due']>today:
            continue
        dirs=[data] if plan['due']==today else [r/'data' for r in sorted(RELEASES.iterdir(),reverse=True) if (r/'data/status.json').is_file()]
        for candidate in dirs:
            status=read(candidate/'status.json')
            if status['dataThrough']!=plan['due'] or status.get('closingCheck',{}).get('date')!=plan['due']:
                continue
            market=read(candidate/'market.json')
            if market['generatedAt']!=status['generatedAt']:
                continue
            lookup={s['symbol']:s for s in market['stocks'] if verified_close(s,market)}
            alerts=trigger_observations(plan['origin'])
            rows=[]
            i=calendar.index(plan['origin'])
            span=calendar[i:i+6]
            if len(span)!=6 or [span[1],span[-1]]!=[plan['entry'],plan['due']]:
                raise ValueError("Target trading dates changed")
            picks={p['symbol']:p for p in plan['picks']}
            universe=plan['universe']
            if not set(picks).issubset(universe):
                raise ValueError("Watchlist outside frozen market benchmark")
            comparable=[]
            for sym,origin_close in universe.items():
                p=picks.get(sym)
                result=dict(symbol=sym,openingReturn=None,alertReturn=None)
                if p:
                    rows.append(result)
                if sym not in lookup:
                    continue
                detail=read(candidate/'stocks'/(sym+'.json'))
                bars=[b for b in detail['history'] if b['date'] in span]
                actions=detail['data'].get('corporateActions')
                if (detail['generatedAt']!=market['generatedAt'] or detail['symbol']!=sym or [b['date'] for b in bars]!=span or
                    not isinstance(actions,list) or any(plan['origin']<a['date']<=plan['due'] for a in actions) or
                    any(not b.get('complete') or b.get('missingSession') or not b.get('close',0)>0 for b in bars) or
                    abs(bars[0]['close']-origin_close)>.005 or abs(bars[-1]['close']-lookup[sym]['price'])>.005):
                    continue
                if not all(b.get('volume',0)>0 and b.get('high',0)>b.get('low',0)>0 for b in (bars[1],bars[-1])):
                    continue
                if bars[1].get('open',0)>0:
                    result['openingReturn']=bars[-1]['close']/bars[1]['open']-1
                    comparable.append(result['openingReturn'])
                if p and sym in alerts:
                    first,event=alerts[sym]
                    if (event.get('entrySession')==plan['entry'] and event.get('planSealedAt')==plan['sealedAt'] and
                        event.get('marketGeneratedAt')==plan['batch'] and p['breakout']<=event.get('ask',0)<=p['maxAsk'] and
                        datetime.fromisoformat(first).astimezone(CHINA).date().isoformat()==plan['entry']):
                        result.update(alertReturn=bars[-1]['close']/event['ask']-1,firstObserved=first,ask=event['ask'])
            create_once(out,dict(version=VERSION,origin=plan['origin'],due=plan['due'],planSha256=digest(path),
                                 batch=market['generatedAt'],rows=rows,opening=metric([r['openingReturn'] for r in rows]),
                                 observedAsk=metric([r['alertReturn'] for r in rows]),benchmark=metric(comparable)))
            break


def run(verify=False):
    FOLDER.mkdir(parents=True,exist_ok=True)
    data=active_site()/'data'
    market=read(data/'market.json')
    batch=market['generatedAt']; today=market['dataThrough']
    symbols=sorted(s['symbol'] for s in market['stocks'] if s['data']['state']=='ok')
    calendar=read(data/'calendar.json')['sessions']
    key=hashlib.sha256(batch.encode()).hexdigest()
    report=FOLDER/('audit-'+key+'.json')
    tape=report.with_suffix('.calls.json')
    reg=report.with_suffix('.protocol.json')
    source=digest(Path(__file__).with_name('workstation_entry_model.py'))
    doc=dict(version=VERSION,rules=RULE,featureSha256=source,modelSha256=digest(Path(__file__).with_name('workstation_entry_relative.py')),
             batch=batch,firstTest="2024-01-02",touchPrice="first observed best ask",sort="predicted net return, combined relative score, omit capacity ties")
    create_once(reg,doc)
    if read(reg)!=doc:
        raise ValueError("Entry research protocol changed")
    settle(data,calendar,today)
    if report.exists() and not verify:
        i=calendar.index(today)
        if (FOLDER/('watch-'+today+'.json')).exists():
            return read(report)['total'],'already_sealed'
        if i+1<len(calendar) and datetime.now(CHINA)>=datetime.fromisoformat(calendar[i+1]+'T09:15:00+08:00'):
            return read(report)['total'],'outside_sealing_window'
    days=history(data,market,symbols,calendar)
    test=[d for d in days if d.origin>=doc['firstTest'] and d.due]
    if not test or not symbols:
        raise ValueError("No matched entry study dates")
    # Always give a live release its chance to seal before doing the historical replay.
    latest=days[-1]
    current=fit(days,today)
    state=freeze(data,market,calendar,latest,current,symbols,datetime.now(CHINA)) if not verify else 'verified'
    if report.exists() and not verify:
        return read(report)['total'],state
    rows=[]; refits=[]
    for i,d in enumerate(test):
        if i%RULE['refit']==0:
            model=fit(days,d.origin)
            refits.append(model[3])
        eligible=np.isfinite(d.returns)
        picks=[dict(**p,outcome=float(d.returns[j]) if eligible[j] else None) for j,p in shortlist(model,d,symbols)]
        rows.append(dict(origin=d.origin,entry=d.entry,due=d.due,picks=picks,
                         marketUp=float(np.mean(d.returns[eligible]>0)) if eligible.any() else None))
    document=dict(batch=batch,version=VERSION,refits=refits,days=rows)
    create_once(tape,document)
    if read(tape)!=document:
        raise ValueError("Entry shortlist or stock outcomes differ on replay")
    by_year={y:summarize([r for r in rows if r['origin'][:4]==y]) for y in sorted({r['origin'][:4] for r in rows})}
    summary=dict(version=VERSION,batch=batch,fromDate=test[0].origin,through=test[-1].origin,byYear=by_year,total=summarize(rows),
                 callsSha256=digest(tape),protocolSha256=digest(reg))
    create_once(report,summary)
    if read(report)!=summary:
        raise ValueError("Entry audit summary differs")
    return summary['total'],state


if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('--verify',action='store_true')
    print(json.dumps(run(args.parse_args().verify),ensure_ascii=True))
