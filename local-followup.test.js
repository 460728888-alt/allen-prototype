import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyLocalFollowup,advanceLocalFollowup,LOCAL_OBSERVATION_SESSIONS} from './local-followup.js';
import {buildOpportunityIndex} from './opportunity-index.js';
import {dailySourceReview} from './source-integrity-review.js';

const sessions=Array.from({length:250},(_,i)=>new Date(Date.UTC(2026,0,i+5)))
 .filter(date=>date.getUTCDay()>0&&date.getUTCDay()<6).map(date=>date.toISOString().slice(0,10));
const calendar={source:'synthetic test calendar only',version:'test-cn-1',validFrom:sessions[0],validThrough:sessions.at(-1),sessions};
const code='600010.SS',anchorIndex=70;
const copy=value=>JSON.parse(JSON.stringify(value));
const stamp=(date,time='16:00:00')=>new Date(date+'T'+time+'+08:00').toISOString();
const priceAt=i=>{
 const position=i-(anchorIndex-60);
 if(position<=0)return 100;
 if(position<=40)return 100+position;
 if(position<=55)return 130-(position-41)*.5;
 if(position<=60)return 124.5;
 return 124.5+(position-60)*.4;
};
function inputAt(offset=0){
 const index=anchorIndex+offset,date=sessions[index],generatedAt=stamp(date,'15:20:00');
 const history=sessions.slice(0,index+1).map((date,i)=>({date,complete:true,open:priceAt(i)-.1,high:priceAt(i)+1,
  low:priceAt(i)-1,close:priceAt(i),volume:i>=anchorIndex-4&&i<=anchorIndex?400:1000,scaleFactor:1}));
 const detail={symbol:code,name:'测试公司',price:history.at(-1).close,dataThrough:date,generatedAt,history,
  data:{state:'ok',complete:true,calendarVersion:calendar.version,expectedThrough:date,dataThrough:date,
   priceBasis:'judgment_day_raw',corporateActions:[],historyStart:sessions[0]},
  levels:{state:'ok',version:'range20-1',dataThrough:date,breakout:128,invalidation:118},source:{provider:'synthetic test provider'}};
 const stock={...detail};delete stock.history;
 const common={schema:1,generatedAt,dataThrough:date,expectedThrough:date,codeSourceCommit:'fixture-commit'};
 const market={...common,dataKind:'historical_provider_data',stocks:[stock]};
 const status={...common,state:'ok',coverage:{usable:1,poolSize:1,fallback:false}};
 const input={market,status,calendar,details:{[code]:detail},asOf:stamp(date),personal:{watchlist:[code],portfolio:[],research:[]}};
 return reindex(input);
}
function reindex(input){
 input.opportunities=buildOpportunityIndex({...input,asOf:stamp(input.market.dataThrough,'15:30:00')});
 return input;
}
function advance(ledger=emptyLocalFollowup(),input=inputAt()){return advanceLocalFollowup(ledger,input)}

test('records real execution time, five existing evidence steps and a future-only price observation',()=>{
 const original=emptyLocalFollowup(),input=inputAt(),result=advance(original,input),record=result.ledger.records[0];
 assert.equal(result.summary.counts.registered,1);
 assert.equal(record.recordedAt,input.asOf);
 assert.equal(record.dataThrough,input.market.dataThrough);
 assert.equal(record.scoreVersion,'horizon-research-1');
 assert.equal(record.codeSourceCommit,'fixture-commit');
 assert.deepEqual(record.steps.slice(0,4).map(step=>step.passed),[true,true,true,true]);
 assert.equal(record.steps[4].passed,false);
 assert.equal(record.holdSessions,LOCAL_OBSERVATION_SESSIONS);
 assert.equal(record.entryDate,sessions[anchorIndex+1]);
 assert.equal(record.exitDate,sessions[anchorIndex+5]);
 assert.equal(result.summary.rows[0].steps[5].state,'waiting');
 assert.equal(result.ledger.observations.length,0);
 assert.deepEqual(original,emptyLocalFollowup());
});

