import assert from 'node:assert/strict';
import fs from 'node:fs';
import {cleanOfficialFiling} from '../official-filing.js';
import {validMinute} from '../intraday-engine.js';

const read = file => JSON.parse(fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
const validSymbol = symbol => /^\d{6}\.(SS|SZ)$/.test(symbol);
const market = read('data/market.json');
const status = read('data/status.json');
const calendar = read('data/calendar.json');
const opportunities = read('data/opportunities.json');
const researchStatus = read('data/research-status.json');
const researchIndex = read('data/research-index.json');
const replay = read('data/intraday-replay.json');

for (const value of [market, status, opportunities, researchStatus, researchIndex, replay]) {
  assert.equal(value.schema, 1);
}
const stocks = new Map(market.stocks.map(stock => [stock.symbol, stock]));
assert.equal(stocks.size, market.stocks.length, 'Duplicate market symbols');
let usable = 0;
for (const [symbol, stock] of stocks) {
  const detailPath = 'data/stocks/' + symbol + '.json';
  assert.ok(validSymbol(symbol), 'Invalid market symbol ' + symbol);
  assert.equal(stock.detailPath, detailPath, 'Unexpected stock path ' + symbol);
  const detail = read(detailPath);
  for (const field of ['symbol', 'dataThrough', 'generatedAt', 'levels', 'qualified', 'probability']) {
    assert.deepEqual(detail[field], stock[field], 'Detail and market differ: ' + symbol + ' ' + field);
  }
  assert.equal(detail.generatedAt, market.generatedAt, 'Mismatched detail batch ' + symbol);
  assert.equal(stock.qualified, null);
  assert.equal(stock.probability, null);
  if (stock.data.state === 'ok') {
    usable++;
    assert.equal(detail.history.at(-1).date, stock.dataThrough, 'Missing final daily candle ' + symbol);
    assert.equal(stock.dataThrough, market.dataThrough, 'Usable daily candle from another session ' + symbol);
    assert.ok(calendar.sessions.includes(stock.dataThrough), 'Usable quote dated outside calendar ' + symbol);
  }
}
assert.equal(usable, market.stocks.filter(stock => stock.data.state === 'ok').length);
if (['ok', 'partial'].includes(status.state)) {
  const {requested, returned, usable: covered, failed, stale, insufficient, notRequested, poolSize} = status.coverage;
  assert.equal(status.generatedAt, market.generatedAt);
  assert.equal(status.dataThrough, market.dataThrough);
  assert.equal(returned, stocks.size);
  assert.equal(returned + failed, requested);
  assert.equal(covered + stale + insufficient, returned);
  assert.equal(requested + notRequested, poolSize);
  assert.equal(covered, usable);
  assert.equal(status.failures.length, failed + stale + insufficient);
}

assert.equal(opportunities.probabilitiesEnabled, false);
assert.equal(opportunities.qualified, null);
if (['ok', 'partial'].includes(opportunities.state)) {
  assert.equal(opportunities.marketGeneratedAt, market.generatedAt);
  assert.equal(opportunities.priceDataThrough, market.dataThrough);
  assert.equal(new Set(opportunities.items.map(item => item.symbol)).size, opportunities.items.length);
  for (const item of opportunities.items) {
    assert.equal(stocks.get(item.symbol)?.data.state, 'ok', 'Score without usable daily data: ' + item.symbol);
  }
}

if (['ok', 'partial'].includes(researchStatus.state) && !researchStatus.preservedPrevious) {
  assert.equal(researchStatus.generatedAt, researchIndex.generatedAt);
  assert.equal(researchStatus.priceDataThrough, researchIndex.priceDataThrough);
}
const bundles = new Map();
for (const [symbol, entry] of Object.entries(researchIndex.symbols)) {
  assert.ok(validSymbol(symbol), 'Invalid research symbol ' + symbol);
  assert.equal(entry.path, 'data/research/' + symbol + '.json');
  const bundle = read(entry.path);
  assert.equal(bundle.symbol, symbol);
  assert.equal(bundle.bundleId, entry.bundleId);
  bundles.set(symbol, bundle);
}
let filings = 0;
if (!researchStatus.preservedPrevious) {
  for (const evidence of researchStatus.coverage?.officialFilings?.matchedReports || []) {
    const bundle = bundles.get(evidence.symbol);
    const report = bundle?.financial?.reports?.find(r => r.reportDate === evidence.reportDate);
    const filing = cleanOfficialFiling(report?.officialFiling, {report, symbol: evidence.symbol, cutoff: Date.parse(bundle?.asOf)});
    assert.equal(filing?.id, evidence.id, 'Published filing evidence mismatch ' + evidence.symbol + ' ' + evidence.reportDate);
    filings++;
  }
}

assert.equal(replay.mode, 'historical_replay');
let minuteBars = 0;
for (const {symbol, bars} of replay.rows) {
  assert.ok(validSymbol(symbol), 'Invalid replay symbol ' + symbol);
  assert.ok(bars.every(validMinute), 'Invalid replay candle ' + symbol);
  assert.ok(bars.every((bar, index) => !index || bar.end > bars[index - 1].end), 'Minute candles out of order ' + symbol);
  minuteBars += bars.length;
}
console.log('FULL_DEBUG_DATA=' + JSON.stringify({
  market: {state: status.state, cutoff: market.dataThrough, quoted: stocks.size, usable, failures: status.failures.length},
  scores: {state: opportunities.state, symbols: opportunities.items.length},
  research: {state: researchStatus.state, bundles: bundles.size, verifiedFilingLinks: filings},
  replay: {symbols: replay.rows.length, minuteBars},
  calendarValidThrough: calendar.validThrough
}));
