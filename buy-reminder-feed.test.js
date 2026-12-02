import test from 'node:test';
import assert from 'node:assert/strict';
import { HORIZONS, OPPORTUNITY_VERSION } from './opportunity-index.js';
import { buildBuyReminderFeed, currentBuyConfirmations, isCurrentReminderFeed, validBuyReminderFeed } from './buy-reminder-feed.js';

const day = '2026-12-02', at = '2026-12-02T07:20:00.000Z';
const now = new Date('2026-12-02T07:35:00.000Z');
const symbol = '600001.SS';

function fixture() {
  const calendar = { source: 'synthetic', validFrom: '2026-12-01', validThrough: '2026-12-07',
    sessions: ['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-07'] };
  const periods = Object.fromEntries(Object.keys(HORIZONS).map(id => [id, {
    score: 60, reviewCandidate: false, state: 'ok', reportDate: '2026-09-30',
    requiredBars: HORIZONS[id].bars, availableBars: 260,
    components: [{id: 'synthetic', points: 60, max: 100}]
  }]));
  return {
    calendar, now,
    assessment:{canJudge:true, state:'partial', dataThrough:day, expectedThrough:day, coverage:{usable:1}},
    status: {schema: 1, state:'partial', expectedThrough: day, dataThrough: day, generatedAt: at, coverage:{usable:1}},
    market: {schema: 1, dataThrough: day, generatedAt: at, stocks:[{
      symbol, name:'合成股票', generatedAt: at, dataThrough: day, price: 10, data:{state:'ok', complete:true}
    }]},
    researchStatus: {schema: 1, state:'partial', priceDataThrough: day, generatedAt: at},
    researchIndex: {schema: 1, priceDataThrough: day, generatedAt: at},
    opportunities: {
      schema:1, state:'partial', version:OPPORTUNITY_VERSION, scoreVersion:'horizon-research-1',
      kind:'unvalidated_research_score', generatedAt:at, marketGeneratedAt:at, researchGeneratedAt:at,
      priceDataThrough:day, probabilitiesEnabled:false, qualified:null, formalStrategyChanged:false,
      items:[{symbol, research:{periods}}]
    }
  };
}

test('real generation uses the exact input batches, retains the ledger, and the same retry does not edit history', () => {
  const sources = fixture();
  const result = buildBuyReminderFeed(null, sources);
  assert.ok(validBuyReminderFeed(result));
  assert.ok(isCurrentReminderFeed(result, sources));
  assert.deepEqual(result.current, []);
  assert.equal(result.dataThrough, day);
  assert.equal(result.marketGeneratedAt, sources.market.generatedAt);
  assert.equal(result.scoreGeneratedAt, sources.opportunities.generatedAt);
  assert.equal(result.generatedAt, now.toISOString());
  assert.equal(buildBuyReminderFeed(result, {...sources, now:new Date(now.getTime() + 1000)}), result);
});

test('failed or out-of-sync sources hide current alerts and preserve the original public file', () => {
  const sources = fixture(), old = buildBuyReminderFeed(null, sources);
  const frozen = JSON.stringify(old);
  for (const patch of [
    {status:{...sources.status, state:'failed'}},
    {assessment:{...sources.assessment, canJudge:false}},
    {market:{...sources.market, dataThrough:'2026-12-01'}},
    {opportunities:{...sources.opportunities, marketGeneratedAt:'2026-12-01T07:20:00.000Z'}},
    {opportunities:{...sources.opportunities, qualified:true}},
  ]) {
    const changed = {...sources, ...patch};
    assert.equal(isCurrentReminderFeed(old, changed), false);
    assert.throws(() => buildBuyReminderFeed(old, changed));
    assert.equal(JSON.stringify(old), frozen);
  }
  assert.equal(isCurrentReminderFeed(old, {...sources, now:new Date(at)}), false);
});

test('a same-day corrected score batch can be republished, older inputs cannot rewind an archive', () => {
  const sources = fixture(), old = buildBuyReminderFeed(null, sources);
  const later = {...sources, opportunities:{...sources.opportunities, generatedAt:'2026-12-02T07:34:00.000Z'},
    now:new Date('2026-12-02T07:36:00Z')};
  assert.equal(isCurrentReminderFeed(old, later), false);
  const updated = buildBuyReminderFeed(old, later);
  assert.ok(isCurrentReminderFeed(updated, later));
  assert.equal(updated.scoreGeneratedAt, later.opportunities.generatedAt);
  assert.deepEqual(updated.ledger.records, old.ledger.records);
  assert.throws(() => buildBuyReminderFeed(updated, sources));
});

test('invalid on-disk history is preserved, a supplied alert cannot bypass source evidence', () => {
  const sources = fixture(), feed = buildBuyReminderFeed(null, sources);
  for (const corrupt of [
    {...feed, current:[{id:'forged'}]}, {...feed, state:'unavailable'},
    {...feed, generatedAt: '2026-12-01T01:00:00Z'},
    {...feed, ledger:{version:1,records:[{}]}},
    {...feed, version:'edited'}
  ]) {
    assert.equal(validBuyReminderFeed(corrupt), false);
    assert.throws(() => buildBuyReminderFeed(corrupt, sources));
  }
});

test('an earlier confirmation under same-day review cannot be sent again as a current alert', () => {
  const item = {id:symbol + '@2026-11-27', name:'合成股票', symbol, breakout:10, invalidation:9,
    confirmationDate:day, lastCheckedDate:day, state:'confirmed', pendingDate:null};
  assert.equal(currentBuyConfirmations({records:[item]}, day).length, 1);
  assert.deepEqual(currentBuyConfirmations({records:[{...item, pendingDate:day}]}, day), []);
});

test('a plausible record from a future collection cannot appear in an earlier public batch', () => {
  const sources = fixture(), feed = buildBuyReminderFeed(null, sources);
  const rec = {id:symbol + '@' + day, name:'合成股票', symbol, triggerDate:day, breakout:10,
    invalidation:9, triggerClose:10, triggerVolume:200, priorAverageVolume:100, state:'tracking',
    pendingDate:null, firstSeenAt:now.toISOString(), marketGeneratedAt:at, scoreVersion:'horizon-research-1',
    lastCheckedDate:day, heldDays:0, checks:[], confirmationDate:null, confirmedAt:null, endReason:null};
  assert.ok(validBuyReminderFeed({...feed, ledger:{version:1,records:[rec]}}));
  for (const patch of [
    {lastCheckedDate:'2026-12-03'}, {pendingDate:'2026-12-03'},
    {firstSeenAt:'2026-12-03T08:00:00Z'}, {marketGeneratedAt:'2026-12-02T07:27:00Z'}
  ]) {
    assert.equal(validBuyReminderFeed({...feed, ledger:{version:1,records:[{...rec,...patch}]}}), false);
  }
});
