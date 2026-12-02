import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCandidatePriceAudit, carryCandidatePriceAudit} from './candidate-price-review.js';

const date='2026-12-01', generatedAt='2026-12-01T07:35:17.868Z', checkedAt='2026-12-01T09:00:00.000Z';
const now=new Date('2026-12-01T09:03:00.000Z');
const stock=symbol=>({symbol,dataThrough:date,generatedAt,data:{state:'ok',complete:true},observation:true,levels:{breakout:5}});
const stocks=['600036.SS','600519.SS','600030.SS','601318.SS'].map(stock);
const status={state:'ok',generatedAt,dataThrough:date,coverage:{usable:4,insufficient:0,observations:4},failures:[]};
const market={generatedAt,dataThrough:date,stocks};
const index={state:'ok',marketGeneratedAt:generatedAt,priceDataThrough:date,dailyPriceCheck:{
 schema:1,source:'Tencent',marketGeneratedAt:generatedAt,priceDataThrough:date,checkedAt,
 rows:{'600036.SS':{state:'mismatch',fields:['open','close'],date},'600519.SS':{state:'match',fields:[],date},
  '600030.SS':{state:'request_failed',fields:[],date}}
}};

test('a same-batch disagreement pauses scores and detail without treating a failed check as a disagreement',()=>{
 const result=applyCandidatePriceAudit(status,market,index,now);
 assert.deepEqual(result.audit,{date,checkedAt,match:1,mismatch:1,request_failed:1,unverified:0,sampled:3});
 assert.equal(result.status.coverage.usable,3);
 assert.equal(result.status.coverage.insufficient,1);
 assert.equal(result.status.state,'partial');
 assert.equal(result.status.failures[0].symbol,'600036.SS');
 assert.equal(result.market.stocks[0].data.state,'insufficient');
 assert.equal(result.market.stocks[0].levels,null);
 assert.equal(result.market.stocks[1].priceAudit.state,'match');
 assert.equal(result.market.stocks[2].data.state,'ok');
 assert.equal(result.market.stocks[3],stocks[3]);
 assert.equal(stocks[0].data.state,'ok');
 const raw={...stocks[0],history:[{date}]};
 const detail=carryCandidatePriceAudit(result.market.stocks[0],raw);
 assert.equal(detail.data.sourceIntegrity.state,'quarantined');
 assert.equal(detail.history,raw.history);
 const earlier={...raw,generatedAt:'2026-11-30T06:00:00Z'};
 assert.equal(carryCandidatePriceAudit(result.market.stocks[0],earlier),earlier);
});

test('a stale, mixed or unverifiable report cannot give a current quote a badge or halt',()=>{
 const unchanged={status,market,audit:null};
 assert.deepEqual(applyCandidatePriceAudit(status,market,{...index,marketGeneratedAt:'older'},now),unchanged);
 assert.deepEqual(applyCandidatePriceAudit(status,market,index,new Date('2026-12-01T08:00:00Z')),unchanged);
 const invalid={...index,dailyPriceCheck:{...index.dailyPriceCheck,rows:{
  '600036.SS':{state:'mismatch',fields:['not_a_price'],date},'600519.SS':{state:'match',date:'2026-11-30'}
 }}};
 assert.deepEqual(applyCandidatePriceAudit(status,market,invalid,now),unchanged);
});
