import test from 'node:test';
import assert from 'node:assert/strict';
import {HORIZONS} from './opportunity-index.js';
import {checkCandidateDailyPrices, selectDailyCheckCandidates} from './daily-source-check.js';

const date = '2026-12-01', at = date + 'T08:30:00Z', clock = () => Date.parse(at);
const calendar = {source:'synthetic', validFrom:'2026-01-01',validThrough:'2026-12-31',
 sessions:['2026-11-25','2026-11-26','2026-11-27','2026-11-30',date,'2026-12-02']};
const baseline = {date,complete:true,scaleFactor:1,open:12.50000009,high:13,low:12.1,close:12.82};
const first = '600036.SS', second = '000858.SZ';
const period = (id,score=80,reviewCandidate=true) => ({state:'ok',score,reviewCandidate,requiredBars:HORIZONS[id].bars,availableBars:260,
 components:[{points:score,max:100}]});
const candidate = (symbol, profiles={short:80}) => ({symbol,research:{periods:Object.fromEntries(Object.entries(profiles).map(([id,score])=>[id,period(id,score)]))}});
const index = (items=[candidate(first)], generatedAt=at) => ({state:'partial',generatedAt,marketGeneratedAt:at,priceDataThrough:date,expectedThrough:date,items});
const detail = symbol => ({symbol,dataThrough:date,generatedAt:at,currency:'CNY',source:{provider:'Yahoo Finance / query1.finance.yahoo.com'},
 data:{state:'ok',complete:true,priceBasis:'judgment_day_raw'},history:[{...baseline}]});
const row = [date,'12.50','12.82','13.00','12.10','100000'];
const provider = (symbol='sh600036',day=[row]) => ({code:0,data:{[symbol]:{day}}});
const json = body => ({ok:true,json:async()=>body});

test('sample selection uses six per period with stable ties and excludes invalid or noncandidate scores',()=>{
 const items = Array.from({length:10},(_,i)=>candidate('60000'+i+'.SS',{short:80,medium:95-i})).reverse();
 items.push(candidate('600099.SZ',{short:100}));
 items.push({symbol:'600010.SS',research:{periods:{short:period('short',99,false)}}});
 const selection = selectDailyCheckCandidates(index(items));
 assert.deepEqual(selection.short,['600000.SS','600001.SS','600002.SS','600003.SS','600004.SS','600005.SS']);
 assert.deepEqual(selection.medium,selection.short);
 assert.deepEqual(selection.long,[]);
});

test('deduplicates across periods, requests unadjusted daily quotes and compares the same completed session to the cent',async()=>{
 const original = detail(first), before = JSON.stringify(original), seen = [];
 const result = await checkCandidateDailyPrices({index:index([candidate(first,{short:80,medium:90,long:80})]),details:{[first]:original},calendar,clock,
  fetchImpl:async url=>{seen.push(new URL(url));return json(provider())}});
 assert.equal(seen.length,1);
 assert.equal(seen[0].hostname,'web.ifzq.gtimg.cn');
 assert.equal(seen[0].searchParams.get('param'),'sh600036,day,2026-11-25,2026-12-01,8,');
 assert.equal(JSON.stringify(original),before);
 assert.deepEqual(result.counts,{selected:1,requested:1,match:1,mismatch:0,request_failed:0,unverified:0});
 assert.deepEqual(result.rows[first],{state:'match',reason:'four_prices_agree',fields:[],date});
 assert.equal(result.marketGeneratedAt,at);
});

test('separates conflicting prices from HTTP and response-format failures',async()=>{
 const altered = [date,'12.60','12.81','13.00','12.10','100000'];
 const controls = [[json(provider('sh600036',[altered])),'mismatch'],[{ok:false,status:503},'request_failed'],
  [json(provider('sz000001')),'unverified'],[json(provider('sh600036',[[...'wrong']])),'unverified'],
  [json(provider('sh600036',[row,row])),'unverified'],[json({code:0,data:{sh600036:{qfqday:[row]}}}),'unverified'],
  [json(provider('sh600036',[[date,'12.50','12.82','12.00','12.10','100000']])),'unverified']];
 for (const [response,state] of controls) {
  const result = await checkCandidateDailyPrices({index:index(),details:{[first]:detail(first)},calendar,clock,fetchImpl:async()=>response});
  assert.equal(result.counts.requested,1);
  assert.equal(result.rows[first].state,state);
  assert.equal(result.counts[state],1);
  if(state==='mismatch')assert.deepEqual(result.rows[first].fields,['open','close']);
 }
});

test('refuses different release versions, adjustment scales, partial candles and same provider without requests',async()=>{
 const candidates = [
  {...detail(first),generatedAt:'2026-11-30T08:30:00Z'},
  {...detail(first),source:{provider:'Tencent'}},
  {...detail(first),history:[{...baseline,scaleFactor:.99}]},
  {...detail(first),history:[{...baseline,complete:false}]},
 ];
 for (const item of candidates) {
  const result = await checkCandidateDailyPrices({index:index(),details:{[first]:item},calendar,clock,
   fetchImpl:()=>{throw Error('must not fetch unverifiable quotes')}});
  assert.equal(result.counts.requested,0);
  assert.equal(result.rows[first].state,'unverified');
 }
});

test('a later session cannot dress stale price data as current, historical checks record actual fetch time',async()=>{
 const laterAt = '2026-12-02T08:30:00Z', laterClock = () => Date.parse(laterAt);
 const refused = await checkCandidateDailyPrices({index:index([candidate(first)],laterAt),details:{[first]:detail(first)},calendar,clock:laterClock});
 assert.equal(refused.counts.requested,0);
 assert.equal(refused.rows[first].reason,'session_unverified_or_stale');
 const replay = await checkCandidateDailyPrices({index:index(),details:{[first]:detail(first)},calendar,clock:laterClock,fetchImpl:async()=>json(provider())});
 assert.equal(replay.rows[first].state,'match');
 assert.equal(replay.checkedAt,new Date(laterAt).toISOString());
});

test('does not request unknown data in an unavailable build or after the check budget is exhausted',async()=>{
 const noData = await checkCandidateDailyPrices({index:{...index(),state:'unavailable'},calendar,clock});
 assert.equal(noData.counts.selected,0);
 assert.equal(noData.counts.requested,0);
 let ms = clock();
 const check = await checkCandidateDailyPrices({index:index([candidate(first),candidate(second)]),details:{[first]:detail(first),[second]:detail(second)},
  calendar,clock:()=>ms,fetchImpl:async()=>{ms+=23000;return json(provider('sz000858'))}});
 assert.equal(check.counts.requested,1);
 assert.equal(check.rows[second].state,'match');
 assert.equal(check.rows[first].reason,'request_budget_exhausted');
});
