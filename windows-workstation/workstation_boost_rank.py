"""Grouped five-session LambdaRank with a purged, out-of-fit probability calibration."""
from dataclasses import dataclass

import lightgbm as lgb
import numpy as np
from scipy.stats import rankdata

from workstation_direction_study import nonflat
from workstation_forecasts import BOOST_METHODS
from workstation_relative_rank import RelativeRankStudy
from workstation_transition_study import TransitionStudy


PROTOCOL = dict(primary="calibrated_rank", control="rank_control",
                trainingDays=450, calibrationDays=90, trainingStocksPerDay=64,
                relevanceLevels=5, rankBlend=.5, slopePrior=.08,
                marketPriorDays=120, maxShift=.08, refitOrigins=35, threshold=.5,
                seed=8127, rounds=32, freshOrigins=["2002-01-15","2003-12-31"])
TREE = dict(objective="lambdarank", metric="None", label_gain=[0,1,2,3,4],
            lambdarank_truncation_level=20, learning_rate=.055, num_leaves=9,
            min_data_in_leaf=100, max_bin=31, lambda_l2=4., verbosity=-1,
            deterministic=True, force_col_wise=True, num_threads=2, seed=PROTOCOL["seed"])


def training_split(days, cutoff):
    mature = [d for d in days if d.due and d.due < cutoff and nonflat(d).sum() >= 20]
    calibration = mature[-PROTOCOL["calibrationDays"]:]
    start = calibration[0].origin
    training = [d for d in mature if d.due < start][-PROTOCOL["trainingDays"]:]
    if len(training) < 200:
        raise ValueError("Insufficient purged dates for grouped rank training")
    return training, calibration


def training_group(d, features):
    ids = np.flatnonzero(nonflat(d))
    seed = int(d.origin.replace("-","")) + PROTOCOL["seed"]
    rng = np.random.default_rng(seed)
    chosen = np.sort(rng.choice(ids, min(len(ids),PROTOCOL["trainingStocksPerDay"]), replace=False))
    ranks = rankdata(d.outcome[chosen], method="average")
    relevance = np.floor((ranks-.5)*PROTOCOL["relevanceLevels"]/len(chosen)).astype("int32")
    return features[chosen], relevance


def centered_order(raw):
    return (rankdata(raw)-.5)*2/len(raw)-1


@dataclass
class Fit:
    parent: object
    booster: object
    slope: float
    market_shift: float


class BoostRankStudy(RelativeRankStudy):
    names = BOOST_METHODS

    def fit_outer(self, days, cutoff, combine):
        parent, _, _, boundary, majority = super().fit_outer(days, cutoff, combine)
        training, calibration = training_split(days, cutoff)
        groups = [training_group(d,self.features[d.origin]) for d in training]
        dataset = lgb.Dataset(np.concatenate([x for x,_ in groups]),
                              label=np.concatenate([y for _,y in groups]), group=[len(y) for _,y in groups])
        booster = lgb.train(TREE, dataset, num_boost_round=PROTOCOL["rounds"])
        sizes = [len(d.indices) for d in calibration]
        raw = booster.predict(np.concatenate([self.features[d.origin] for d in calibration]), num_threads=2)
        raw_days = np.split(raw, np.cumsum(sizes)[:-1])
        # Calibrate against scores ranked over every forecastable stock, before settlement filters.
        xy, xx = [], []
        for d, scores in zip(calibration,raw_days,strict=True):
            valid = nonflat(d)
            x = centered_order(scores)[valid]
            x = x-x.mean()
            xy.append(np.mean(x*(d.outcome[valid]>0)))
            xx.append(np.mean(x*x))
        slope = float(np.clip(np.mean(xy)/(np.mean(xx)+PROTOCOL["slopePrior"]),0,.25))
        shift = 0.
        cal_start = calibration[0].origin
        if len(training)>=370:
            # A separate market forecast, trained before the calibration block began.
            pilot, *_ = TransitionStudy.fit_outer(self,days,cal_start,combine)
            residual = [self.outcome(d)[0]-TransitionStudy.components(self,pilot,d)[0,0] for d in calibration]
            shift = float(np.clip(sum(residual)/(len(residual)+PROTOCOL["marketPriorDays"]),
                                  -PROTOCOL["maxShift"],PROTOCOL["maxShift"]))
        audit = dict(rankFitThrough=training[-1].due, calibrationStart=cal_start,
                     calibrationThrough=calibration[-1].due, dates=len(training),
                     calibrationDates=len(calibration), slope=slope, marketShift=shift)
        return Fit(parent,booster,slope,shift), np.array([0.,0.,1.]), [audit], boundary, majority

    def components(self, fit, d):
        control = super().components(fit.parent,d)[:,-1]
        scores = fit.booster.predict(self.features[d.origin], num_threads=2)
        new = control.mean()+fit.slope*centered_order(scores)
        blend = PROTOCOL["rankBlend"]
        mixed = (1-blend)*control+blend*new
        return np.column_stack((control,np.clip(mixed,.01,.99),np.clip(mixed+fit.market_shift,.01,.99)))
