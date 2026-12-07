import tempfile
import unittest
from datetime import date,timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from workstation_calendar_breadth import block_sample, market_design
from workstation_calendar_challenge import checked_write, score_day
from workstation_direction_study import Day
from workstation_neural_challenge import replay_bytes
from workstation_forecasts import CALENDAR_VERSION, frozen_calendar_direction


class DirectionEvidenceTest(unittest.TestCase):
    def test_future_price_and_outcome_changes_do_not_reach_earlier_features(self):
        dates=[(date(2018,1,2)+timedelta(days=i)).isoformat() for i in range(54)]
        rng=np.random.default_rng(808)
        days=[Day(s,None,np.arange(25),rng.normal(size=(25,18)),rng.normal(size=10),
                  rng.normal(size=25),np.ones(25)) for s in dates]
        a=market_design(days,dates)
        for d in days:
            d.outcome*=-2
        for d in days[34:]:
            d.equity+=3
            d.market-=5
        b=market_design(days,dates)
        for s in dates[:34]:
            np.testing.assert_equal(a[s],b[s])
        self.assertFalse(np.allclose(a[dates[-1]],b[dates[-1]],equal_nan=True))

    def test_block_draw_is_repeatable_and_omits_dates(self):
        a=block_sample(1250,np.random.default_rng(32))
        np.testing.assert_equal(a,block_sample(1250,np.random.default_rng(32)))
        self.assertLess(len(a),1250)
        self.assertGreater(len(a),800)
        self.assertLess(np.sum(np.diff(a)>1),25)

    def test_independent_replay_excludes_flats_and_unresolved_labels(self):
        day=SimpleNamespace(origin="2025-01-02",due="2025-01-09",indices=np.array([1,2,3,4,5]),
                            outcome=np.array([.03,-.04,0,np.nan,.01]))
        study=SimpleNamespace(components=lambda fit,d:np.array([[.5,.6],[.9,.1],[.8,.8],[.9,.2],[.8,.1]]))
        call,stats=score_day(day,None,study,8,1)
        replay=replay_bytes(call,8)
        for name,counts in replay.items():
            for key,val in counts.items():
                self.assertEqual(stats[name][key],val)
        self.assertEqual(replay["ensemble"],dict(rows=3,hits=2,up=2,upCalls=1,upHits=1))
        broken=dict(call,eligible="AA==")
        with self.assertRaises(ValueError):
            replay_bytes(broken,8)

    def test_replay_never_overwrites_different_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            p=Path(directory)/"evidence.json"
            checked_write(p,{"hits":7})
            checked_write(p,{"hits":7})
            with self.assertRaises(ValueError):
                checked_write(p,{"hits":8})

    def test_daily_forecast_requires_a_timely_matching_ledger(self):
        import json
        sessions=["2025-01-02","2025-01-03","2025-01-06","2025-01-07","2025-01-08","2025-01-09"]
        status=dict(dataThrough=sessions[0],generatedAt="batch-a")
        ledger=dict(version=CALENDAR_VERSION,origin=sessions[0],due=sessions[5],stocks=1,
                    marketGeneratedAt="batch-a",asOf="2025-01-02T20:10:00+08:00",predictions=[dict(symbol="test",direction=1)])
        with tempfile.TemporaryDirectory() as directory, patch("workstation_forecasts.PRIVATE",Path(directory)):
            parent=Path(directory)/"model-audits"
            parent.mkdir()
            path=parent/f"forward-{CALENDAR_VERSION}-{sessions[0]}.json"
            def check(changes):
                path.write_text(json.dumps({**ledger,**changes}),encoding="utf8")
                return frozen_calendar_direction("test",status,sessions)
            self.assertEqual(check({}),"up")
            for bad in (dict(asOf="2025-01-03T09:15:00+08:00"),dict(due=sessions[4]),dict(marketGeneratedAt="b"),
                        dict(predictions=[dict(symbol="test",direction=True)])):
                self.assertIsNone(check(bad))
