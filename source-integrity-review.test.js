import test from 'node:test';
import assert from 'node:assert/strict';
import {dailySourceReview,reviewPublishedQuotes,reviewQuote} from './source-integrity-review.js';

const {marketGeneratedAt:generatedAt,dataThrough} = dailySourceReview;
const stock = (symbol, state='ok') => ({symbol,generatedAt,dataThrough,data:{state,complete:state==='ok',reasons:[]},
 source:{provider:'Yahoo Finance / query1.finance.yahoo.com'},observation:state==='ok'});
const status = {state:'partial',generatedAt,dataThrough,coverage:{usable:2,insufficient:1,observations:2},
 failures:[{symbol:'300502.SZ',code:'invalid_ohlc'}],sourceFailures:[]};

test('independent source review pauses the audited cohort and reconciles coverage without rewriting raw data',()=>{
 const original = [stock('000993.SZ'),stock('600036.SS'),stock('300502.SZ','insufficient')];
 const market = {generatedAt,dataThrough,stocks:original};
 const result = reviewPublishedQuotes(status,market);
 assert.equal(result.status.coverage.usable,1);
 assert.equal(result.status.coverage.insufficient,2);
 assert.equal(result.status.coverage.observations,1);
 assert.equal(result.status.failures.length,2);
 assert.equal(result.status.failures.at(-1).symbol,'000993.SZ');
 assert.equal(result.market.stocks[0].data.sourceIntegrity.state,'quarantined');
 assert.equal(result.market.stocks[1],original[1]);
 assert.equal(result.market.stocks[2].data.sourceIntegrity.state,'quarantined');
 assert.equal(original[2].data.state,'insufficient');
 assert.equal(original[0].data.state,'ok');
 assert.equal(status.failures.length,1);
 assert.equal(reviewQuote(result.market.stocks[0]),result.market.stocks[0]);
});

test('recent dates, different batches, and independently supplied quotes keep their own quality state',()=>{
 const changed={...stock('000993.SZ'),generatedAt:'2026-12-01T08:00:00Z'};
 const independent={...stock('000993.SZ'),source:{provider:'Tencent'}};
 assert.equal(reviewQuote(changed),changed);
 assert.equal(reviewQuote(independent),independent);
 const market={generatedAt,dataThrough,stocks:[stock('000993.SZ')]};
 assert.equal(reviewPublishedQuotes({...status,generatedAt:changed.generatedAt},market).market,market);
 assert.equal(reviewPublishedQuotes({...status,state:'failed'},market).market,market);
});
