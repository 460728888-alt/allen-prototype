"""A five-day controlled comparison of exposure, calibration and published filings."""
from collections import OrderedDict
from dataclasses import dataclass

import numpy as np
from scipy.optimize import brentq
from scipy.special import expit, logit

from workstation_direction_study import nonflat
from workstation_filing_history import filing_features
from workstation_macro_direction import (MacroStudy,GRID,fit_residual_distribution,integrate,normalize_train,
                                          quantile_curve,quantile_trees,standard,volatility)
from workstation_forecasts import EXPOSURE_VERSION, FILING_METHODS

NAMES=FILING_METHODS
REFIT=35


def aligned_distribution(days,medians,size):
    groups=[]; residuals=[]
    for d,m in zip(days,medians,strict=True):
        ok=nonflat(d)
        scale,bucket=volatility(d)
        residuals.append((np.log1p(d.outcome[ok])-m)/scale[ok])
        groups.append(bucket[ok])
    residuals=np.concatenate(residuals); groups=np.concatenate(groups)
    def counts(values):
        return np.searchsorted(np.sort(values),GRID,side="right")
    pool=counts(residuals)/len(residuals)
    cdfs=[]
    for k in range(4):
        v=residuals[groups==k]
        cdfs.append((counts(v)+200*pool)/(len(v)+200))
    return np.zeros(size),np.ones(size),np.stack(cdfs)


def probability_offset(dates,cutoff):
    if not dates or any(due>=cutoff for due,_,_ in dates):
        raise ValueError("Calibration labels must have matured before the forecast")
    time_weights=np.exp2((np.arange(len(dates))+1-len(dates))/60)
    x=np.concatenate([logit(np.clip(p,.01,.99)) for _,p,_ in dates])
    y=np.concatenate([y for _,_,y in dates])
    w=np.concatenate([np.full(len(y),weight/len(y)) for weight,(_,_,y) in zip(time_weights,dates,strict=True)])
    w/=w.sum()
    def gradient(offset):
        return w@(expit(x+offset)-y)+.06*offset
    if gradient(-1.5)>=0:
        return -1.5
    if gradient(1.5)<=0:
        return 1.5
    return float(brentq(gradient,-1.5,1.5))


@dataclass
class Fit:
    norm:tuple
    trees:list
    aligned:tuple
    previous:tuple|None
    financial:np.ndarray
    offset:float=0.


class DisclosureStudy(MacroStudy):
    def __init__(self,days,context,n_local,external,symbols,through):
        super().__init__(days,context,n_local,external,len(symbols),EXPOSURE_VERSION)
        self.names=NAMES
        self.filings,self.coverage,self.filing_rows=filing_features(days,symbols,through)
        self.medians={}; self.sufficient={}; self.fits=OrderedDict()

    def fit_before(self,history,with_control):
        days=history[-1250:]
        key=(days[0].origin,days[-1].origin,with_control)
        if key in self.fits:
            return self.fits[key]
        x=np.stack([self.features[d.origin] for d in days])
        norm=normalize_train(x)
        z=standard(x,norm)
        for d in days:
            if d.origin not in self.medians:
                mask=nonflat(d); y=(d.outcome[mask]>0).astype(float)
                self.medians[d.origin]=np.median(np.log1p(d.outcome[mask]))
                ranks=self.filings[d.origin][mask].astype(float)
                self.sufficient[d.origin]=(ranks.T@ranks/len(y),ranks.T@(y-y.mean())/len(y))
        med=[self.medians[d.origin] for d in days]
        w=np.exp2((np.arange(len(days))+1-len(days))/504)
        gram,cross=zip(*(self.sufficient[d.origin] for d in days),strict=True)
        beta=np.linalg.solve(np.average(gram,axis=0,weights=w)+.12*np.eye(5),np.average(cross,axis=0,weights=w))
        fit=Fit(norm,quantile_trees(z,med,w),aligned_distribution(days,med,self.size),
                fit_residual_distribution(days,med,self.size) if with_control else None,beta)
        self.fits[key]=fit
        if len(self.fits)>12:
            self.fits.popitem(last=False)
        return fit

    def projected(self,fit,d):
        curve=quantile_curve(fit.trees,standard(self.features[d.origin],fit.norm))
        p=np.clip(integrate(curve,fit.aligned,d,True),.01,.99)
        return curve,p

    def components(self,fit,d):
        curve,p=self.projected(fit,d)
        control=integrate(curve,fit.previous,d,True)
        calibrated=logit(p)+fit.offset
        effect=4*np.clip(self.filings[d.origin]@fit.financial,-.12,.12)
        out=np.column_stack((control,p,expit(calibrated),expit(calibrated+effect)))
        if not np.isfinite(out).all():
            raise ValueError("Unscorable filing experiment prediction")
        return np.clip(out,.01,.99)

    def fit_outer(self,days,cutoff,combine):
        history=[d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20]
        if len(history)<370:
            raise ValueError("Too few matured dates")
        validation=[]; blocks=[]
        for block in (history[-120:-60],history[-60:]):
            past=[d for d in history if d.due<block[0].origin]
            fit=self.fit_before(past,False)
            blocks.append(dict(start=block[0].origin,end=block[-1].origin,trainThrough=past[-1].due,lastOutcome=block[-1].due))
            for d in block:
                mask=nonflat(d)
                _,p=self.projected(fit,d)
                validation.append((d.due,p[mask],(d.outcome[mask]>0).astype(float)))
        fit=self.fit_before(history,True)
        fit.offset=probability_offset(validation,cutoff)
        blocks[-1]["fittedLogOddsOffset"]=fit.offset
        count=sum(nonflat(d).sum() for d in history[-1250:])
        up=sum((d.outcome[nonflat(d)]>0).sum() for d in history[-1250:])
        return fit,np.array([0.,0.,0.,1.]),blocks,history[-1].due,1 if 2*up>=count else -1
