const local=location.hostname==='127.0.0.1'||(location.protocol==='https:'&&location.hostname.endsWith('.ts.net'));
const panel=document.querySelector('#watch-five');
const text=(tag,s)=>Object.assign(document.createElement(tag),{textContent:s});
const pct=v=>Number.isFinite(v)?(100*v).toFixed(2)+'%':'—';
const number=n=>n.toLocaleString('zh-CN');
const price=n=>n.toFixed(2);
let busy=false;

async function refresh(){
  if(!local||document.hidden||busy)return;
  busy=true;
  try{
    const fetchJSON=async url=>{
      const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(!r.ok)throw Error('Unavailable');
      return r.json();
    };
    const [d,monitor]=await Promise.all([fetchJSON('/workstation/watch-plan'),fetchJSON('/workstation/entry-alerts').catch(()=>null)]);
    const plan=d.plan, rows=document.querySelector('#watch-rows');
    const eventFor=s=>monitor?.events?.find(e=>e.key==='watchlive:'+s+'@'+d.origin&&e.expires>Date.now()&&e.planSealedAt===plan?.sealedAt);
    const detail = d.state==='sealed' ? {entry:plan.entry,origin:plan.origin,count:plan.picks.length,live:plan.picks.filter(p=>eventFor(p.symbol)).length} : null;
    document.dispatchEvent(new CustomEvent('watch-plan-view',{detail}));
    if (!panel) return;
    document.querySelector('#watch-state').textContent=d.state==='ended'?plan.entry+' 的盘中观察已结束，目标收盘日 '+plan.due+'。':plan?
      (plan.picks.length?plan.entry+' 盘中观察，目标收盘日 '+plan.due+'。':plan.entry+' 已封存空名单，本批没有达到筛选条件的股票。'):
      ({window_closed:d.entry+' 的封存时间已过，本批无盘前名单。',pending:'等待收盘数据核验和名单封存。',calendar_pending:'等待交易日历更新。'}[d.state]||'等待核验。');
    rows.replaceChildren(...(d.state==='ended'?[]:plan?.picks||[]).map(p=>{
      const card=document.createElement('article'),signal=eventFor(p.symbol);
      card.className='stock-card';card.append(text('h3',p.name+' · '+p.symbol),
        text('p','观察价 '+price(p.breakout)+'–'+price(p.maxAsk)+' 元，失效价 '+price(p.invalidation)+' 元。'),
        text('p',signal?'已观察到触发。'+signal.body:'入选依据为同日个股相对评分和预计开盘后收益。待卖一价进入范围、完整分钟成交量达到前五分钟中位数的 1.3 倍，并通过公告核验。'));
      return card;
    }));
    const lines=[];
    if(d.research){
      const r=d.research.total;
      lines.push(d.research.from+' 至 '+d.research.through+'，按当前股票池回放 '+number(r.origins)+' 个预测日，其中 '+number(r.empty)+' 天为空名单。');
      lines.push('次日开盘至第五日收盘上涨 '+number(r.up)+' / '+number(r.scored)+' 次（'+pct(r.up/r.scored)+'）。同期股票池基准 '+pct(r.baselineUp)+'，缺少可比行情 '+number(r.unscored)+' 条。');
      lines.push('上涨样本平均 +'+pct(r.avgWin)+'，下跌样本平均 −'+pct(r.avgLoss)+'。每笔扣除假设的往返成本 0.20% 后，平均收益 '+pct(r.meanNet)+'。历史开盘价和盘中卖一均为报价参照。');
    }
    if(d.challenge)lines.push('另取 '+d.challenge.from+' 至 '+d.challenge.through+' 复核，'+number(d.challenge.total.scored)+' 条可计分，命中 '+pct(d.challenge.total.up/d.challenge.total.scored)+'，同期股票池 '+pct(d.challenge.total.baselineUp)+'。');
    const f=d.live;
    lines.push(f.plans?'真实封存已到期 '+f.plans+' 批。按次日开盘上涨 '+f.openingUp+' / '+f.openingScored+'，同期股票池 '+pct(f.benchmarkUp)+'。按首次触发卖一上涨 '+f.alertUp+' / '+f.alertScored+'。':'真实封存名单尚无到期结果。');
    document.querySelector('#watch-performance').replaceChildren(...lines.map(s=>text('p',s)));
    panel.hidden=false;
  }catch{
    document.dispatchEvent(new CustomEvent('watch-plan-view',{detail:null}));
    if (!panel) return;
    panel.hidden=false;document.querySelector('#watch-state').textContent='工作站观察名单暂时无法核验。';
    document.querySelector('#watch-rows').replaceChildren();document.querySelector('#watch-performance').replaceChildren();
  }finally{busy=false;}
}
if(local){
  void refresh();setInterval(refresh,15000);document.addEventListener('visibilitychange',refresh);
  document.querySelector('#refresh')?.addEventListener('click',refresh);
}