test('repeat execution does not duplicate records or unchanged stage transitions',()=>{
 const first=advance(),input=inputAt();input.asOf=stamp(input.market.dataThrough,'17:00:00');
 const again=advance(first.ledger,input);
 assert.strictEqual(again.ledger,first.ledger);
 assert.equal(again.summary.counts.registered,0);
 assert.equal(again.summary.counts.transitionsAdded,0);
 assert.equal(again.summary.rows[0].latestRecord.recordedAt,first.ledger.records[0].recordedAt);
});

test('old imported personal research cannot backfill a past prediction or observe an already-known window',()=>{
 const input=inputAt(10);
 input.personal.research=[{symbol:code,status:'observing',createdAt:stamp(sessions[anchorIndex]),
  original:{dataThrough:sessions[anchorIndex],price:124.5}}];
 const result=advance(emptyLocalFollowup(),input),record=result.ledger.records[0];
 assert.equal(record.recordedAt,input.asOf);
 assert.equal(record.dataThrough,sessions[anchorIndex+10]);
 assert.equal(record.entryDate,sessions[anchorIndex+11]);
 assert.equal(result.ledger.observations.length,0);
});

test('morning registration uses actual time and does not include an already-open session',()=>{
 const morning=inputAt();morning.asOf=stamp(sessions[anchorIndex+1],'08:00:00');
 const beforeOpen=advance(emptyLocalFollowup(),morning).ledger.records[0];
 assert.equal(beforeOpen.entryDate,sessions[anchorIndex+1]);
 morning.asOf=stamp(sessions[anchorIndex+1],'10:00:00');
 const afterOpen=advance(emptyLocalFollowup(),morning).ledger.records[0];
 assert.equal(afterOpen.entryDate,sessions[anchorIndex+2]);
 assert.equal(afterOpen.recordedAt,morning.asOf);
});

test('stale or failed data pause every step, add no score and cannot mark an old structure invalid',()=>{
 const first=advance(),stale=inputAt();stale.asOf=stamp(sessions[anchorIndex+1]);
 const result=advance(first.ledger,stale),row=result.summary.rows[0];
 assert.equal(result.summary.counts.registered,0);
 assert.equal(row.state,'paused');assert.equal(row.score,null);
 assert.equal(row.stage.id,'paused');
 assert(row.steps.slice(0,5).every(step=>step.passed===null&&step.value===null));
 const twice=advance(result.ledger,stale);
 assert.strictEqual(twice.ledger,result.ledger);
 const failed=inputAt(1);failed.status.state='failed';
 assert.equal(advance(first.ledger,failed).summary.rows[0].score,null);
});

test('complete five-session price observation is appended once and never called a trading return',()=>{
 const first=advance(),frozen=copy(first.ledger.records[0]),input=inputAt(5),result=advance(first.ledger,input);
 assert.equal(result.ledger.observations.length,1);
 const outcome=result.ledger.observations[0];
 assert.equal(outcome.state,'observed');
 assert.equal(outcome.entryDate,sessions[anchorIndex+1]);
 assert.equal(outcome.exitDate,sessions[anchorIndex+5]);
 assert(Math.abs(outcome.priceChange-(priceAt(anchorIndex+5)/(priceAt(anchorIndex+1)-.1)-1))<1e-12);
 assert.equal(outcome.actualTradingReturn,null);assert.equal(outcome.netReturn,null);
 assert.deepEqual(result.ledger.records[0],frozen);
 assert.equal(result.summary.rows[0].lastCompletedObservation.state,'observed');
 assert.equal(advance(result.ledger,input).ledger.observations.length,1);
});

test('cannot resolve before the fifth close and future bars never become current evidence',()=>{
 const first=advance(),early=inputAt(4);early.asOf=stamp(sessions[anchorIndex+5],'14:00:00');
 assert.equal(advance(first.ledger,early).ledger.observations.length,0);
 const future=inputAt();future.details[code].history.push({...future.details[code].history.at(-1),date:sessions[anchorIndex+1],close:999});
 const rejected=advance(emptyLocalFollowup(),future);
 assert.equal(rejected.ledger.records.length,0);
 assert.equal(rejected.summary.rows[0].score,null);
 assert.match(rejected.summary.rows[0].reason,/未来/);
});

