import base64
import unittest

import numpy as np

from workstation_disclosed_challenge import label_masks,membership


class HistoricalUniverseChecks(unittest.TestCase):
    def test_reports_only_change_membership_after_publication(self):
        plan={"reports":{"2020":{"date":"2021-03-30","members":["a","b"]},
                         "2021":{"date":"2022-03-31","members":["b","c"]}}}
        dates=["2021-03-30","2021-03-31","2022-03-31","2022-04-01"]
        out=membership(plan,["a","b","c"],dates)
        self.assertNotIn(dates[0],out)
        np.testing.assert_array_equal(out[dates[1]],[0,1])
        np.testing.assert_array_equal(out[dates[2]],[0,1])
        np.testing.assert_array_equal(out[dates[3]],[1,2])

    def test_outcome_uses_origin_membership_and_tracks_missing_and_flat(self):
        prices=np.ones((26,5))
        prices[-1]=[2,.5,1,3,4]
        prices[23,3]=np.nan
        ok,up,observed,possible=label_masks(prices,20,np.array([0,1,2,3]))
        self.assertEqual(int.from_bytes(base64.b64decode(ok),"little"),0b11)
        self.assertEqual(int.from_bytes(base64.b64decode(up),"little"),1)
        self.assertEqual((observed,possible),(3,4))
