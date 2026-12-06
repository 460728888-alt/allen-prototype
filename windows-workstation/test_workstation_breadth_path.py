from types import SimpleNamespace
import unittest
import numpy as np

from workstation_breadth_path import BreadthPathStudy,path_states
from workstation_transition_study import TransitionStudy
from workstation_early_study import verify
from workstation_futures_curve import FuturesCurveStudy,curve,publications


class BreadthPathTests(unittest.TestCase):
    def test_matured_only_and_original_control(self):
        rng=np.random.default_rng(832)
        dates=[f"{i:04}" for i in range(430)]
        days=[SimpleNamespace(origin=dates[i],due=dates[i+5],indices=np.arange(36),market=rng.normal(size=10),
                              equity=rng.normal(size=(36,18)),outcome=rng.normal(rng.normal(),1,36)) for i in range(422)]
        cutoff=dates[404]; day=days[406]
        previous=TransitionStudy(days)
        control,_,_,boundary,_=previous.fit_outer(days,cutoff,None)
        def scores():
            study=BreadthPathStudy(days,dates)
            fit,w,_,latest,_=study.fit_outer(days,cutoff,None)
            self.assertEqual(latest,boundary)
            self.assertEqual(latest,dates[403])
            p=study.components(fit,day)
            np.testing.assert_array_equal(p[:,0],previous.components(control,day)[:,1])
            self.assertTrue(np.isfinite(p).all())
            np.testing.assert_array_equal(w,[.5,0,.5])
            return p@w
        original=scores()
        for d in days:
            if d.due>=cutoff:
                d.outcome[:]=np.nan
            if d.origin>day.origin:
                d.equity[:]=999
                d.market[:]=999
        np.testing.assert_array_equal(original,scores())

    def test_path_window_restarts_after_a_missing_session(self):
        days=[SimpleNamespace(origin=str(i)) for i in [0,1,2,3,4,6]]
        states=path_states(days,{d.origin:(np.full(12,float(d.origin)),None) for d in days},[str(i) for i in range(7)])
        np.testing.assert_equal(states["4"][12:20],np.full(8,2.))
        self.assertTrue(np.isnan(states["6"][12:20]).all())

    def test_replay_checks_symbol_order(self):
        with self.assertRaisesRegex(ValueError,"cohort"):
            verify(dict(symbols=["B","A"],version="v",batch="b",bitOrder="little"),dict(version="v",batch="b"),np.empty((0,2)),[],["A","B"])

    def test_futures_features_use_exact_previous_exchange_session(self):
        sessions=["2026-12-03","2026-12-04","2026-12-07","2026-12-08"]
        dates=[SimpleNamespace(origin=d,equity=np.ones((40,18)),market=np.ones(10)) for d in sessions]
        quotes={s:np.full(6,i+1.) for i,s in enumerate(sessions)}
        a=FuturesCurveStudy(dates,sessions,quotes)
        np.testing.assert_equal(a.states[sessions[2]][-18:-12],np.full(6,2.))
        quotes[sessions[2]]=np.full(6,999.)
        np.testing.assert_equal(a.states[sessions[2]],FuturesCurveStudy(dates,sessions,quotes).states[sessions[2]])
        del quotes[sessions[1]]
        self.assertTrue(np.isnan(FuturesCurveStudy(dates,sessions,quotes).states[sessions[2]][-18:]).all())
        daily=[path.stem for path,_ in publications(sessions[2],sessions) if path.suffix==".xml"]
        self.assertEqual(daily,["20261203","20261204"])

    def test_contract_spreads_use_delivery_months_and_reject_duplicates(self):
        rows=[("IF2701",105.,101.,10,40),("IF2612",100.,100.,40,60),("IO2612-C-3900",5.,4.,2,1)]
        value=curve(rows)
        np.testing.assert_allclose(value[:4],[np.log(1.05),np.log(1.05),.8,.6])
        with self.assertRaisesRegex(ValueError,"duplicate"):
            curve([*rows,rows[0]])
