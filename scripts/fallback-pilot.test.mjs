import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSinaFactors, parseRawRows, pairRawBars, compareWindows } from './fallback-pilot.mjs';

const days = ['2026-11-27', '2026-11-30', '2026-12-01'];
const context = { from: days[0], through: days.at(-1), dates: days };
const bar = { open: 8, close: 9, low: 7, high: 10, volume: 10000, amount: 90000 };

test('only explicit matching-provider JSON, with positive stock factors, is accepted', () => {
  const valid = 'var sz000001qfq={"data":[{"d":"2026-12-01","f":"1"},{"d":"1900-01-01","f":"1.1"}]}; /* ignored */';
  assert.deepEqual(parseSinaFactors(valid, 'sz000001'), [['1900-01-01', 1.1], ['2026-12-01', 1]]);
  assert.throws(() => parseSinaFactors(valid, 'sh600519'), /wrapper/);
  assert.throws(() => parseSinaFactors(valid.replace('"1.1"', '"0"'), 'sz000001'), /factor/);
  assert.throws(() => parseSinaFactors(valid.replace('"1.1"', '"1.1","s":2'), 'sz000001'), /factor/);
});
test('checks official trading days, keeps data gaps, and treats missing amounts or volumes as unknown', () => {
  const data = [['2026-11-27', '8', '9', '10', '7', '100', '90000']];
  const parsed = parseRawRows(data, { ...context, lotsToShares: 100 }, 'eastmoney');
  assert.equal(parsed.get(days[0]).volume, 10000);
  assert.equal(parsed.has(days[1]), false);
  assert.throws(() => parseRawRows([...data, data[0]], { ...context, lotsToShares: 100 }, 'eastmoney'), /duplicate/);
  assert.equal(pairRawBars(bar, bar), null);
  assert.equal(pairRawBars({ ...bar, volume: null }, bar), 'quantity_or_amount_missing');
  assert.equal(pairRawBars(bar, { ...bar, amount: 900 }), 'amount_volume_units_unverified');
  assert.equal(pairRawBars({ ...bar, open: 9 }, bar), 'raw_price_disagreement');
  assert.equal(pairRawBars({ ...bar, volume: 100 }, bar), 'normalized_volume_disagreement');
});
test('anchors inverse Sina factor and blocks unexplained factor jumps; cannot fill a missing day', () => {
  const tencent = new Map(days.map(d => [d, { ...bar, date: d }]));
  const eastmoney = new Map(tencent);
  const values = new Map(days.map((date, i) => [date, { close: 9, factor: i === 0 ? 1 / 1.1 : 1 }]));
  const sina = [['1900-01-01', 1.1], ['2026-11-30', 1]];
  const yahoo = { values, actionDays: new Set(['2026-11-30']) };
  assert.equal(compareWindows({ context, tencent, eastmoney, yahoo, sina }).matchingActionSessions, 3);
  assert.equal(compareWindows({ context, tencent, eastmoney, yahoo: { values, actionDays: new Set() }, sina }).matchingActionSessions, 1);
  assert.equal(compareWindows({ context, tencent, eastmoney, yahoo, sina: [] }).factorSessions, 0);
  eastmoney.delete(days[1]);
  assert.equal(compareWindows({ context, tencent, eastmoney, yahoo, sina }).rawSessions, 1);
});


test('provider surplus dates are discarded explicitly before any requested-window calculation', () => {
  const identity = [8, 9, 10, 7, 100, 90000];
  const rows = [['2026-11-26', ...identity], [days[0], ...identity], ['2026-12-02', ...identity]];
  const tx = parseRawRows(rows, { ...context, lotsToShares: 100 }, 'tencent');
  assert.deepEqual([...tx.keys()], [days[0]]);
  assert.deepEqual(tx.excludedProviderRows, { before: 1, after: 1 });
  assert.throws(() => parseRawRows(rows, { ...context, lotsToShares: 100 }, 'eastmoney'), /requested_daily_window/);
  assert.throws(() => parseRawRows([[days[0], ...identity], ['2026-11-29', ...identity]],
    { ...context, lotsToShares: 100 }, 'tencent'), /unexpected_or_duplicate_daily_date/);
});


test('Tencent and factor diagnostics do not imply that another quote source passed', () => {
  const tencent = new Map(days.map(d => [d, { ...bar, date: d }]));
  const yahoo = { values: new Map(days.map(date => [date, { close: 9, factor: 1 }])), actionDays: new Set() };
  const result = compareWindows({ context, tencent, eastmoney: null, yahoo, sina: [['1900-01-01', 1]] });
  assert.equal(result.tencentSessions, 3);
  assert.equal(result.adjustmentEvidenceSessions, 3);
  assert.equal(result.rawSessions, 0);
  assert.equal(result.factorSessions, 0);
  assert.equal(result.matchingActionSessions, 0);
});
