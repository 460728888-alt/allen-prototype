import runpy
import unittest
from pathlib import Path

import pandas as pd

study = runpy.run_path(str(Path(__file__).with_name("precision-study.py")))


class PrecisionStudyTests(unittest.TestCase):
    def test_picks_are_frozen_before_outcomes_and_missing_is_explicit(self):
        day = "2024-01-02"
        rows = pd.DataFrame([
            {"date": day, "symbol": "000001.SZ", "score": .92, "outcome": "notEntered", "gross": None,
             "indexGross": None, "adverse": None, "delayed": None},
            {"date": day, "symbol": "000002.SZ", "score": .91, "outcome": "completed", "gross": .05,
             "indexGross": .01, "adverse": -.02, "delayed": 0},
        ])
        picks = study["choose_top"](rows, "score", threshold=.9)
        self.assertEqual(list(picks["symbol"]), ["000001.SZ"])
        metrics = study["summarize"](picks, [day])
        self.assertEqual(metrics["notEntered"], 1)
        self.assertEqual(metrics["completed"], 0)
        self.assertIsNone(metrics["win30"])
        self.assertIsNone(metrics["meanNet30"])

    def test_fees_measure_gross_rise_and_net_profit_separately(self):
        dates = ["2024-01-02", "2024-01-03", "2024-01-04"]
        picks = pd.DataFrame([
            {"date": day, "symbol": "000001.SZ", "outcome": "completed", "gross": gross,
             "indexGross": .01, "adverse": -.04, "delayed": 0}
            for day, gross in zip(dates, [.002, .005, .020])
        ])
        metrics = study["summarize"](picks, dates)
        self.assertEqual(metrics["grossUp"], 1)
        self.assertAlmostEqual(metrics["win30"], 2 / 3)
        self.assertAlmostEqual(metrics["win60"], 1 / 3)
        self.assertFalse(study["meets_target"](metrics))


if __name__ == "__main__":
    unittest.main()
