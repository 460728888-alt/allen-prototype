import unittest
from datetime import date,timedelta

import numpy as np

from workstation_direction_study import Day
from workstation_peer_disclosure import neighbors, peer_features


class PeerInputsTest(unittest.TestCase):
    def test_overlapping_observations_and_exclusion_of_self(self):
        rng=np.random.default_rng(13)
        a=rng.normal(0,.01,96)
        prices=np.column_stack((a,a,rng.normal(0,.01,96),-a))
        prices[:72,2]=np.nan
        ids,weights=neighbors(prices)
        self.assertEqual(ids[0,0],1)
        self.assertGreater(weights[0,0],.999)
        self.assertFalse(np.any(weights[ids==2]))
        for i,row in enumerate(ids):
            self.assertFalse(any(j==i and w>0 for j,w in zip(row,weights[i],strict=True)))

    def test_changing_later_stock_returns_does_not_redefine_earlier_peers(self):
        rng=np.random.default_rng(12)
        sessions=[(date(2018,1,1)+timedelta(days=i)).isoformat() for i in range(130)]
        days=[Day(d,None,np.arange(36),rng.normal(0,.02,(36,18)).astype(np.float32),
                  rng.normal(size=10),np.zeros(36),np.ones(36)) for d in sessions]
        a=peer_features(days,sessions,36)
        for d in days[100:]:
            d.equity[:]=rng.normal(0,.02,d.equity.shape)
        b=peer_features(days,sessions,36)
        for d in sessions[:100]:
            np.testing.assert_equal(a[d],b[d])
        self.assertTrue(any(not np.array_equal(a[d],b[d]) for d in sessions[100:]))
