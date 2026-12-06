import test from 'node:test';
import assert from 'node:assert/strict';
import {nextLocalJob} from './local-schedule.js';

const calendar = {source:'synthetic schedule fixture', validFrom:'2026-12-01', validThrough:'2026-12-31',
  sessions:['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-07']};
const check = (stamp, extra = {}) => nextLocalJob({calendar, now:new Date(stamp), ...extra});

test('daily acquisition waits until China 15:10 and a startup catches up the previous completed session', () => {
  assert.equal(check('2026-12-03T07:09:00Z').mode, 'news');
  assert.deepEqual(check('2026-12-03T07:10:00Z'), {mode:'all', reason:'completed_daily_data_due', expected:'2026-12-03'});
  assert.equal(check('2026-12-03T00:00:00Z').mode, 'all');
  assert.equal(check('2026-12-03T00:00:00Z').expected, '2026-12-02');
  assert.equal(check('2026-12-04T23:59:00Z').mode, null, '07:59 in China remains outside the update window');
});

test('failed full updates wait 30 minutes and stop retrying after three attempts per China date', () => {
  const recent = {attemptsDate:'2026-12-03', attemptsToday:1, lastAttemptAt:'2026-12-03T07:20:00Z', state:'failed'};
  assert.equal(check('2026-12-03T07:49:00Z', {refreshStatus:recent}).mode, 'news');
  assert.equal(check('2026-12-03T07:50:00Z', {refreshStatus:recent}).mode, 'all');
  assert.equal(check('2026-12-03T09:00:00Z', {refreshStatus:{...recent,attemptsToday:3}}).mode, 'news');
  assert.equal(check('2026-12-04T00:00:00Z', {refreshStatus:{...recent,attemptsToday:3}}).mode, 'all');
});

test('current data skips expensive acquisitions but partial pipeline completion can retry', () => {
  const marketStatus = {state:'partial', dataThrough:'2026-12-03'};
  const refreshStatus = {state:'ok', dataThrough:'2026-12-03', lastAttemptAt:'2026-12-03T07:20:00Z'};
  const news = {generatedAt:'2026-12-03T07:59:00Z'};
  assert.equal(check('2026-12-03T08:00:00Z', {marketStatus, refreshStatus, news}).mode, null);
  assert.equal(check('2026-12-03T08:00:00Z', {marketStatus, refreshStatus:{...refreshStatus,state:'partial'}, news}).mode, 'all');
});

test('news checks are throttled independently and future timestamps cannot trigger retry loops', () => {
  const marketStatus = {state:'ok',dataThrough:'2026-12-03'};
  const recent = {marketStatus,newsStatus:{lastAttemptAt:'2026-12-03T08:00:00Z'}};
  assert.equal(check('2026-12-03T08:04:59Z', recent).mode, null);
  assert.equal(check('2026-12-03T08:05:00Z', recent).mode, 'news');
  const future = {marketStatus,newsStatus:{lastAttemptAt:'2026-12-03T10:00:00Z'},refreshStatus:{lastAttemptAt:'2026-12-03T10:00:00Z'}};
  assert.equal(check('2026-12-03T09:00:00Z', future).mode, null);
});

test('unknown or expired calendars and China night hours never launch automatic acquisitions', () => {
  assert.equal(check('2026-12-03T15:00:00Z').mode, null);
  assert.equal(check('2027-01-04T08:00:00Z').reason, 'calendar_unverified');
  assert.equal(check('2026-12-03T08:00:00Z', {calendar:null}).reason, 'calendar_unverified');
});
