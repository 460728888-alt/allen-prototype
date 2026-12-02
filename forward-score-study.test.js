import test from 'node:test';
import assert from 'node:assert/strict';
import {HORIZONS} from './opportunity-index.js';
import {advanceForwardStudy,emptyForwardStudy,FORWARD_SIDE_COST,FORWARD_WINDOWS} from './forward-score-study.js';

const sessions=Array.from({length:235},(_,i)=>new Date(Date.UTC(2026,0,i+5)))
 .filter(day=>day.getUTCDay()>0&&day.getUTCDay()<6).map(day=>day.toISOString().slice(0,10));
const calendar={source:'synthetic test calendar',version:'test-calendar-v1',validFrom:sessions[0],validThrough:sessions.at(-1),sessions};
const codeSourceCommit='abc123';
const symbols=Array.from({length:15},(_,i)=>String(600010+i)+'.SS');
const closeStamp=(date,minutes)=>new Date(date+'T15:'+minutes+':00+08:00').toISOString();

function dailyBatch(day=0,{longDataCurrent=true}={}){
 const date=sessions[day],generatedAt=closeStamp(date,'10'),indexTime=closeStamp(date,'11');
 const fields={schema:1,dataThrough:date,expectedThrough:date,generatedAt,codeSourceCommit};
 const stocks=symbols.map(symbol=>({symbol,price:10,generatedAt,dataThrough:date,data:{
  state:'ok',complete:true,calendarVersion:calendar.version
 }}));
 const items=stocks.map(({symbol},i)=>({
  symbol,research:{periods:Object.fromEntries(Object.entries(HORIZONS).map(([id,meta])=>{
   const score=90-Math.floor(i/2);
   return [id,{state:'ok',score,reviewCandidate:i<9,requiredBars:meta.bars,availableBars:meta.bars,
    reportDate:'2025-09-30',components:[{points:score,max:100}]}];
  }))}
 }));
 return {
  market:{...fields,dataKind:'historical_provider_data',stocks},status:{...fields,state:'ok',coverage:{fallback:false}},
  opportunities:{schema:1,state:'ok',version:'horizon-opportunities-1',kind:'unvalidated_research_score',scoreVersion:'horizon-research-1',
   formalStrategyChanged:false,probabilitiesEnabled:false,qualified:null,generatedAt:indexTime,marketGeneratedAt:generatedAt,
   expectedThrough:date,priceDataThrough:date,items},
  asOf:closeStamp(date,'12'),calendar,longDataCurrent
 };
}

function withDetails(input,day,mutate=()=>{}){
 for(const stock of input.market.stocks)stock.data={...stock.data,priceBasis:'judgment_day_raw',historyStart:sessions[0],corporateActions:[]};
 const details=Object.fromEntries(input.market.stocks.map(stock=>[stock.symbol,{
  ...stock,data:{...stock.data,corporateActions:[]},history:sessions.slice(0,day+1).map((date,i)=>({
   date,complete:true,open:10,high:10.21,low:9.99,close:i?10.2:10,volume:1000,scaleFactor:1
  }))
 }]));
 mutate(details);
 return {...input,details};
}

test('locks once after the known close, with ranked top six and same-day stable controls',()=>{
 const input=dailyBatch();
 const a=advanceForwardStudy(emptyForwardStudy(),input);
 assert.equal(a.registration.state,'registered');
 assert.equal(a.resolution.waiting,36);
 assert.equal(a.ledger.outcomes.length,0);
 assert.deepEqual(a.ledger.batches[0].periods.map(p=>p.holdSessions),[5,20,120]);
 for(const period of a.ledger.batches[0].periods){
  assert.deepEqual(period.selected.map(p=>p.symbol),symbols.slice(0,6));
  assert.equal(period.candidateCount,9);
  assert.equal(period.eligible,15);
  assert.equal(period.controls.length,6);
  assert.ok(period.controls.every(p=>!symbols.slice(0,6).includes(p.symbol)));
 }
 input.market.stocks.reverse();
 input.opportunities.items.reverse();
 const b=advanceForwardStudy(emptyForwardStudy(),input);
 assert.deepEqual(b.ledger,a.ledger);
 input.market.stocks.at(-1).price=999;
 input.opportunities.items.at(-1).research.periods.short.score=5;
 const noRewrite=advanceForwardStudy(a.ledger,input);
 assert.equal(noRewrite.registration.reason,'already_registered');
 assert.equal(noRewrite.ledger,a.ledger);
 assert.equal(a.ledger.batches[0].periods[0].selected[0].anchorClose,10);
});

