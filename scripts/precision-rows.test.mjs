import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmsPriorFormation, previousFormation } from './precision-rows.mjs';
import { outcome } from './horizon-score-audit.mjs';

const priorDate = '2024-06-03', currentDate = '2024-06-04';
const previous = { date: priorDate, breakout: 110, invalidation: 98 };
const stock = {
  dataThrough: currentDate, levels: { breakout: 120, invalidation: 105 }, data: { corporateActions: [] },
  history: [...Array.from({ length: 20 }, () => ({ volume: 100 })), { date: currentDate, close: 111, volume: 150 }],
};
test('today confirms the prior locked price, with volume from before today as the denominator', () => {
  assert.equal(confirmsPriorFormation(stock, previous, priorDate), true);
  assert.equal(confirmsPriorFormation(stock, { ...previous, date: '2024-05-31' }, priorDate), false);
  assert.equal(confirmsPriorFormation({ ...stock, data: { corporateActions: [{ type: 'dividends', date: currentDate }] } }, previous, priorDate), false);
  const recent = structuredClone(stock); recent.history.at(-1).volume = 149;
  assert.equal(confirmsPriorFormation(recent, previous, priorDate), false);
  recent.history.at(-1).volume = 150; recent.history[0].volume = null;
  assert.equal(confirmsPriorFormation(recent, previous, priorDate), false);
});
test('formation requires four supporting conditions, never the current breakout bar', () => {
  const priorStock = { dataThrough: priorDate, levels: { breakout: 110, invalidation: 98 } };
  const features = ['volumeDry', 'compression', 'lowHeld', 'nearBreakout'].map(id => ({ id, points: 10 }));
  const score = { state: 'ok', reviewCandidate: true, components: features };
  assert.deepEqual(previousFormation(priorStock, score), previous);
  features[0].points = 0;
  assert.equal(previousFormation(priorStock, score), null);
});
test('unknown lows do not become zero in the tracked downside proxy', () => {
  const bars = Array.from({ length: 12 }, (_, i) => ({ date: '2024-06-' + String(i + 1).padStart(2, '0'),
    open: 100, close: 101, high: 102, low: 99, volume: 1000, adjustmentFactor: 1 }));
  const asset = { bars, actions: [] };
  bars[2].low = 95;
  assert.ok(Math.abs(outcome(asset, 0, 5, asset, { recordAdverse: true }).adverse - (-.05)) < 1e-10);
  bars[2] = null;
  assert.equal(outcome(asset, 0, 5, asset, { recordAdverse: true }).adverse, null);
});
