import test from 'node:test';
import assert from 'node:assert/strict';
import {createStockDetailReader, latestResearchSnapshot} from './archive-state.js';

const symbol = '600036.SS';
const detailPath = 'data/stocks/600036.SS.json';
function quote(dataThrough, generatedAt) {
  return {symbol, detailPath, dataThrough, generatedAt};
}

test('later results choose the latest data date after an older observation is merged', () => {
  const original = quote('2026-11-26');
  const newer = quote('2026-11-30');
  const older = quote('2026-11-27');
  const events = [
    {at: '2026-11-30T08:00:00Z', dataThrough: newer.dataThrough, snapshot: newer},
    {at: '2026-12-01T08:00:00Z', dataThrough: older.dataThrough, snapshot: older},
    {at: '2026-12-01T08:01:00Z', dataThrough: '2026-12-01', snapshot: {...newer, dataThrough: '2026-12-02'}},
  ];
  const record = {symbol, dataThrough: original.dataThrough, original, events};
  assert.equal(latestResearchSnapshot(record), newer);
  assert.deepEqual(record.events.map(event => event.dataThrough), ['2026-11-30', '2026-11-27', '2026-12-01']);
  assert.equal(latestResearchSnapshot({...record, events: []}), original);
});

test('same-day snapshots use the time the evidence was saved', () => {
  const original = quote('2026-11-26');
  const early = {...quote('2026-11-30'), price: 10};
  const late = {...quote('2026-11-30'), price: 11};
  const events = [
    {at: '2026-11-30T10:00:00Z', snapshot: late},
    {at: '2026-11-30T09:00:00Z', snapshot: early},
  ];
  assert.equal(latestResearchSnapshot({symbol, dataThrough: original.dataThrough, original, events}), late);
});

test('an old in-flight request cannot fill a refreshed cache for the same publication', async () => {
  const stock = quote('2026-11-30', '2026-11-30T08:00:00Z');
  let finishOld;
  const oldResponse = new Promise(resolve => {finishOld = resolve;});
  let requests = 0;
  const reader = createStockDetailReader(() => ++requests === 1 ? oldResponse : Promise.resolve(stock));
  const beforeRefresh = reader.read(stock);
  reader.clear();
  finishOld(stock);
  await beforeRefresh;
  await reader.read(stock);
  await reader.read(stock);
  assert.equal(requests, 2);
});

test('the date and publication version are verified even after another snapshot is cached', async () => {
  const oldStock = quote('2026-11-30', '2026-11-30T08:00:00Z');
  const correctedStock = quote('2026-11-30', '2026-11-30T09:00:00Z');
  const newerStock = quote('2026-12-01', '2026-12-01T08:00:00Z');
  const reader = createStockDetailReader(async () => oldStock);
  await reader.read(oldStock);
  await assert.rejects(reader.read(correctedStock), /个股与列表快照不一致/);
  await assert.rejects(reader.read(newerStock), /个股与列表快照不一致/);
});
