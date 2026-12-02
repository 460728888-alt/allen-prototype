import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregateChartCandles} from './chart-periods.js';

const bar = (date, open, high, low, close, volume, extra = {}) =>
  ({date, open, high, low, close, volume, ...extra});

test('Monday-based weeks keep real open, high, low, close and volume across year rollover', () => {
  const sessions = ['2025-12-24','2025-12-29','2025-12-30','2025-12-31','2026-01-05','2026-01-06','2026-01-12'];
  const rows = [
    bar('2026-01-05', 15, 17, 13, 16, 30),
    bar('2025-12-31', 14, 16, 10, 12, 15),
    bar('2025-12-29', 10, 13, 9, 11, 0),
    bar('2025-12-30', 11, 19, 11, 17, 7)
  ];
  const [yearEnd, current] = aggregateChartCandles(rows, 'weekly', sessions);
  assert.deepEqual(yearEnd, {
    date:'2025-12-31', periodFrom:'2025-12-29', periodThrough:'2025-12-31',
    partialPeriod:false, missingSession:false, complete:true, open:10, high:19, low:9, close:12, volume:22
  });
  assert.equal(current.date, '2026-01-05');
  assert.equal(current.partialPeriod, true);
  assert.equal(current.complete, false);
  assert.equal(current.close, 16);
});

test('monthly grouping does not aggregate a supplied unfinished daily bar or upcoming sessions', () => {
  const sessions = ['2026-10-30','2026-11-02','2026-11-30','2026-12-01','2026-12-02','2026-12-03','2027-01-04'];
  const candles = aggregateChartCandles([
    bar('2026-11-02', 9, 12, 8, 10, 0), bar('2026-11-30',10,14,7,11,0),
    bar('2026-12-01',11,15,10,13,null),
    bar('2026-12-02',13,99,10,97,900,{complete:false})
  ], 'monthly', sessions);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].complete, true);
  assert.equal(candles[0].volume, 0);
  assert.equal(candles[1].date, '2026-12-01');
  assert.equal(candles[1].high, 15);
  assert.equal(candles[1].volume, null);
  assert.equal(candles[1].partialPeriod, true);
});

test('absent whole periods and explicit bad OHLC create gaps rather than a quote with fabricated prices', () => {
  const sessions = ['2026-10-28','2026-11-02','2026-11-09','2026-11-10','2026-11-16','2026-11-17','2026-11-23'];
  const candles = aggregateChartCandles([
    bar('2026-11-02',8,11,7,10,5),
    bar('2026-11-16',10,11,9,10,5,{missingSession:true}),
    bar('2026-11-17',10,9,8,11,4)
  ], 'weekly', sessions);
  assert.deepEqual(candles.map(item => item.date), ['2026-11-02','2026-11-10','2026-11-17']);
  assert.equal(candles[0].close, 10);
  for (const gap of candles.slice(1)) {
    assert.equal(gap.missingSession, true);
    assert.equal(gap.close, null);
    assert.equal(gap.volume, null);
  }
});

test('truncated history remains partial and duplicate dates never reuse an arbitrary quote', () => {
  const sessions = ['2026-11-27','2026-11-30','2026-12-01','2026-12-07'];
  const newest = bar('2026-12-01',10,12,8,11,6);
  const [edge] = aggregateChartCandles([newest], 'weekly', sessions);
  assert.equal(edge.periodFrom, '2026-12-01');
  assert.equal(edge.partialPeriod, true);
  assert.equal(edge.close, 11);
  const [duplicate] = aggregateChartCandles([newest, {...newest, close:12}], 'weekly', sessions);
  assert.equal(duplicate.missingSession, true);
  assert.equal(duplicate.close, null);
  assert.equal(aggregateChartCandles([newest], 'monthly')[0].partialPeriod, true);
});
