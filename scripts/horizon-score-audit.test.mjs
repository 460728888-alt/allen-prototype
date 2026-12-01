import assert from 'node:assert/strict';
import test from 'node:test';
import { asOfStock, outcome, pairedInterval, chooseTuning, prepareSeries } from './horizon-score-audit.mjs';

const bar = (date, overrides = {}) => ({ date, open: 100, close: 101, high: 102, low: 99,
  volume: 10000, adjustmentFactor: 1, ...overrides });
const dates = Array.from({ length: 140 }, (_, i) => new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10));
const asset = () => ({ symbol: '600001.SS', bars: dates.map(d => bar(d)), actions: [] });

test('decision uses complete bars only up to the as-of date and rebases all four price fields', () => {
  const x = asset();
  x.bars[118].adjustmentFactor = .9;
  x.bars[120] = bar(dates[120], { low: null });
  x.actions.push({ type: 'splits', date: dates[121] });
  const result = asOfStock(x, dates, 119);
  assert.equal(result.history.at(-1).date, dates[119]);
  assert.equal(result.history.at(-2).high, 102 * .9);
  assert.deepEqual(result.data.corporateActions, []);
  assert.equal(asOfStock(x, dates, 120), null);
  x.bars[118] = null;
  assert.equal(asOfStock(x, dates, 119), null);
});
test('entry lock skips, exit lock retries, and missing exit remains unresolved', () => {
  const x = asset(), benchmark = asset();
  x.bars[101] = bar(dates[101], { open: 111, high: 111, low: 109, close: 110 });
  assert.equal(outcome(x, 100, 5, benchmark).state, 'notEntered');
  x.bars[101] = bar(dates[101]);
  x.bars[105] = bar(dates[105], { open: 95, close: 94, low: 94, high: 96 });
  assert.deepEqual(outcome(x, 100, 5, benchmark), { state: 'completed', gross: .010000000000000009,
    delayed: true, indexGross: .010000000000000009 });
  x.bars.fill(null, 105, 111);
  assert.equal(outcome(x, 100, 5, benchmark).state, 'unresolved');
});
test('sealed history and historical duplicates fail closed', () => {
  const p = { universe: [{ symbol: '600001.SS' }], benchmark: '000001.SS', requestFrom: '2020-01-01', sealedTestFrom: '2026-01-01' };
  const entry = { symbol: '600001.SS', rows: [bar('2026-01-02')], actions: [] };
  assert.throws(() => prepareSeries([entry], dates, p), /Sealed/);
  const old = bar(dates[0]); entry.rows = [old, old];
  assert.throws(() => prepareSeries([entry], dates, p), /Duplicate/);
});
test('paired interval preserves missing outcomes and keeps comparisons on the same dates', () => {
  const a = dates.map((date, i) => ({ date, value: i < 10 ? null : .03 }));
  const b = dates.map(date => ({ date, value: .01 }));
  const r = pairedInterval(a, b, 15);
  assert.equal(r.pairedDates, 130);
  assert.ok(Math.abs(r.low - .02) < 1e-10);
  assert.ok(Math.abs(r.high - .02) < 1e-10);
  assert.throws(() => pairedInterval(a, b.toReversed(), 15), /Misaligned/);
});
test('tuning needs both earlier positive evidence and sufficient completed results', () => {
  const eligible = { completed: 120, signalDays: 50, selected: 120, unresolved: 0, fixedSlotMean: .02,
    vsCurrent: { mean: .01, low: .001 } };
  const current = { fixedSlotMean: .01 };
  const segment = m => ({ short5: { methods: { current, strictEvidence: m } } });
  assert.equal(chooseTuning(segment(eligible), segment(eligible), 'short5'), 'strictEvidence');
  assert.equal(chooseTuning(segment(eligible), segment({ ...eligible, vsCurrent: { mean: .01, low: -.005 } }), 'short5'), null);
});
