import test from 'node:test';
import assert from 'node:assert/strict';
import {appendMinute,newMinuteTape,replayMinuteBars,tapeMetrics,minuteFeedStatus,timeAt,observedLevels} from './intraday-engine.js';
import {minuteEndpoints,parseMinutePayload} from './intraday-source.js';

const date='2026-12-01',symbol='600036.SS';
const bar=(minute,close=10)=>({date,minute,end:timeAt(date,minute),open:close,high:close+.01,low:close-.01,close,volume:1000});
const seed=()=>replayMinuteBars(symbol,Array.from({length:21},(_,i)=>bar(571+i)));
const advance=(tape,m,c=10)=>{const b=bar(m,c);return appendMinute(tape,b,b.end+3000)};

test('a live update continues the same case and a same-minute revision cannot replace it',()=>{
 const first=seed(),snapshot=structuredClone(first.forecasts[0]);
 assert.equal(first.forecasts.length,1);
 const repeat=advance(first,591,99);
 assert.equal(repeat,first);
 const continued=advance(first,592);
 assert.equal(continued.forecasts.length,1);
 assert.deepEqual(continued.forecasts[0],snapshot);
 assert.equal(continued.active,snapshot.id);
});
test('early invalidation creates a new case and the original still receives its five-minute outcome',()=>{
 const before=seed(), original=structuredClone(before.forecasts[0]);
 let updated=advance(before,592,9.5);
 assert.equal(updated.forecasts.length,2);
 assert.equal(updated.events.find(x=>x.kind==='invalidated_early').id,original.id);
 for(let m=593;m<=596;m++)updated=advance(updated,m,9.5);
 const event=updated.events.find(x=>x.id===original.id&&x.kind==='resolved');
 assert.equal(event.directionHit,false);assert.equal(event.rangeHit,false);
 assert.deepEqual(updated.forecasts[0],original);
 assert.equal(tapeMetrics(updated).earlyInvalidated,1);
});
test('skipped frames, auctions, too-late observations, and trading breaks do not cause retrospective predictions',()=>{
 const before=seed();
 const missing=advance(before,594);
 assert.equal(missing.pending.length,0);assert.equal(missing.events.at(-1).kind,'unresolved_gap');
 assert.equal(missing.forecasts.length,1);
 assert.equal(advance(before,898),before); // closing auction
 const ending=replayMinuteBars(symbol,Array.from({length:21},(_,i)=>bar(666+i)));
 assert.equal(ending.forecasts.length,0);
 const late=appendMinute(replayMinuteBars(symbol,Array.from({length:20},(_,i)=>bar(571+i))),bar(591),bar(591).end+360000);
 assert.equal(late.forecasts.length,0);
});
test('known calendar and minute age distinguish a delayed feed from lunch or a missing calendar',()=>{
 const calendar={source:'synthetic',validFrom:date,validThrough:date,sessions:[date]};
 assert.equal(minuteFeedStatus({now:timeAt(date,720),calendar,failed:true}).state,'outside_session');
 assert.equal(minuteFeedStatus({now:bar(590).end+3001,calendar,latest:bar(590)}).state,'observed');
 assert.equal(minuteFeedStatus({now:timeAt(date,595),calendar,latest:bar(590)}).state,'delayed');
 assert.equal(minuteFeedStatus({now:timeAt(date,595),calendar:null,latest:bar(590)}).state,'calendar_unknown');
});
test('strict Tencent series drops opening auction and unfinished bars and preserves a missing window',()=>{
 const e=minuteEndpoints(symbol),rows=[
  ['202612010930','10','10','10','10','2'],
  ['202612010931','10','10','10.1','9.9','2'],
  ['202612010932','10','10','10.1','9.9',null],
  ['202612010933','10','10','10.1','9.9','2'],
 ];
 const payload={code:0,data:{sh600036:{m1:rows}}};
 const parsed=parseMinutePayload(payload,e,'tencent',timeAt(date,573)+1000);
 assert.deepEqual(parsed.excluded,{outsideContinuous:1,invalid:1,unfinished:1});assert.equal(parsed.bars[0].volume,200);
 assert.throws(()=>parseMinutePayload(payload,minuteEndpoints('000001.SZ'),'tencent',timeAt(date,573)+3000),/identity/);
 assert.throws(()=>parseMinutePayload({code:0,data:{sh600036:{m1:[rows[1],rows[1]]}}},e,'tencent',timeAt(date,573)+3000),/duplicate/);
});


test('live price conditions require twenty prior continuous candles, and use only their highs and lows',()=>{
 const rows=Array.from({length:21},(_,i)=>bar(571+i));
 rows[20]=bar(591,10.15);
 assert.deepEqual(observedLevels(rows),{confirmAbove:10.01,reviewBelow:9.99,confirmTouched:true,reviewTouched:false});
 rows[7]=bar(579);assert.equal(observedLevels(rows),null);
});


test('lunch and closing auction block wall-clock conditions but keep the completed final candle',()=>{
 const calendar={source:'synthetic',validFrom:date,validThrough:date,sessions:[date]};
 for(const terminal of [690,897]){
  const final=bar(terminal);
  const previous=bar(terminal-1);
  assert.equal(minuteFeedStatus({now:final.end-1,calendar,latest:previous}).canJudge,true);
  for(const ms of [0,3500,59000]){
   assert.deepEqual(minuteFeedStatus({now:final.end+ms,calendar,latest:ms?final:previous}),
    {state:'outside_session',canJudge:false,finalBarEnd:final.end});
  }
  assert.deepEqual(minuteFeedStatus({now:final.end+60000,calendar,latest:final}),
   {state:'outside_session',canJudge:false});
  assert.equal(replayMinuteBars(symbol,[previous,final]).bars.at(-1).end,final.end);
 }
});

test('missing volume and delayed candles cannot pass the observation window',()=>{
 const calendar={source:'synthetic',validFrom:date,validThrough:date,sessions:[date]};
 const rows=Array.from({length:21},(_,i)=>bar(571+i)),final=rows.at(-1);
 assert.equal(minuteFeedStatus({now:final.end+90001,calendar,latest:final}).state,'delayed');
 assert.equal(minuteFeedStatus({now:final.end+3000,calendar,latest:{...final,volume:0}}).state,'insufficient');
 rows[8]={...rows[8],volume:null};
 assert.equal(observedLevels(rows),null);
});