test('missing session or missing volume is unknown, never silently zero or a lower-volatility success',()=>{
 const missing=inputAt();missing.details[code].history.splice(-3,1);reindex(missing);
 const a=advance(emptyLocalFollowup(),missing);
 assert.equal(a.ledger.records.length,0);
 assert.equal(a.summary.rows[0].steps[2].passed,null);
 const noVolume=inputAt();noVolume.details[code].history.at(-1).volume=null;reindex(noVolume);
 assert.equal(advance(emptyLocalFollowup(),noVolume).summary.rows[0].steps[2].value,null);
});

test('missing outcome data pauses without overwriting the initial evidence, and later repair can resolve',()=>{
 const first=advance(),missing=inputAt(5);missing.details[code].history.splice(anchorIndex+2,1);reindex(missing);
 const paused=advance(first.ledger,missing);
 assert.equal(paused.ledger.observations[0].state,'paused');
 assert.equal(paused.ledger.observations[0].priceChange,null);
 const repaired=inputAt(5);repaired.asOf=stamp(repaired.market.dataThrough,'17:00:00');
 const resolved=advance(paused.ledger,repaired);
 assert.equal(resolved.ledger.observations.length,2);
 assert.equal(resolved.ledger.observations.at(-1).state,'observed');
 assert.deepEqual(resolved.ledger.records[0],first.ledger.records[0]);
});

test('corporate actions, missing adjustment factors and revised original prices pause comparisons',()=>{
 const first=advance();
 for(const change of [
  input=>input.details[code].data.corporateActions.push({date:sessions[anchorIndex+2],type:'dividends'}),
  input=>{input.details[code].history[anchorIndex+1].scaleFactor=null},
  input=>{input.details[code].history[anchorIndex].close+=.5}
 ]){
  const input=inputAt(5);change(input);reindex(input);
  const result=advance(first.ledger,input);
  assert.equal(result.ledger.observations[0].state,'paused');
  assert.equal(result.ledger.observations[0].priceChange,null);
 }
});

test('calendar extension with unchanged five dates resolves and preserves both calendar versions',()=>{
 const first=advance(),input=inputAt(5),lastTime=Date.parse(sessions.at(-1)),
  added=Array.from({length:7},(_,i)=>new Date(lastTime+(i+1)*86400000))
   .filter(date=>date.getUTCDay()>0&&date.getUTCDay()<6).map(date=>date.toISOString().slice(0,10));
 input.calendar={...calendar,version:'test-cn-extended-2',sessions:[...sessions,...added],validThrough:added.at(-1)};
 input.market.stocks[0].data={...input.market.stocks[0].data,calendarVersion:input.calendar.version};
 input.details[code].data={...input.details[code].data,calendarVersion:input.calendar.version};
 reindex(input);
 const result=advance(first.ledger,input),outcome=result.ledger.observations[0];
 assert.equal(outcome.state,'observed');
 assert.equal(outcome.calendarVersion,'test-cn-extended-2');
 assert.equal(result.ledger.records[0].calendarVersion,'test-cn-1');
 assert.deepEqual(result.ledger.records[0].observationDays,first.ledger.records[0].observationDays);
});

test('changed session sequence pauses even when the calendar version string stays unchanged',()=>{
 const first=advance(),input=inputAt(5);
 const originalDays=first.ledger.records[0].observationDays;
 const beforeGap=originalDays.find((date,i)=>i<originalDays.length-1
  &&Date.parse(originalDays[i+1])-Date.parse(date)>86400000);
 const inserted=new Date(Date.parse(beforeGap)+86400000).toISOString().slice(0,10);
 input.calendar={...calendar,sessions:[...sessions,inserted].sort()};
 assert(originalDays.every(date=>input.calendar.sessions.includes(date)),'mere membership cannot detect an inserted trading session');
 reindex(input);
 const result=advance(first.ledger,input),outcome=result.ledger.observations[0];
 assert.equal(outcome.state,'paused');
 assert.equal(outcome.priceChange,null);
 assert.match(outcome.reason,/序列已变化/);
 assert.equal(outcome.calendarVersion,calendar.version);
 assert.deepEqual(result.ledger.records[0],first.ledger.records[0]);
});