test('rejects pre-close, stale, future, mismatched and synthetic batches',()=>{
 const input=dailyBatch();
 const ledger=emptyForwardStudy();
 const date=sessions[0],after=closeStamp(sessions[1],'12');
 for(const variant of [
  {...input,asOf:closeStamp(date,'04')},
  {...input,asOf:after},
  {...input,asOf:closeStamp(date,'08')},
  {...input,market:{...input.market,dataKind:'synthetic'}},
  {...input,status:{...input.status,generatedAt:closeStamp(date,'13')}},
  {...input,calendar:{...calendar,version:'other-calendar'}},
  {...input,opportunities:{...input.opportunities,marketGeneratedAt:closeStamp(date,'08')}},
  {...input,opportunities:{...input.opportunities,generatedAt:closeStamp(date,'13')}},
  {...input,status:{...input.status,coverage:{fallback:true}}}
 ]){
  assert.equal(advanceForwardStudy(ledger,variant).ledger,ledger);
 }
 const newer=advanceForwardStudy(ledger,dailyBatch(2)).ledger;
 assert.equal(advanceForwardStudy(newer,input).registration.reason,'past_batch');
 assert.equal(advanceForwardStudy(newer,input).ledger,newer);
});

test('clocks only prices through the registered window, deducts both fees, and appends once',()=>{
 const first=advanceForwardStudy(emptyForwardStudy(),dailyBatch()).ledger;
 const early=advanceForwardStudy(first,withDetails(dailyBatch(4),4));
 assert.equal(early.ledger.outcomes.length,0);

 const mature=withDetails(dailyBatch(5),5,details=>{
  for(const detail of Object.values(details)){
   // Normalized history can have an adjustment anchor different from its raw basis.
   for(const row of detail.history){row.scaleFactor=0.99;for(const key of ['open','high','low','close'])row[key]*=0.99;}
  }
 });
 const run=advanceForwardStudy(first,mature);
 assert.equal(run.ledger.batches[0],first.batches[0]);
 assert.equal(run.ledger.outcomes.length,12);
 const result=run.ledger.outcomes.find(item=>item.group==='selected');
 assert.equal(result.state,'scored');
 assert.equal(result.date,sessions[0]);
 assert.equal(result.entryDate,sessions[1]);
 assert.equal(result.exitDate,sessions[5]);
 assert.equal(result.entryPrice,10);
 assert.equal(result.exitPrice,10.2);
 assert.ok(Math.abs(result.netReturn-(10.2*(1-FORWARD_SIDE_COST)/(10*(1+FORWARD_SIDE_COST))-1))<1e-10);
 assert.equal(run.resolution.waiting,60);
 mature.details[result.symbol].history.at(-1).close=99;
 assert.equal(advanceForwardStudy(run.ledger,mature).ledger,run.ledger);
});

test('reports gaps, unresolved price band, corporate actions and revisions without recording a return',()=>{
 const first=advanceForwardStudy(emptyForwardStudy(),dailyBatch()).ledger;
 const [eventSheet,lowVolume,uncertain,revision,unavailable,mismatched]=symbols;
 const input=withDetails(dailyBatch(5),5,details=>{
  details[eventSheet].data.corporateActions.push({date:sessions[3],type:'dividend'});
  details[lowVolume].history[3].volume=0;
  Object.assign(details[uncertain].history[1],{open:11,high:11.2});
  details[revision].history[0].close=10.02;
  delete details[unavailable];
  details[mismatched].generatedAt=closeStamp(sessions[5],'07');
 });
 const {ledger}=advanceForwardStudy(first,input);
 const bySymbol=new Map(ledger.outcomes.map(result=>[result.symbol,result]));
 assert.equal(bySymbol.get(eventSheet).state,'corporate_action');
 assert.equal(bySymbol.get(lowVolume).state,'missing');
 assert.equal(bySymbol.get(uncertain).state,'unverified_limits');
 assert.equal(bySymbol.get(revision).state,'unverified_basis');
 assert.equal(bySymbol.get(unavailable).state,'missing');
 assert.equal(bySymbol.get(mismatched).state,'missing');
 for(const symbol of symbols.slice(0,6))assert.equal(bySymbol.get(symbol).netReturn,null);
});

test('keeps long-period coverage separate when current company evidence is unavailable',()=>{
 const {ledger}=advanceForwardStudy(emptyForwardStudy(),dailyBatch(0,{longDataCurrent:false}));
 const [short,medium,long]=ledger.batches[0].periods;
 assert.equal(short.selected.length,6);
 assert.equal(medium.selected.length,6);
 assert.equal(long.selected.length,0);
 assert.equal(long.eligible,0);
 assert.equal(long.holdSessions,FORWARD_WINDOWS.long);
});
