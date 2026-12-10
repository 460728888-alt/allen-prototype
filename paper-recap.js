const yuan=cents=>(cents/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const short=day=>day.slice(5).replace('-',' 月 ')+' 日';
export const beijingDay=now=>new Date(now+8*3600000).toISOString().slice(0,10);

export function settledRecap(s){
  if(s?.state!=='closed'||!Number.isSafeInteger(s.pnlCents)||!Number.isSafeInteger(s.feesCents)||!Array.isArray(s.positions))return null;
  if(s.positions.some(p=>![p.shares,p.priceCents,p.grossCents,p.feeCents].every(Number.isSafeInteger)))return null;
  const parts=s.positions.map(p=>({name:p.name,net:p.shares*p.priceCents-p.grossCents-p.feeCents})).sort((a,b)=>b.net-a.net);
  if(parts.reduce((n,p)=>n+p.net,0)!==s.pnlCents||s.cashCents+s.marketValueCents!==s.equityCents||s.equityCents-s.initialCents!==s.pnlCents)return null;
  const n=parts.length,f=s.reviewFacts??{},gain=s.pnlCents;
  const line=n?'我模拟买入 '+n+' 只，计入 '+yuan(s.feesCents)+' 元买入费用后，收盘账面'+(gain>0?'盈利 '+yuan(gain):gain<0?'亏损 '+yuan(-gain):'持平，盈亏 0.00')+' 元。':
    '这次模拟账户保持空仓，收盘盈亏 0.00 元。';
  const top=parts[0],worst=parts.at(-1);
  const source=n===0?(f.observedMinutes===0?'没有盘中检查记录，无法判断当时有没有合格机会。':
    (Number.isInteger(f.verifiedMinutes)?'有 '+f.verifiedMinutes+' 分钟核到尚未持有候选的有效报价。':'账本没有记录成交。')):
    (top.net>0?top.name+'贡献最多，扣买入费用后增加 '+yuan(top.net)+' 元。':'')+
    (worst.net<0?worst.name+'拖累最大，减少 '+yuan(-worst.net)+' 元。':'')||
    '已核对每笔买入费用与收盘估值。';
  let lesson=f.targetCents!=null?'这次以 '+yuan(f.targetCents)+' 元为收盘账面目标，'+(gain>=f.targetCents?'达到目标。':'还差 '+yuan(f.targetCents-gain)+' 元。'):'';
  if(n)lesson+='仓位仍持有，卖出已实现利润为 0 元。';
  return {line,source,lesson,candidates:f.candidates??null,n};
}

export function describeRecap(s,now=Date.now()){
  if(!s)return null;
  const today=beijingDay(now),m=s.marketDay,closed=settledRecap(s);
  const next=s.nextPlan,hasMarket=m&&m.date<=today&&Number.isInteger(m.total)&&Number.isInteger(m.ranked);
  const date=[hasMarket?m.date:'',closed?s.session:'',s.state==='pending_close'?s.session:''].filter(d=>d&&d<=today).sort().at(-1);
  if(!date)return null;
  const items=[];
  if(s.state==='pending_close'&&s.session===date){
    items.push(['成交与估值','我已记录 '+s.positions.length+' 只模拟买入，收盘价仍在核验，账面盈亏待确认。']);
  }else if(closed&&s.session===date){
    items.push(['我的执行',closed.line+(closed.candidates!=null?'盘前共列入 '+closed.candidates+' 只候选。':'')]);
    items.push(['结果怎么来的',closed.source+closed.lesson]);
  }else{
    items.push(['我的筛选','我核对了沪深京 '+m.total.toLocaleString('zh-CN')+' 只 A 股，其中 '+m.ranked.toLocaleString('zh-CN')+' 只有足够行情参与排名。'+
      (next?.origin===date?'我从中选出 '+next.count+' 只，留到 '+short(next.session)+' 盘中核验价格和量能。':'')]);
    items.push(['当天的结果','这一天还没有可核验的模拟结算。'+(closed?'最近一笔结算在 '+short(s.session)+'。'+closed.line:'')]);
  }
  const dayTarget=s.reviewFacts?.strategy==='wide-rank8'&&date===s.session||next?.origin===date;
  items.push(['我接下来要验证',dayTarget?'五日内盘中触及 +8% 的排名，能否筛出更强的股票？我会用同一段行情，对照入选股和同日满足资金条件的其余股票，也把未成交的候选纳入统计。':
    '这一天的账面结果还不足以判断选股能力。下一轮要同时核对入选但未成交的股票，区分选股带来的差异与买入时点的影响。']);
  const f=s.followup;
  if(f?.selected&&f?.other&&f.due<=today){
    items.push(['五日验证结果',short(f.session)+' 的候选中，'+f.selected.scored+' 只有完整行情，其中 '+f.selected.peakHits+
      ' 只盘中触及 +8%；同日其余可比股票为 '+f.other.peakHits+'/'+f.other.scored+'。这项对照按次日开盘起算，仍需跨日期验证。']);
  }else if(dayTarget&&f?.due){items.at(-1)[1]+='这批候选在 '+short(f.due)+' 收盘后到期。'}
  return {date,title:date===today?'我的收盘复盘':short(date)+'的收盘复盘',items};
}
