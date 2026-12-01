import test from 'node:test';
import assert from 'node:assert/strict';
import {buildHorizonResearch,requiredFinancialPeriod} from './horizon-score.js';
const asOf='2026-12-01T00:00:00Z';
function fixture(rising=true){
 const dates=[];for(let t=Date.parse('2026-11-30T00:00:00Z');dates.length<260;t-=86400000){const d=new Date(t);if(![0,6].includes(d.getUTCDay()))dates.unshift(d.toISOString().slice(0,10))}
 const history=dates.map((date,i)=>{const c=10+i*.02;return {date,open:c,high:c+.2,low:c-.2,close:c,volume:1000,complete:true}});
 const start=history.length-61;
 for(let j=0;j<61;j++){const c=j<=40?(rising?100+j*.5:120-j*.5):j<=55?(rising?112:92):(rising?113:93);
  Object.assign(history[start+j],{open:c,close:c,high:c+(j>55?.15:.2),low:c-(j>55?.15:.5),volume:j>55?500:1000})}
 const through=dates.at(-1),c=history.at(-1).close;
 const stock={symbol:'600036.SS',price:c,dataThrough:through,data:{state:'ok',complete:true,expectedThrough:through,corporateActions:[]},levels:{state:'ok',dataThrough:through,breakout:c+1.5,invalidation:c-10},history};
 const report={reportDate:'2026-09-30',noticeDate:'2026-10-30',observedAt:'2026-11-30T12:00:00Z',periodBasis:'year_to_date',percentageUnit:'percent',metrics:{netProfit:100,revenueGrowth:5,profitGrowth:8}};
 const older={...report,reportDate:'2026-06-30',noticeDate:'2026-08-29',observedAt:'2026-11-29T12:00:00Z',metrics:{...report.metrics}};
 return {stock,bundle:{symbol:stock.symbol,financial:{state:'partial',reports:[report,older]}}};
}
test('distinct horizons have fixed 100-point denominators and no probability or formal qualification',()=>{
 const {stock,bundle}=fixture(),r=buildHorizonResearch(stock,bundle,{asOf});
 assert.equal(r.kind,'unvalidated_research_score');assert.equal(r.generatedAt,asOf);assert.equal(r.qualified,null);assert.equal(r.probability,null);assert.equal(r.t2Enabled,false);
 for(const [id,bars]of [['short',61],['medium',120],['long',251]]){const p=r.periods[id];assert.equal(p.state,'ok');assert.equal(p.requiredBars,bars);assert.equal(p.components.reduce((s,c)=>s+c.max,0),100);assert.equal(p.score,p.components.reduce((s,c)=>s+c.points,0));assert(p.components.every(c=>Number.isInteger(c.points)))}
 assert.equal(r.periods.short.score,100);assert.equal(r.periods.short.reviewCandidate,true);assert.match(r.periods.long.confirmation,/不将20日结构目标价当成一年/);
});
test('simultaneous contraction does not bypass prior-uptrend gate',()=>{
 const {stock,bundle}=fixture(false),p=buildHorizonResearch(stock,bundle,{asOf}).periods.short;
 assert.equal(p.score,75);assert.equal(p.reviewCandidate,false);assert.equal(p.components.find(c=>c.id==='priorTrend').points,0);
});
test('missing volume affects only horizons whose windows include it',()=>{
 const {stock,bundle}=fixture();stock.history.at(-100).volume=null;
 const r=buildHorizonResearch(stock,bundle,{asOf});assert.equal(r.periods.short.state,'ok');assert.equal(r.periods.medium.score,null);assert.equal(r.periods.medium.availableBars,119);assert.equal(r.periods.long.score,null);
 stock.history.at(-1).volume=0;assert.equal(buildHorizonResearch(stock,bundle,{asOf}).periods.short.score,null);
});
test('120 bars never masquerade as long-term evidence',()=>{
 const {stock,bundle}=fixture();stock.history=stock.history.slice(-120);const r=buildHorizonResearch(stock,bundle,{asOf});
 assert.equal(r.periods.short.state,'ok');assert.equal(r.periods.medium.state,'ok');assert.equal(r.periods.long.score,null);assert.equal(r.periods.long.availableBars,120);
});
test('unverified split basis blocks only covering windows',()=>{
 const {stock,bundle}=fixture();stock.data.corporateActions.push({type:'splits',date:stock.history.at(-200).date});const r=buildHorizonResearch(stock,bundle,{asOf});
 assert.equal(r.periods.short.state,'ok');assert.equal(r.periods.medium.state,'ok');assert.equal(r.periods.long.score,null);assert.match(r.periods.long.reason,/拆合股/);
});
test('latest available financial missing values do not fall back or rescale',()=>{
 const {stock,bundle}=fixture();bundle.financial.reports[0].metrics.profitGrowth=null;const r=buildHorizonResearch(stock,bundle,{asOf});
 assert.equal(r.periods.short.state,'ok');assert.equal(r.periods.medium.state,'ok');assert.equal(r.periods.long.score,null);assert.match(r.periods.long.reason,/最新可用报告/);assert.equal(r.periods.long.components.reduce((s,c)=>s+c.max,0),100);
});
test('future observed reports are excluded and stale financials do not disable price research',()=>{
 const {stock,bundle}=fixture();bundle.financial.reports[0].observedAt='2026-12-02T00:00:00Z';
 let r=buildHorizonResearch(stock,bundle,{asOf});assert.equal(r.periods.long.state,'stale');assert.equal(r.periods.long.reportDate,'2026-06-30');assert.equal(r.periods.short.state,'ok');
 bundle.financial.reports=[bundle.financial.reports[0]];r=buildHorizonResearch(stock,bundle,{asOf});assert.equal(r.periods.long.score,null);assert.equal(r.periods.long.reportDate,null);
});
test('negative and zero earnings are observed values but cannot pass long gate',()=>{
 for(const profit of [-100,0]){const {stock,bundle}=fixture();bundle.financial.reports[0].metrics.netProfit=profit;const p=buildHorizonResearch(stock,bundle,{asOf}).periods.long;assert.equal(p.state,'ok');assert.equal(p.reviewCandidate,false);assert.equal(p.components.find(c=>c.id==='profit').points,0);assert.equal(p.components.find(c=>c.id==='profit').value,profit)}
 const {stock,bundle}=fixture();delete bundle.financial.reports[0].percentageUnit;assert.equal(buildHorizonResearch(stock,bundle,{asOf}).periods.long.score,null);
});
test('raw thresholds determine score rather than display rounding',()=>{
 const {stock,bundle}=fixture();for(const r of stock.history.slice(-5))r.volume=901;const p=buildHorizonResearch(stock,bundle,{asOf}).periods.short;
 assert(p.components.find(c=>c.id==='volumeDry').value>.9);assert.equal(p.components.find(c=>c.id==='volumeDry').points,0);
});
test('explicit time, completed bars, ordering and per-stock stale state fail safely',()=>{
 const {stock,bundle}=fixture();for(const asOf of [undefined,'bad','2026-11-30T06:00:00Z'])assert(Object.values(buildHorizonResearch(stock,bundle,{asOf}).periods).every(p=>p.score===null));
 stock.data.state='stale';assert(Object.values(buildHorizonResearch(stock,bundle,{asOf}).periods).every(p=>p.state==='stale'));
 stock.data.state='ok';stock.history.at(-1).complete=false;assert.equal(buildHorizonResearch(stock,bundle,{asOf}).periods.short.score,null);
 stock.history.at(-1).complete=true;stock.history.reverse();assert.equal(buildHorizonResearch(stock,bundle,{asOf}).periods.short.score,null);
});
test('scoring is non-mutating and unrelated metadata or report order cannot alter scores',()=>{
 const {stock,bundle}=fixture(),beforeS=JSON.stringify(stock),beforeB=JSON.stringify(bundle),a=buildHorizonResearch(stock,bundle,{asOf});
 assert.equal(JSON.stringify(stock),beforeS);assert.equal(JSON.stringify(bundle),beforeB);
 const changed=structuredClone(bundle);changed.financial.reports.reverse();changed.company={industry:'irrelevant'};
 assert.deepEqual(buildHorizonResearch({...stock,marketOrder:999},changed,{asOf}),a);
});
test('financial freshness and conflicting current records are explicit',()=>{
 assert.equal(requiredFinancialPeriod('2026-04-29'),'2025-09-30');assert.equal(requiredFinancialPeriod('2026-04-30'),'2026-03-31');assert.equal(requiredFinancialPeriod('2026-08-31'),'2026-06-30');assert.equal(requiredFinancialPeriod('2026-10-31'),'2026-09-30');
 const {stock,bundle}=fixture(),conflict=structuredClone(bundle.financial.reports[0]);conflict.metrics.netProfit=-1;bundle.financial.reports.push(conflict);
 const p=buildHorizonResearch(stock,bundle,{asOf}).periods.long;assert.equal(p.score,null);assert.match(p.reason,/冲突/);
});
