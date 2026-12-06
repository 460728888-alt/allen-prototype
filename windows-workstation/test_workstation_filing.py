import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

import workstation_filing_history as filings
from workstation_disclosure_study import probability_offset
from workstation_crossmarket_study import historical_precision,prospective_cutoff,rolling_period,FILING_METHODS,FIELDS
from workstation_transition_study import TransitionStudy
from workstation_forward import settlement_origins


class FilingStudyTests(unittest.TestCase):
    def test_observable_versions_and_expiry(self):
        symbols=[f"{i:06}.SZ" for i in range(1,13)]
        dates=["2024-04-30","2024-05-01","2024-05-10","2024-05-11","2026-06-01"]
        days=[SimpleNamespace(origin=d,indices=np.arange(12)) for d in dates]
        with TemporaryDirectory() as folder, patch.object(filings,"ROOT",Path(folder)):
            for path,chunk in filings.groups(symbols,dates[-1]):
                path.parent.mkdir(parents=True,exist_ok=True)
                rows=[]
                for symbol in chunk:
                    i=symbols.index(symbol)
                    common=[symbol,symbol[:6],"2023-12-31","2024-04-28","2024-04-29","2024-04-30"]
                    if i==11:
                        common[4]=None
                    rows.append([*common,i,1,None,i,2,1])
                    if i==0:
                        rows.append([symbol,symbol[:6],"2024-03-31","2024-04-29","2024-05-10","2024-05-02",99,1,None,99,2,1])
                with gzip.open(path,"wt",encoding="utf8") as f:
                    json.dump(dict(table=filings.TABLE,columns=filings.COLUMNS,through=dates[-1],symbols=chunk,endpoint=filings.ENDPOINT,rows=rows),f)
            x,support,count=filings.filing_features(days,symbols,dates[-1])
        self.assertEqual(count,13)
        self.assertEqual([support[d] for d in dates],[0,11,11,11,0])
        np.testing.assert_array_equal(x[dates[1]],x[dates[2]])
        self.assertLess(x[dates[2]][0,0],0)
        self.assertGreater(x[dates[3]][0,0],0)
        self.assertTrue(all((v[:,2]==0).all() and (v[-1]==0).all() for v in x.values()))

    def test_calibration_maturity_and_neutrality(self):
        history=[("2023-01-06",np.array([.25,.75]),np.array([0,1]))]
        with self.assertRaises(ValueError):
            probability_offset(history,"2023-01-06")
        self.assertAlmostEqual(probability_offset(history,"2023-01-09"),0)
        bullish=[("2023-01-06",np.full(10,.5),np.ones(10))]
        self.assertGreater(probability_offset(bullish,"2023-01-09"),0)

    def test_rolling_period_counts_each_origin_once(self):
        days=[SimpleNamespace(origin=f"{i:03}",indices=[1,2]) for i in range(78)]
        def evaluate(test):
            rows=[dict(origin=d.origin,**dict.fromkeys(FIELDS,2)) for d in test]
            return dict(start=test[0].origin,end=test[-1].origin,trainThrough="past",inner=[],days=rows,
                        methods={n:dict.fromkeys(FIELDS,2*len(rows)) for n in FILING_METHODS})
        result=rolling_period(evaluate,days,SimpleNamespace(names=FILING_METHODS,coverage=dict.fromkeys([d.origin for d in days],1)))
        self.assertEqual([s["start"] for s in result["refits"]],["000","035","070"])
        self.assertEqual(result["methods"]["ensemble"]["rows"],156)
        self.assertEqual((result["filingSupport"],result["forecastable"]),(78,156))

    def test_live_cadence_uses_exchange_sessions(self):
        sessions=["2026-12-04"]+[str(d) for d in np.busday_offset("2026-12-07",np.arange(48))]
        self.assertEqual(prospective_cutoff(sessions,sessions[34]),sessions[0])
        self.assertEqual(prospective_cutoff(sessions,sessions[35]),sessions[35])

    def test_settlement_requires_all_intervening_exchange_closes(self):
        dates=["2026-12-04","2026-12-07","2026-12-08","2026-12-09","2026-12-10","2026-12-11"]
        sym="000001.SZ"
        stock=dict(symbol=sym,price=11,generatedAt="release",dataThrough=dates[-1],
                   source={"closingCheck":{"date":dates[-1],"state":"match"}},
                   data={"state":"ok","dataThrough":dates[-1],"priceBasis":"judgment_day_raw"})
        market=dict(generatedAt="release",dataThrough=dates[-1],stocks=[stock])
        with TemporaryDirectory() as folder:
            data=Path(folder);(data/"stocks").mkdir()
            (data/"calendar.json").write_text(json.dumps({"sessions":dates}))
            bars=[dict(date=d,complete=True,close=10 if d==dates[0] else 11) for d in dates]
            def check(rows):
                detail=dict(symbol=sym,generatedAt="release",dataThrough=dates[-1],history=rows)
                (data/"stocks"/(sym+".json")).write_text(json.dumps(detail))
                return settlement_origins(data,market,dates[0])
            self.assertEqual(check(bars),{sym:10})
            self.assertEqual(check(bars[:2]+bars[3:]),{})
            self.assertEqual(check([*bars[:1],{**bars[1],"missingSession":True},*bars[2:]]),{})
            self.assertEqual(check([*bars[:-1],{**bars[-1],"close":12}]),{})

    def test_paired_uncertainty_rejects_mismatched_dates(self):
        def report(hits):
            return {"holdouts":[{"start":"01","end":"22","days":[dict(origin=str(i),hits=hits,rows=100,up=45) for i in range(22)]}]}
        a,b=report(60),report(55)
        result=historical_precision(a,b)
        self.assertEqual((result["rows"],result["netHits"],result["atTarget"]),(2200,110,1))
        self.assertEqual(result["pairedDeltaInterval"],[.05,.05])
        a["holdouts"][0]["days"][1]["origin"]="wrong"
        with self.assertRaises(ValueError):
            historical_precision(a,b)

    def test_transition_ignores_unmatured_outcomes(self):
        rng=np.random.default_rng(41)
        days=[SimpleNamespace(origin=f"{i:04}",due=f"{i+5:04}",indices=np.arange(45),market=rng.normal(size=10),
                              equity=rng.normal(size=(45,18)),outcome=rng.normal(size=45)) for i in range(390)]
        def predict():
            study=TransitionStudy(days)
            fit,weights,_,last,_=study.fit_outer(days,"0382",None)
            self.assertEqual(last,"0381")
            return study.components(fit,days[382])@weights
        original=predict()
        for d in days:
            if d.due>="0382":
                d.outcome=np.full(45,np.nan)
        self.assertTrue(np.isfinite(original).all())
        np.testing.assert_array_equal(original,predict())
