import json
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import numpy as np
from workstation_entry_model import panel
from workstation_entry_relative import top
import workstation_entry_study as study


class EntryChecks(TestCase):
    def test_open_targets_do_not_change_close_features(self):
        dates=[f'2026-{i:03d}' for i in range(40)]
        def load(opening,locked):
            bars={d:[100+i,100+i,104+i,97+i,1000+i] for i,d in enumerate(dates)}
            bars[dates[21]][1]=opening
            if locked:
                bars[dates[21]]=[121]*4+[1000]
            return panel(dates,['x'],lambda s:bars.items())[0]
        a,b,c=load(119,False),load(122,False),load(121,True)
        np.testing.assert_array_equal(a.x,b.x)
        self.assertAlmostEqual(a.returns[0],125/119-1)
        self.assertAlmostEqual(b.returns[0],125/122-1)
        self.assertTrue(np.isnan(c.returns[0]))

    def test_ties_can_leave_slots_empty(self):
        rows=[(1,2,i,{}) for i in range(6)]
        self.assertEqual(top(rows,5),[])
        rows[4]=(2,4,4,{})
        self.assertEqual(top(rows,5),[(4,{})])

    def test_freeze_and_two_independent_settlement_prices(self):
        days=['2026-12-04','2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11']
        sym='600036.SS';other='000001.SZ'
        def listed(s,date,batch,price):
            return dict(symbol=s,name=s,price=price,generatedAt=batch,dataThrough=date,
                        data=dict(state='ok',dataThrough=date,priceBasis='judgment_day_raw'),
                        source=dict(closingCheck=dict(date=date,state='match')))
        with TemporaryDirectory() as raw:
            base=Path(raw);data=base/'data';data.mkdir();(data/'stocks').mkdir()
            def save(p,doc):p.write_text(json.dumps(doc))
            first=days[0];last=days[-1]
            save(data/'status.json',dict(closingCheck=dict(date=first),generatedAt='batch1'))
            market=dict(generatedAt='batch1',dataThrough=first,stocks=[listed(s,first,'batch1',10.) for s in (sym,other)])
            day=SimpleNamespace(origin=first,ids=np.arange(2),close=np.array([10.,10.]))
            pick=dict(symbol=sym,close=10.,breakout=10.,maxAsk=10.2,invalidation=9.8)
            now=datetime.fromisoformat('2026-12-04T17:00:00+08:00')
            deadline=datetime.fromisoformat('2026-12-07T09:15:00+08:00')
            with patch.object(study,'FOLDER',base),patch.object(study,'shortlist',return_value=[(0,pick)]):
                args=(data,market,days,day,[None,None,None,{}],[sym,other],now)
                with self.assertRaisesRegex(ValueError,"verified closes"):
                    study.freeze(data,{**market,"stocks":[]},*args[2:],clock=lambda:now)
                self.assertEqual(study.freeze(*args,clock=lambda:deadline),'outside_sealing_window')
                self.assertEqual(study.freeze(*args,clock=lambda:now),'sealed')
                path=base/('watch-'+first+'.json')
                original=path.read_bytes()
                self.assertEqual(study.freeze(*args,clock=lambda:now),'already_sealed')
                self.assertEqual(path.read_bytes(),original)
                save(data/'status.json',dict(dataThrough=last,closingCheck=dict(date=last),generatedAt='batch2'))
                save(data/'market.json',dict(dataThrough=last,generatedAt='batch2',
                     stocks=[listed(sym,last,'batch2',11.),listed(other,last,'batch2',9.)]))
                for s,end in ((sym,11.),(other,9.)):
                    bars=[dict(date=d,complete=True,open=10.,close=end if d==last else 10.,high=11.5,low=8.8,volume=100) for d in days]
                    save(data/'stocks'/(s+'.json'),dict(symbol=s,generatedAt='batch2',data=dict(corporateActions=[]),history=bars))
                alert=dict(entrySession=days[1],planSealedAt=now.isoformat(),marketGeneratedAt='batch1',ask=10.1)
                with patch.object(study,'trigger_observations',return_value={sym:(days[1]+'T09:42:00+08:00',alert)}):
                    study.settle(data,days,last)
                    score=study.read(path.with_suffix('.scored.json'))
                    self.assertAlmostEqual(score['opening']['mean'],.1)
                    self.assertAlmostEqual(score['observedAsk']['mean'],11/10.1-1)
                    self.assertEqual(score['benchmark']['scored'],2)
                    self.assertEqual(score['benchmark']['up'],1)
                    study.settle(data,days,last)
                    self.assertEqual(score,study.read(path.with_suffix('.scored.json')))
