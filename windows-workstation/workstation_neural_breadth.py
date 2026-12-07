"""Fit a shrinkage ensemble for market breadth and within-date stock direction."""
import os
os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from workstation_calendar_breadth import market_design
from workstation_direction_study import nonflat
from workstation_relative_rank import RelativeRankStudy


VERSION = "neural-breadth-shrink-v1"
PROTOCOL = dict(lookback=1250, minimumDates=370, refit=35, horizon=5, threshold=.5,
                seeds=[413, 827, 1553, 2377], datesPerStep=16, stocksPerDate=64, trainingSteps=1200,
                halfLife=504, hidden=48, lr=.0007, weightDecay=.03, dropout=.12,
                marketBlend=.32, relativeBlend=.32, maxMarketChange=.10, maxRelativeChange=.10,
                primary="ensemble", control="rank_control", marketLoss="soft-label cross entropy",
                stockLoss="binary cross entropy with within-origin centered logits",
                selection="fixed arithmetic average of all four seeds; no test-driven weights")


class Network(nn.Module):
    def __init__(self, n_market, n_stock):
        super().__init__()
        h = PROTOCOL["hidden"]
        self.market = nn.Sequential(nn.Linear(n_market,h),nn.LayerNorm(h),nn.SiLU(),
                                    nn.Dropout(PROTOCOL["dropout"]),nn.Linear(h,h),nn.SiLU())
        self.breadth = nn.Linear(h,1)
        self.stock = nn.Sequential(nn.Linear(n_stock,h),nn.LayerNorm(h),nn.SiLU())
        self.gate = nn.Linear(h,h)
        self.relative = nn.Sequential(nn.Dropout(PROTOCOL["dropout"]),nn.Linear(h,24),nn.SiLU(),nn.Linear(24,1))

    def forward(self, m, x):
        state = self.market(m)
        broad = self.breadth(state).squeeze(-1)
        stock = self.stock(x) * (1 + .5*self.gate(state).tanh().unsqueeze(1))
        residual = self.relative(stock).squeeze(-1)
        return broad, residual-residual.mean(dim=1,keepdim=True)


class NeuralBreadthStudy(RelativeRankStudy):
    def __init__(self,days,sessions,size):
        super().__init__(days,sessions,size)
        self.market_features = market_design(days,sessions)
        self.device = torch.device("cuda")
        if not torch.cuda.is_available():
            raise RuntimeError("The registered neural study requires the local CUDA runtime")
        torch.use_deterministic_algorithms(True)
        torch.backends.cuda.matmul.allow_tf32=False
        torch.set_num_threads(2)
        self.samples = {}

    def sample(self,d):
        if d.origin not in self.samples:
            ok = nonflat(d)
            y = (d.outcome[ok]>0).astype(np.float32)
            self.samples[d.origin] = (self.features[d.origin][ok],y,float(y.mean()))
        return self.samples[d.origin]

    def tensor(self,array):
        return torch.as_tensor(array,device=self.device)

    def fit_outer(self,days,cutoff,unused=None):
        parent,_,_,through,majority = super().fit_outer(days,cutoff,unused)
        history = [d for d in days if d.due and d.due<cutoff and nonflat(d).sum()>=20][-PROTOCOL["lookback"]:]
        if len(history)<PROTOCOL["minimumDates"] or through!=history[-1].due or through>=cutoff:
            raise ValueError("Invalid neural training dates")
        raw = np.stack([self.market_features[d.origin] for d in history])
        center = np.nan_to_num(np.nanmedian(raw,axis=0))
        scale = np.diff(np.nanquantile(raw,[.25,.75],axis=0),axis=0)[0].astype(np.float32)
        scale = np.where(np.isfinite(scale)&(scale>1e-5),scale,1.)
        m = self.tensor(np.clip(np.nan_to_num((raw-center)/scale),-5,5))
        rows = [self.sample(d) for d in history]
        count = np.array([len(r[1]) for r in rows],dtype=np.int64)
        starts = self.tensor(np.cumsum(count)-count)
        sizes = self.tensor(count)
        x = self.tensor(np.concatenate([r[0] for r in rows]))
        y = self.tensor(np.concatenate([r[1] for r in rows]))
        b = self.tensor(np.array([r[2] for r in rows],dtype=np.float32))
        time = np.exp2((np.arange(len(rows))+1-len(rows))/PROTOCOL["halfLife"])
        width = PROTOCOL["datesPerStep"]
        models = []
        for seed in PROTOCOL["seeds"]:
            torch.manual_seed(seed)
            rng = np.random.default_rng(seed)
            model = Network(m.shape[1],x.shape[1]).to(self.device)
            optimizer = torch.optim.AdamW(model.parameters(),lr=PROTOCOL["lr"],weight_decay=PROTOCOL["weightDecay"])
            choices = self.tensor(rng.choice(len(rows),size=(PROTOCOL["trainingSteps"],width),p=time/time.sum()))
            for idx in choices:
                draws = torch.rand((width,PROTOCOL["stocksPerDate"]),device=self.device)
                ids = starts[idx,None]+(draws*sizes[idx,None]).long()
                broad, relative = model(m[idx],x[ids])
                # Each day carries equal loss per draw, independent of exchange listing count.
                loss = F.binary_cross_entropy_with_logits(broad,b[idx])
                loss += F.binary_cross_entropy_with_logits(broad.detach()[:,None]+relative,y[ids])
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(),2.)
                optimizer.step()
            models.append(model.eval())
        return (parent,models,center,scale),through,majority

    @torch.inference_mode()
    def components(self,fit,day):
        parent,models,center,scale = fit
        control = super().components(parent,day)[:,-1]
        raw = self.market_features[day.origin][None,:]
        m = self.tensor(np.clip(np.nan_to_num((raw-center)/scale),-5,5))
        x = self.tensor(self.features[day.origin][None,:,:])
        market = []
        direct = []
        for model in models:
            broad,relative = model(m,x)
            market.append(broad.sigmoid())
            direct.append((broad[:,None]+relative).sigmoid())
        predicted = float(torch.stack(market).mean().item())
        stock = torch.stack(direct).mean(dim=0).flatten().cpu().numpy()
        shift = np.clip(PROTOCOL["marketBlend"]*(predicted-control.mean()),
                        -PROTOCOL["maxMarketChange"],PROTOCOL["maxMarketChange"])
        adjustment = PROTOCOL["relativeBlend"]*(stock-stock.mean()-control+control.mean())
        result = control+shift+np.clip(adjustment,-PROTOCOL["maxRelativeChange"],PROTOCOL["maxRelativeChange"])
        return np.column_stack((control,np.clip(result,.01,.99)))
