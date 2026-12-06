import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import numpy as np

from workstation_crossmarket_study import verify_ranking,pack_mask,rank_difference_interval
from workstation_forecasts import RANK_VERSION,doubled_ranks,ranking_auc,frozen_stock_rank
from workstation_index_trend import IndexTrendStudy,index_state
from workstation_relative_rank import RelativeRankStudy,regime_weights


class RankForecastTests(unittest.TestCase):
    def test_frozen_rank_is_batch_bound_and_preserves_ties(self):
        status=dict(generatedAt="original",dataThrough="2026-12-04")
        with TemporaryDirectory() as folder,patch("workstation_forecasts.PRIVATE",Path(folder)):
            target=Path(folder)/"model-audits";target.mkdir()
            file=target/f"forward-{RANK_VERSION}-2026-12-04.json"
            ledger=dict(version=RANK_VERSION,marketGeneratedAt="original",origin="2026-12-04",due="2026-12-11",stocks=4,
                        predictions=[dict(symbol=s,rankScore=v) for s,v in zip("ABCD",[.8,.5,.5,.3])])
            file.write_text(json.dumps(ledger))
            rank=frozen_stock_rank("B",status)
            self.assertEqual((rank["first"],rank["last"],rank["stocks"]),(2,3,4))
            self.assertIsNone(frozen_stock_rank("A",{**status,"generatedAt":"later"}))
            self.assertIsNone(frozen_stock_rank("X",status))

    def test_paired_sorting_uncertainty_uses_the_same_dates(self):
        rows=[dict(ranking=dict(primary=.625,control=.5)) for _ in range(13)]
        rows.append(dict(ranking=dict(primary=None,control=None)))
        self.assertEqual(rank_difference_interval([dict(days=rows)]),[.125,.125])

    def test_tilt_preserves_forecast_breadth_and_empty_regimes(self):
        mass=np.array([1.,2.,0.,4.,3.]); levels=np.array([.1,.3,0,.7,.9])
        for target in (.1,.11,.5,.88,.9):
            w=regime_weights(mass,levels,target)
            self.assertEqual(w[2],0.)
            self.assertAlmostEqual(w.sum(),1.)
            self.assertAlmostEqual(w@levels,target)

    def test_ties_and_recount(self):
        score=np.array([.2,.5,.5,.8]); up=np.array([False,True,False,True])
        ranks=doubled_ranks(score)
        self.assertEqual(ranking_auc(ranks,up),.875)
        self.assertIsNone(ranking_auc(ranks,np.zeros(len(up),dtype=bool)))
        encoded=base64.b64encode(ranks.tobytes()).decode("ascii")
        positive=pack_mask(4,np.flatnonzero(score>=.5))
        record=dict(doubledRanks=dict(primary=encoded,control=encoded),upCalls=dict(ensemble=positive,transition_control=positive))
        verify_ranking(record,np.ones(4,dtype=bool),up,{"primary":.875,"control":.875})
        record["upCalls"]["ensemble"]=pack_mask(4,[1,3])
        with self.assertRaisesRegex(ValueError,"binary"):
            verify_ranking(record,np.ones(4,dtype=bool),up,{"primary":.875,"control":.875})

    def test_matured_only_and_timing_preserves_order(self):
        rng=np.random.default_rng(1304); size=40; sessions=[f"{i:04}" for i in range(490)]
        days=[SimpleNamespace(origin=sessions[i],due=sessions[i+5],indices=np.arange(size),
                              equity=rng.normal(0,.04,(size,18)),market=rng.random(10),outcome=rng.normal(0,.04,size))
              for i in range(480)]
        tapes={k:(sessions,np.exp(np.cumsum(rng.normal(0,.012,len(sessions))))) for k in ("shanghai","shenzhen")}
        cutoff=sessions[455]; origin=days[461]
        def predict():
            model=IndexTrendStudy(days,sessions,size,tapes)
            fit,weights,_,latest,_=model.fit_outer(days,cutoff,None)
            self.assertLess(latest,cutoff)
            p=model.components(fit,origin)
            standalone=RelativeRankStudy(days,sessions,size)
            f,*_=standalone.fit_outer(days,cutoff,None)
            np.testing.assert_array_equal(p[:,0],standalone.components(f,origin)[:,2])
            np.testing.assert_array_equal(doubled_ranks(p[:,0]),doubled_ranks(p[:,2]))
            return p@weights
        original=predict()
        for d in days:
            if d.due>=cutoff:
                d.outcome[:]=np.nan
            if d.origin>origin.origin:
                d.equity.fill(.9)
        for _,v in tapes.values():
            v[462:]*=10
        np.testing.assert_array_equal(original,predict())
        self.assertTrue(np.isnan(index_state(*tapes["shanghai"],"0100")).all())
