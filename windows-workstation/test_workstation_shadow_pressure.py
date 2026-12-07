import unittest
from datetime import date,timedelta
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from workstation_market_analog import MarketAnalog,pressure
from workstation_shadow_live import verified_rows


class ShadowDirectionTests(unittest.TestCase):
    def test_matching_prices_still_require_identical_control_calls(self):
        market={"stocks":[{"symbol":"A","price":4.0},{"symbol":"B","price":8.0}]}
        d=SimpleNamespace(indices=np.array([0,1]),closes=np.array([4.,8.]))
        ref={"predictions":[dict(symbol="A",close=4.,direction=1),dict(symbol="B",close=8.,direction=-1)]}
        with patch("workstation_shadow_live.verified_close",return_value=True):
            p=np.array([.49,.5]);c=np.array([.55,.45])
            rows=verified_rows(market,["A","B"],d,p,c,ref)
            self.assertEqual([r["direction"] for r in rows],[-1,1])
            with self.assertRaises(ValueError):
                verified_rows(market,["A","B"],d,p,c[::-1],ref)

    def test_analog_features_and_training_ignore_unsettled_outcomes(self):
        rng=np.random.default_rng(718)
        dates=[(date(2014,1,1)+timedelta(days=i)).isoformat() for i in range(414)]
        days=[]
        for i,s in enumerate(dates[:-5]):
            x=rng.normal(0,.02,(30,18));x[:,12]=np.exp(x[:,12])
            days.append(SimpleNamespace(origin=s,due=dates[i+5],indices=np.arange(30),equity=x,
                        market=rng.normal(0,.02,10),outcome=rng.normal(0,.02,30)))
        cutoff=dates[394];d=days[394];c=np.linspace(.43,.57,30)
        before=MarketAnalog(days)
        fit=before.fit(cutoff)
        pred=before.predict(fit,d,c)
        for b in days:
            if b.due>=cutoff:
                b.outcome[:]=1000
        changed=MarketAnalog(days);again=changed.fit(cutoff)
        self.assertLess(fit.through,cutoff)
        np.testing.assert_array_equal(pred,changed.predict(again,d,c))
        d.equity[:,12]=np.nan
        features,buckets=pressure(d)
        self.assertTrue(np.isnan(features).all())
        self.assertTrue((buckets==-1).all())
        missing=MarketAnalog(days)
        np.testing.assert_array_equal(c,missing.predict(fit,d,c))


if __name__=="__main__":
    unittest.main()
