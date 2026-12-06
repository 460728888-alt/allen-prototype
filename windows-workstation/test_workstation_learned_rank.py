import unittest
from types import SimpleNamespace

import numpy as np

from workstation_boost_rank import training_group, training_split, centered_order
from workstation_market_vote import experts, vote_weights, MarketVoteStudy


class LearnedRankChecks(unittest.TestCase):
    def test_training_and_calibration_require_mature_labels(self):
        days=[SimpleNamespace(origin=f"{i:04}",due=f"{i+5:04}",outcome=np.ones(25)) for i in range(600)]
        train,cal=training_split(days,"0550")
        self.assertEqual(len(cal),90)
        self.assertLess(train[-1].due,cal[0].origin)
        self.assertLess(cal[-1].due,"0550")
        self.assertEqual(train[-1].due,"0454")

    def test_group_sampling_is_independent_of_direction(self):
        d=SimpleNamespace(origin="2020-01-06",outcome=np.linspace(.01,1,100))
        x=np.arange(100)[:,None]
        a,first=training_group(d,x)
        d.outcome=-d.outcome
        b,second=training_group(d,x)
        np.testing.assert_array_equal(a,b)
        self.assertEqual(len(a),64)
        self.assertEqual(sorted(set(first)),list(range(5)))
        np.testing.assert_array_equal(first+second,np.full(64,4))
        np.testing.assert_allclose(centered_order([3,2,2,1]),[.75,0,0,-.75])

    def test_all_market_experts_preserve_stock_order_and_parent(self):
        scores=np.array([.1,.24,.59,.60,.95])
        for breadth in (0,.5,1):
            p=experts(scores,breadth)
            np.testing.assert_allclose(p[:,0],scores)
            self.assertTrue((np.diff(p,axis=0)>=0).all())
        utility=np.zeros((50,7))
        utility[:,2]=.1
        weights=vote_weights(utility,np.ones(50))
        self.assertAlmostEqual(weights.sum(),1.)
        self.assertGreater(weights[2],weights[1])
        self.assertGreater(weights[0],.25)

    def test_shadow_ledger_ignores_future_label_changes(self):
        from workstation_direction_study import Day
        from datetime import date,timedelta
        rng=np.random.default_rng(15)
        dates=[(date(2018,1,1)+timedelta(days=i)).isoformat() for i in range(447)]
        days=[]
        for i,origin in enumerate(dates[:-5]):
            equity=rng.uniform(-.02,.02,(24,18))
            market=rng.uniform(.1,.9,10)
            outcome=rng.normal(0,.015,24)
            days.append(Day(origin,dates[i+5],np.arange(24),equity,market,outcome,np.full(24,10.)))
        def forecast():
            study=MarketVoteStudy(days,dates,24)
            fit,*_=study.fit_outer(days,dates[400],None)
            ledger=[r for r in study.shadow if r.due<dates[400]]
            self.assertTrue(ledger)
            self.assertTrue(all(r.fit_through<r.origin<r.due for r in ledger))
            return study.components(fit,days[400])
        expected=forecast()
        for d in days:
            if d.due>=dates[400]:
                d.outcome[:]*=-1
        np.testing.assert_allclose(expected,forecast(),rtol=0,atol=0)


if __name__=="__main__":
    unittest.main()
