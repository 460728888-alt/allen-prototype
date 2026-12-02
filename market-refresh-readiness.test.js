import test from 'node:test';
import assert from 'node:assert/strict';
import { HORIZONS, OPPORTUNITY_VERSION } from './opportunity-index.js';
import { marketRefreshReadiness } from './scripts/market-refresh-readiness.mjs';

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
    calendar, officialCalendar: structuredClone(calendar),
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

test('retries can skip a coherent batch with verified evaluations and zero candidates', () => {
  const files = fixture();
  const before = JSON.stringify(files);
  assert.deepEqual(marketRefreshReadiness(files, now), {needed:false, reason:'complete_current_batch', expected:day});
  assert.equal(JSON.stringify(files), before);
});

test('missing official session, stale date, or an incoherent or failed price batch requires retry', () => {
  let files = fixture();
  files.officialCalendar = null;
  assert.equal(marketRefreshReadiness(files, now).reason, 'calendar_unverified');
  files = fixture();
  files.market.dataThrough = '2026-12-01';
  assert.equal(marketRefreshReadiness(files, now).reason, 'price_date_not_current');
  files = fixture();
  files.market.generatedAt = '2026-12-02T07:21:00.000Z';
  assert.equal(marketRefreshReadiness(files, now).reason, 'price_batch_not_ready');
  files = fixture();
  files.status.state = 'failed';
  assert.equal(marketRefreshReadiness(files, now).reason, 'price_batch_not_ready');
});

test('a current market batch cannot bypass mismatched research or scores', () => {
  let files = fixture();
  files.researchStatus.preservedPrevious = true;
  assert.equal(marketRefreshReadiness(files, now).reason, 'research_batch_not_ready');
  files = fixture();
  files.opportunities.marketGeneratedAt = '2026-12-02T07:21:00.000Z';
  assert.equal(marketRefreshReadiness(files, now).reason, 'periods_not_ready');
  files = fixture();
  delete files.opportunities.items[0].research.periods.long;
  assert.equal(marketRefreshReadiness(files, now).reason, 'periods_not_ready');
});

test('the same independent quote checks as the homepage can rule out a skip', () => {
  const files = fixture();
  files.opportunities.dailyPriceCheck = {
    schema:1, source:'Tencent', marketGeneratedAt:at, priceDataThrough:day,
    checkedAt:'2026-12-02T07:21:00.000Z',
    rows:{[symbol]:{state:'mismatch', fields:['open'], date:day}}
  };
  assert.equal(marketRefreshReadiness(files, now).reason, 'price_batch_not_ready');
});
