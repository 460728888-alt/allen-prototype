import assert from 'node:assert/strict';
import test from 'node:test';
import {stockChartWindow, zoomStockChartWindow} from './chart-viewport.js';

test('chart windows are bounded by actual available candles', () => {
  assert.deepEqual(stockChartWindow(260, 60), {start:200,end:260});
  assert.deepEqual(stockChartWindow(260, 60, -8), {start:0,end:60});
  assert.deepEqual(stockChartWindow(260, 60, 245), {start:200,end:260});
  assert.deepEqual(stockChartWindow(260, Infinity), {start:0,end:260});
  assert.deepEqual(stockChartWindow(5, 2), {start:0,end:5});
  assert.deepEqual(stockChartWindow(0, 60), {start:0,end:0});
});

test('anchored chart zoom preserves the candle under the pinch midpoint', () => {
  const original = {start:100,end:160};
  assert.deepEqual(zoomStockChartWindow(260, original, 30, .5), {start:115,end:145});
  assert.deepEqual(zoomStockChartWindow(260, original, 30, .5, .75), {start:108,end:138});
  assert.deepEqual(zoomStockChartWindow(260, {start:200,end:260}, 30, 1), {start:230,end:260});
  assert.deepEqual(zoomStockChartWindow(260, {start:0,end:8}, 2), {start:0,end:8});
});
