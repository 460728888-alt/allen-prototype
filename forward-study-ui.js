const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const windows={short:['短期',5],medium:['中期',20],long:['长期',120]};
const mean=list=>list.reduce((sum,value)=>sum+value,0)/list.length;
const pct=value=>(value*100).toFixed(2)+'%';
const idOf=(date,horizon,symbol)=>[date,horizon,symbol].join('|');

export function renderForwardScoreStudy(ledger){
 const opening='<section class="card compact" id="forwardScoreStudy"><h2>逐日登记 · 验证新信号</h2>';
 if (ledger?.schema!==1 || ledger.protocol!=='forward-score-1' || !Array.isArray(ledger.batches) || !Array.isArray(ledger.outcomes)) {
  return opening+'<p class="warning">本次未取得前瞻记录，结果待核验。</p></section>';
 }
 if (!ledger.batches.length) return opening+'<p>等下一次有效的收盘数据发布后开始登记。届时保留候选、同日对照和版本，结果按 5、20、120 个交易日结算。</p></section>';

 const outcomes = new Map(ledger.outcomes.filter(r=>r&&typeof r==='object').map(r=>[idOf(r.date,r.horizon,r.symbol),r]));
 const content = Object.entries(windows).map(([h,[label,sessions]])=>{
  let selected=0,controls=0,pending=0,missing=0;
  const comparisons=[];
  for(const batch of ledger.batches){
   const period=Array.isArray(batch?.periods)?batch.periods.find(item=>item?.horizon===h):null;
   if(!Array.isArray(period?.selected)||!Array.isArray(period?.controls))continue;
   selected+=period.selected.length;controls+=period.controls.length;
   const check=list=>list.map(member=>{
    const row=outcomes.get(idOf(batch.date,h,member?.symbol));
    if(!row){pending++;return null}
    if(row.state!=='scored'||!Number.isFinite(row.netReturn)){missing++;return null}
    return row.netReturn;
   });
   const first=check(period.selected),second=check(period.controls);
   if(first.length&&second.length===first.length&&[...first,...second].every(Number.isFinite)){
    comparisons.push([mean(first),mean(second)]);
   }
  }
  const numbers=comparisons.length
   ?'完整配对 '+comparisons.length+' 个登记日。候选平均 '+pct(mean(comparisons.map(pair=>pair[0])))+
    '，同日对照 '+pct(mean(comparisons.map(pair=>pair[1])))+'。'
   :'完整配对结果待取得。';
  return '<article class="event"><h3>'+label+' · '+sessions+' 个交易日</h3><p>已登记候选 '+selected+' · 对照 '+controls+
   ' · 等待到期 '+pending+' · 到期无法核验 '+missing+'</p><p>'+numbers+'</p></article>';
 }).join('');
 const last=ledger.batches.at(-1),date=/^\d{4}-\d{2}-\d{2}$/.test(last?.date)?last.date:'待核验';
 return opening+'<p>已登记 '+ledger.batches.length+' 个交易日，最近 '+esc(date)+'。按次日开盘入场、窗口末日收盘退出，来回成本情景 0.30%。</p>'+content+
  '<p class="muted">可成交性待核验的记录单独保留。均值只比较候选和对照结果都完整的日期。</p></section>';
}
