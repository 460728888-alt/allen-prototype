import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from workstation_forecasts import price_features, chronos_five
from workstation_forward import create_once, read, settle


class FiveDayResearch(unittest.TestCase):
    def test_origin_features_match_live_input_and_do_not_see_later_bars(self):
        prices=np.arange(40.,80.)
        batched=price_features(np.lib.stride_tricks.sliding_window_view(prices,21))
        np.testing.assert_array_equal(batched[3],price_features(prices[3:24])[0])
        self.assertTrue(np.isfinite(price_features(np.ones(21))).all())
        self.assertEqual(chronos_five([20.]*125,18.,24.,28.),(15.,21.,25.))

    def test_freeze_is_immutable_and_incomparable_outcomes_do_not_count_as_misses(self):
        with TemporaryDirectory() as folder:
            path=Path(folder)/"forecast.json"
            create_once(path,{"origin":"original"})
            create_once(path,{"origin":"later"})
            self.assertEqual(read(path)["origin"],"original")
        prediction={"close":10.,"direction":1,"return":.02}
        frozen={"origin":"2026-12-04","due":"2026-12-11","version":"test",
                "predictions":[dict(prediction,symbol=s) for s in ["A","B","C","D","E","F"]]}
        quality={"state":"ok","priceBasis":"judgment_day_raw","corporateActions":[],
                 "dataThrough":frozen["due"],"historyStart":"2026-01-05"}
        stock={"generatedAt":"batch","dataThrough":frozen["due"],"price":11.,
               "source":{"closingCheck":{"state":"match","date":frozen["due"]}}}
        market={"dataThrough":frozen["due"],"generatedAt":"batch","stocks":[dict(stock,symbol="A",data=quality),
                dict(stock,symbol="B",data={**quality,"corporateActions":[{"date":"2026-12-08"}]}),
                dict(stock,symbol="D",data=quality,source={"closingCheck":{"state":"match","date":"2026-12-10"}}),
                dict(stock,symbol="E",data=quality,price=float("nan")),
                dict(stock,symbol="F",data={**quality,"historyStart":"2026-12-09"})]}
        result=settle(frozen,market)
        self.assertEqual((result["hits"],result["nonflat"],result["unscored"]),(1,1,5))
        with self.assertRaises(ValueError):
            settle(frozen,{**market,"dataThrough":"2026-12-10"})