test('score batch mismatches and future generated timestamps do not register new records',()=>{
 const wrong=inputAt();wrong.opportunities.marketGeneratedAt=stamp(wrong.market.dataThrough,'14:00:00');
 assert.equal(advance(emptyLocalFollowup(),wrong).ledger.records.length,0);
 const future=inputAt();future.opportunities.generatedAt=stamp(sessions[anchorIndex+1]);
 assert.equal(advance(emptyLocalFollowup(),future).ledger.records.length,0);
 const mismatch=inputAt();mismatch.opportunities.items[0].research.periods.short.components[0].value.priceRise=99;
 assert.equal(advance(emptyLocalFollowup(),mismatch).summary.rows[0].state,'paused');
});

test('clock reversal does not alter a ledger and removing watchlist membership stops new registration',()=>{
 const first=advance(),earlier=inputAt();earlier.asOf=stamp(earlier.market.dataThrough,'15:45:00');
 const result=advance(first.ledger,earlier);
 assert.strictEqual(result.ledger,first.ledger);
 assert.equal(result.summary.rows[0].state,'paused');
 const removed=inputAt(5);removed.personal.watchlist=[];
 const outcome=advance(first.ledger,removed);
 assert.equal(outcome.summary.counts.registered,0);
 assert.equal(outcome.summary.counts.tracked,0);
 assert.equal(outcome.ledger.observations[0].state,'observed');
});

test('uncovered future calendar does not create an observation with invented dates',()=>{
 const input=inputAt();input.calendar={...calendar,validThrough:sessions[anchorIndex+2],sessions:sessions.slice(0,anchorIndex+3)};
 reindex(input);
 const result=advance(emptyLocalFollowup(),input);
 assert.equal(result.ledger.records.length,0);
 assert.match(result.summary.rows[0].registrationReason,/日历/);
});

test('independent source disagreement remains quarantined in local follow-up',()=>{
 const input=inputAt();
 input.opportunities.dailyPriceCheck={schema:1,source:'Tencent',checkedAt:stamp(input.market.dataThrough,'15:40:00'),
  marketGeneratedAt:input.market.generatedAt,priceDataThrough:input.market.dataThrough,
  rows:{[code]:{state:'mismatch',date:input.market.dataThrough,fields:['open']}}};
 const result=advance(emptyLocalFollowup(),input);
 assert.equal(result.ledger.records.length,0);
 assert.equal(result.summary.rows[0].score,null);
 assert.equal(result.summary.assessment.coverage.usable,0);
 assert(result.summary.assessment.failures.some(f=>f.code==='independent_candidate_ohlc_mismatch'));
 assert.equal(input.market.stocks[0].data.state,'ok','input objects remain unmodified');
});

test('the previously audited December 1 Shenzhen batch cannot bypass quarantine locally',()=>{
 const input=inputAt(),badCode='000001.SZ',date=dailySourceReview.dataThrough,generatedAt=dailySourceReview.marketGeneratedAt;
 input.personal.watchlist=[badCode];
 input.market={...input.market,dataThrough:date,expectedThrough:date,generatedAt,
  stocks:[{...input.market.stocks[0],symbol:badCode,dataThrough:date,generatedAt,source:{provider:'Yahoo Finance / query1.finance.yahoo.com'}}]};
 input.status={...input.status,dataThrough:date,expectedThrough:date,generatedAt};
 input.asOf=stamp(date);
 const result=advance(emptyLocalFollowup(),input);
 assert.equal(result.ledger.records.length,0);
 assert(result.summary.assessment.failures.some(f=>f.code==='independent_open_disagreement'));
});
