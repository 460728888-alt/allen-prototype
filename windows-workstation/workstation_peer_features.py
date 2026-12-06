"""Price-only peer groups and strictly matured stock/market direction histories."""
from collections import deque
import warnings

import numpy as np
from scipy.cluster.vq import kmeans2


def peer_groups(returns, size):
    groups = np.full(size, -1, dtype=int)
    if len(returns) < 60:
        return groups
    r = np.asarray(returns).T
    good = np.isfinite(r).sum(axis=1) >= 50
    if good.sum() < 40:
        return groups
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        r = r[good] - np.nanmedian(r[good], axis=0)
        r -= np.nanmean(r, axis=1, keepdims=True)
        r = np.nan_to_num(r / np.maximum(np.nanstd(r, axis=1, keepdims=True), .003))
    r = np.clip(r, -4, 4)
    centers = r[np.random.default_rng(194).choice(len(r), 14, replace=False)]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        _, groups[good] = kmeans2(r, centers, iter=10, minit="matrix")
    return groups


def prepare_peers(days, context, n_local, sessions, size):
    dates = {d:i for i,d in enumerate(sessions)}
    tape, pending = deque(maxlen=60), deque()
    last = None
    for d in days:
        i = dates[d.origin]
        if last is None or i != last+1:
            tape.clear()
            pending.clear()
            groups = np.full(size, -1, dtype=int)
            mass, positives = np.zeros(size), np.zeros(size)
            market_mass = market_sum = 0.
            group_month = None
        last = i
        # A prediction made after close still excludes all outcomes due on the origin.
        mass *= 2**(-1/40)
        positives *= 2**(-1/40)
        market_sum *= 2**(-1/40)
        market_mass *= 2**(-1/40)
        while pending and pending[0].due < d.origin:
            matured = pending.popleft()
            valid = np.isfinite(matured.outcome) & (matured.outcome != 0)
            ix = matured.indices[valid]
            if len(ix):
                ups = matured.outcome[valid] > 0
                positives[ix] += ups
                mass[ix] += 1
                market_sum += ups.mean()
                market_mass += 1
        if d.due:
            pending.append(d)
        if group_month != d.origin[:7] and len(tape) == 60:
            groups = peer_groups(tape, size)
            group_month = d.origin[:7]
        x = d.equity
        ids = groups[d.indices]
        sector = np.full((len(x), 5), np.nan)
        for group in np.unique(ids[ids >= 0]):
            members = ids == group
            if members.sum() < 5:
                continue
            moves = x[members, :3]
            sector[members, :3] = np.median(moves, axis=0)
            sector[members, 3:] = np.mean(moves[:, :2] > 0, axis=0)
        market_prior = (market_sum + 5) / (market_mass + 10)
        stock_prior = (positives[d.indices] + 20 * market_prior) / (mass[d.indices] + 20)
        if len(tape) == 60:
            h = np.array(tape)[:, d.indices]
            compound = np.expm1(np.nansum(np.log1p(np.clip(h,-.999,None)),axis=0))
            compound[~np.isfinite(h).all(axis=0)] = np.nan
        else:
            compound = np.full(len(x), np.nan)
        d.equity = np.column_stack((x,sector,x[:,:3]-sector[:,:3],compound,
                                    stock_prior,np.full(len(x),market_prior))).astype("float32")
        up = x[:,0]
        ctx = context[d.origin]
        extras = [market_prior,np.mean(up > .045),np.mean(up < -.045),np.mean(up > .095),
                  np.mean(up < -.095),np.mean(x[:,4] > .85),np.mean(x[:,4] < .15),
                  np.std(x[:,1]),np.quantile(x[:,1],.9)-np.quantile(x[:,1],.1)]
        context[d.origin] = np.r_[ctx[:n_local],extras,ctx[n_local:]]
        returns = np.full(size,np.nan)
        returns[d.indices] = up
        tape.append(returns)
    return n_local + len(extras)
