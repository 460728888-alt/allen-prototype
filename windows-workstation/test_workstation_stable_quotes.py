import unittest

import numpy as np

from workstation_factor_reconciliation import parse
from workstation_signal_calibration import Calibration,masks
from workstation_stable_peers import neighbors


class StableInputsTest(unittest.TestCase):
    def test_factor_parser_preserves_identity_and_ignores_only_trailing_data_comments(self):
        data=b'var sz000001qfq={"total":1,"data":[{"d":"1900-01-01","f":"1.5"}]}\n/* abc123+/= */'
        self.assertEqual(parse("000001.SZ",data),{"1900-01-01":1.5})
        with self.assertRaises(ValueError):
            parse("600036.SS",data)
        with self.assertRaises(ValueError):
            parse("000001.SZ",data+b" accidentally-appended-content")

    def test_exact_peer_weights_match_direct_pairwise_integer_correlations(self):
        rng=np.random.default_rng(1895)
        raw=rng.normal(0,.015,(96,25)).astype(np.float32)
        raw[:31,1]=np.nan
        raw[:,2]=raw[:,3];raw[:,4]=.005
        ids,w=neighbors(raw)
        for i in range(raw.shape[1]):
            peers=[]
            for j in range(len(ids)):
                ok=np.isfinite(raw[:,i])&np.isfinite(raw[:,j])
                if i==j or ok.sum()<70:
                    continue
                a=np.rint(raw[ok,i].astype(float)*10000);b=np.rint(raw[ok,j].astype(float)*10000)
                if not np.ptp(a) or not np.ptp(b):
                    continue
                value=np.rint(np.corrcoef(a,b)[0,1]*1e6)/1e6
                if value>0:
                    peers.append((j,value))
            ranked=sorted(peers,key=lambda p:(-p[1],p[0]))[:16]
            self.assertEqual(ids[i,w[i]>0].tolist(),[j for j,_ in ranked])
            np.testing.assert_allclose(w[i,w[i]>0],[v for _,v in ranked],rtol=1e-7)

    def test_forecasting_does_not_consume_future_calibration_state(self):
        c=Calibration();c.advance("2020-01-02");c.observe(np.full(8,100),np.arange(8)*10)
        early=c.probabilities("2020-01-03")
        c.probabilities("2030-01-02")
        np.testing.assert_array_equal(early,c.probabilities("2020-01-03"))
        self.assertEqual(masks(0b111,[0b011,0b101,0b110]),[0,0,0,1,0,2,4,0])


if __name__=="__main__":
    unittest.main()
