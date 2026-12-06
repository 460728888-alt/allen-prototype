import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from datetime import datetime,date,timedelta

import numpy as np
from workstation_forecasts import price_features, chronos_five
from workstation_forward import create_once, read, settle
from workstation_forecasts import DIRECTION_VERSION, breadth_direction
from workstation_direction_study import one_day, recent_bias
from workstation_forward import freeze_direction, paired_counts
from workstation_market_factors import known_moves, observed_sessions
from workstation_margin_factors import known_margin
from workstation_stock_margin import stock_features
from workstation_crossmarket_study import block_interval, calibrated, calibration_day, fit_outer
from workstation_peer_features import prepare_peers
from workstation_online_direction import predict_all
from workstation_session_factors import asof


class FiveDayResearch(unittest.TestCase):
    def test_macro_features_exclude_the_same_us_close(self):
        from types import SimpleNamespace
        from workstation_forecasts import REGIME_VERSION
        from workstation_macro_direction import MacroStudy
        dates=[(date(2024,1,1)+timedelta(days=i)).isoformat() for i in range(80)]
        values=np.linspace(90,110,len(dates)); future=values.copy()
        future[-2:]=[750,1]
        d=SimpleNamespace(origin=dates[-2]); ctx={d.origin:np.array([.1,.3])}
        def features(v):
            return MacroStudy([d],ctx,1,{"asset":(dates,v)},1,REGIME_VERSION).features[d.origin]
        np.testing.assert_equal(features(values),features(future))
        future[-3]=120
        self.assertFalse(np.array_equal(features(values),features(future)))

    def test_macro_quantiles_integrate_unseen_stock_and_missing_volatility(self):
        from types import SimpleNamespace
        from workstation_macro_direction import fit_residual_distribution,integrate,quantile_trees,quantile_curve
        rng=np.random.default_rng(241)
        days=[SimpleNamespace(indices=np.arange(12),outcome=rng.normal(0,.02,12),
              equity=rng.uniform(.005,.04,(12,18))) for _ in range(150)]
        med=[np.median(np.log1p(d.outcome)) for d in days]
        residuals=fit_residual_distribution(days,med,13)
        d=SimpleNamespace(indices=np.arange(13),equity=np.full((13,18),np.nan))
        low=integrate(np.full(5,-.03),residuals,d); high=integrate(np.full(5,.03),residuals,d)
        self.assertTrue(np.isfinite(low).all() and np.all(high>=low))
        self.assertGreater(high[-1],low[-1])
        x=rng.normal(size=(150,3))
        trees=quantile_trees(x,tuple(med),np.ones(150))
        self.assertTrue(np.all(np.diff(quantile_curve(trees,x[0]))>=0))

    def test_fixed_candidate_replay_rejects_a_changed_stock_call(self):
        from workstation_crossmarket_study import verify_exposure_replay
        from workstation_forecasts import DISTRIBUTION_VERSION,EXPOSURE_VERSION
        day=dict(origin="2025-01-02",due="2025-01-09",eligible="Aw==",actualUp="AQ==")
        a=dict(symbols=["A","B"],reference="gold",days=[dict(day,upCalls={"dist_market":"AQ=="})])
        b=dict(symbols=["A","B"],reference="gold",days=[dict(day,upCalls={"ensemble":"Ag=="})])
        parent=dict(batch="release",version=DISTRIBUTION_VERSION,folds=[],holdouts=[])
        fixed=dict(parent,version=EXPOSURE_VERSION)
        with patch("workstation_crossmarket_study.read",side_effect=[parent,a,b]),self.assertRaises(ValueError):
            verify_exposure_replay(fixed)

    def test_direction_weights_prefer_both_blocks_and_exclude_unmatured_targets(self):
        from types import SimpleNamespace
        from workstation_forecasts import HIT_VERSION
        from workstation_macro_direction import MacroStudy,choose_direction_weights
        w=choose_direction_weights(np.eye(2),np.array([[95,70],[49,68]]),np.array([100,100]),np.zeros(2))
        np.testing.assert_equal(w,[0.,1.])
        days=[SimpleNamespace(origin=f"{i:04d}",due=f"{i+5:04d}",outcome=np.full(24,.01)) for i in range(440)]
        study=MacroStudy([],{},1,{},24,HIT_VERSION)
        def infer(last,day):
            self.assertLess(last,day.origin)
            return np.tile([.45,.48,.5,.6,.55,.45],(24,1))
        with patch.object(study,"fit",side_effect=lambda past:past[-1].due),patch.object(study,"components",side_effect=infer):
            _,w,blocks,trained,_=study.fit_outer(days,"0430",None)
        self.assertLess(trained,"0430")
        self.assertEqual(w.sum(),1.)
        self.assertTrue(all(b["trainThrough"]<b["start"] and b["lastOutcome"]<"0430" for b in blocks))

    def test_new_models_ignore_labels_due_on_or_after_the_prediction_origin(self):
        from types import SimpleNamespace
        from copy import deepcopy
        rng=np.random.default_rng(45)
        sessions=[(date(2020,1,1)+timedelta(days=i)).isoformat() for i in range(90)]
        days=[SimpleNamespace(origin=s,due=sessions[i+5] if i+5<len(sessions) else None,indices=np.arange(50),
               equity=rng.normal(0,.02,(50,18)),outcome=rng.normal(0,.02,50)) for i,s in enumerate(sessions)]
        features={d.origin:rng.normal(size=5) for d in days}
        alt=deepcopy(days)
        target=sessions[68]
        for d in alt:
            if d.due is None or d.due>=target:
                d.outcome[:]=1
        orig_preds=predict_all(days,features,sessions)
        alt_preds=predict_all(alt,features,sessions)
        np.testing.assert_array_equal(orig_preds[target],alt_preds[target])
        self.assertFalse(np.array_equal(orig_preds[sessions[-1]],alt_preds[sessions[-1]]))
        prepare_peers(days,deepcopy(features),3,sessions,50)
        prepare_peers(alt,deepcopy(features),3,sessions,50)
        np.testing.assert_array_equal(days[68].equity,alt[68].equity)
        self.assertFalse(np.array_equal(days[-1].equity[:,-1],alt[-1].equity[:,-1]))

    def test_index_session_factors_use_the_last_known_local_session(self):
        dates=["2020-01-02","2020-01-03"]
        tape=(dates,np.array([[1.,2.],[3.,4.]]))
        np.testing.assert_equal(asof(tape,dates[1],False),[1.,2.])
        np.testing.assert_equal(asof(tape,dates[1],True),[3.,4.])
        self.assertTrue(np.isnan(asof(tape,"2020-02-03",True)).all())

    def test_temporal_inputs_exclude_future_sessions_and_sequence_weights_use_purged_folds(self):
        from types import SimpleNamespace
        from workstation_temporal_direction import SequenceStudy
        dates=[(date(2019,1,1)+timedelta(days=i)).isoformat() for i in range(450)]
        rng=np.random.default_rng(66)
        days=[SimpleNamespace(origin=d,due=dates[i+5] if i+5<len(dates) else None,
              indices=np.arange(22),equity=rng.uniform(.01,.2,(22,18)),outcome=np.full(22,.01))
              for i,d in enumerate(dates)]
        ctx={d.origin:np.array([i*.002,i%7]) for i,d in enumerate(days)}
        study=SequenceStudy(days,ctx,dates,22)
        import torch
        t=study.tensor([study.position[40]],torch.long)
        s=study.tensor([1],torch.long)
        a,b=study.inputs(t,s)
        self.assertEqual(a.shape[1],16)
        self.assertTrue(torch.equal(a[0,-1],study.stock[t[0],1]))
        study.stock[study.position[41]:]=4
        study.market[study.position[41]:]=4
        self.assertTrue(torch.equal(study.inputs(t,s)[0],a))
        self.assertTrue(torch.equal(study.inputs(t,s)[1],b))
        def infer(model,day):
            self.assertLess(model,day.origin)
            return np.tile([.4,.5,.6],(len(day.indices),1))
        with patch.object(study,"fit",side_effect=lambda history:history[-1].due),patch.object(study,"components",side_effect=infer):
            _,_,blocks,through,_=study.fit_outer(days,dates[440],lambda g,c:np.full(3,1/3))
        self.assertLess(through,dates[440])
        self.assertTrue(all(block["trainThrough"]<block["start"] and block["lastOutcome"]<dates[440] for block in blocks))

    def test_paired_future_counts_keep_identical_trades_and_exclude_different_prices(self):
        d=dict(origin="2026-12-04",due="2026-12-11",modelVersion="a")
        a=[dict(symbol=s,actual=p,close=10.,direction=1) for s,p in (("A",.2),("B",0.),("C",-.1),("D",.1))]
        b=[{**r,"direction":-1} for r in a[:3]]
        b[-1]["close"]=9.
        out=paired_counts([dict(d,rows=a),dict(d,modelVersion="b",rows=b)])
        self.assertEqual((out["rows"],out["up"],out["flat"],out["priceMismatches"]),(1,1,1,1))
        self.assertEqual([out["methods"][k]["hits"] for k in ("a","b")],[1,0])

    def test_calibration_excludes_same_day_and_future_outcomes(self):
        p=np.linspace(.2,.8,30)
        seed=[calibration_day(f"{i:03d}",p,np.arange(30)<10) for i in range(30)]
        earlier=calibrated(p,seed,"030")
        seed.append(calibration_day("030",p,np.ones(30,dtype=bool)))
        seed.append(calibration_day("031",p,np.ones(30,dtype=bool)))
        np.testing.assert_allclose(earlier,calibrated(p,seed,"030"))
        self.assertTrue(np.all(np.diff(earlier)>=0))

    def test_foreign_markets_use_only_prior_sessions_and_margin_uses_two_session_lag(self):
        days=[(date(2026,1,1)+timedelta(days=i)).isoformat() for i in range(92)]
        close=np.arange(100.,192.)
        before=known_moves((days,close),days[85],False)
        close[85:]*=2
        np.testing.assert_allclose(before,known_moves((days,close),days[85],False))
        self.assertNotEqual(before[0],known_moves((days,close),days[85],True)[0])
        tape=np.tile((np.arange(92.)+1)[:,None],(1,5))+np.arange(1.,6.)
        flow=known_margin((days,tape),days,days[85])
        stock=stock_features(tape[:,None,:],85)
        tape[84:]*=3
        np.testing.assert_allclose(flow,known_margin((days,tape),days,days[85]))
        np.testing.assert_allclose(stock,stock_features(tape[:,None,:],85))
        tape[83,0]*=4
        self.assertNotEqual(flow[0],known_margin((days,tape),days,days[85])[0])
        self.assertNotEqual(stock[0,0],stock_features(tape[:,None,:],85)[0,0])
        tape[83]=np.nan
        self.assertTrue(np.isnan(stock_features(tape[:,None,:],85)).all())

    def test_exchange_date_mismatch_stops_comparison_and_nested_fits_purge_unmatured_labels(self):
        with self.assertRaises(ValueError):
            observed_sessions({"shanghai":(["2024-01-02"],[]),"shenzhen":([],[])},["2024-01-02"],"2024-01-02")
        from types import SimpleNamespace
        days=[SimpleNamespace(origin=f"{i:04d}",due=f"{i+5:04d}",outcome=np.full(24,.01)) for i in range(450)]
        def mock_fit(train,x,n,peer=False):
            return SimpleNamespace(latest=train[-1].due)
        def mock_predict(model,day,peer=False):
            self.assertLess(model.latest,day.origin)
            return np.tile([.45,.49,.5,.55,.6],(24,1))
        with patch("workstation_crossmarket_study.train",side_effect=mock_fit),patch("workstation_crossmarket_study.components",side_effect=mock_predict):
            model,w,inner=fit_outer(days,{},0,"0430")
        self.assertLess(model.latest,"0430")
        self.assertAlmostEqual(w.sum(),1)
        self.assertTrue((w>=0).all())
        self.assertTrue(all(r["trainThrough"]<r["start"] and r["lastOutcome"]<"0430" for r in inner))
        self.assertEqual(block_interval([{"rows":4,"hits":2}]*20),[.5,.5])

    def test_unavailable_optional_research_does_not_break_the_model_page(self):
        with TemporaryDirectory() as folder:
            file=Path(folder)/"report.json"
            file.write_text("{",encoding="utf8")
            with patch("workstation_forecasts.direction_path",return_value=file):
                self.assertIsNone(breadth_direction("000001.SZ",{"generatedAt":"batch","dataThrough":"2026-12-04"}))

    def test_same_day_features_ignore_future_prices_and_future_availability(self):
        cube=np.ones((21,3,5))*20
        cube[-1,:,0]=[21,19,20]
        future=np.full((5,3),21.)
        a=one_day(cube,future,np.arange(3),"a","b")
        future[:,0]=np.nan
        b=one_day(cube,future,np.arange(3),"a","b")
        np.testing.assert_equal(a.equity,b.equity)
        np.testing.assert_equal(a.market,b.market)
        np.testing.assert_equal(a.indices,b.indices)
        self.assertTrue(np.isnan(b.outcome[0]))
        observed=[(f"{i:03d}",float(i)/100) for i in range(40)]
        self.assertEqual(recent_bias(observed,"035"),recent_bias(observed[:35],"035"))

    def test_new_study_freezes_before_next_open_and_settles_direction_only(self):
        sessions=["2026-12-04","2026-12-07","2026-12-08","2026-12-09","2026-12-10","2026-12-11"]
        status={"generatedAt":"batch","dataThrough":sessions[0],"closingCheck":{"date":sessions[0]}}
        stamp="2026-12-06T18:00:00+08:00"
        report={"batch":"batch","origin":sessions[0],"version":DIRECTION_VERSION,"benchmark":-1,"created":stamp,
                "predictions":[{"symbol":"A","close":10,"direction":1,"fixedDirection":-1}]}
        with TemporaryDirectory() as folder, patch("workstation_forward.FOLDER",Path(folder)):
            freeze_direction(report,status,sessions,datetime.fromisoformat("2026-12-07T09:15:00+08:00"))
            self.assertEqual(list(Path(folder).iterdir()),[])
            freeze_direction(report,status,sessions,datetime.fromisoformat(stamp))
            file=next(Path(folder).iterdir())
            before=file.read_bytes()
            freeze_direction({**report,"predictions":[]},status,sessions,datetime.fromisoformat(stamp))
            self.assertEqual(file.read_bytes(),before)
            market={"generatedAt":"next","dataThrough":sessions[-1],"stocks":[{"symbol":"A","price":11,
                "generatedAt":"next","dataThrough":sessions[-1],"source":{"closingCheck":{"date":sessions[-1],"state":"match"}},
                "data":{"state":"ok","priceBasis":"judgment_day_raw","dataThrough":sessions[-1],"historyStart":sessions[0],"corporateActions":[]}}]}
            score=settle(read(file),market,{"A":10.})
            self.assertEqual((score["hits"],score["fixedHits"],score["benchmarkHits"],score["maePp"]),(1,0,0,None))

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
        checked={r["symbol"]:10. for r in market["stocks"]}
        result=settle(frozen,market,checked)
        self.assertEqual((result["hits"],result["nonflat"],result["unscored"]),(1,1,5))
        with self.assertRaises(ValueError):
            settle(frozen,{**market,"dataThrough":"2026-12-10"},checked)
