import assert from 'node:assert/strict';
import test from 'node:test';
import { loadMarketCalendar } from './lib/market-calendar.js';
import { buildOpportunityIndex } from './opportunity-index.js';
import { buildReminderNotices, noticeAfterAcquisition } from './scripts/build-reminder-notices.mjs';
import { markIssuerChecked, setUpConfirmedReminder } from './scripts/buy-reminder-browser-assertions.mjs';

const day = '2026-12-02', now = new Date(day + 'T16:30:00+08:00');
const symbol = '600036.SS';
function checkedInputs() {
  const calendar = loadMarketCalendar();
  const dates = calendar.sessions.filter(date => date <= day).slice(-260);
  const fixture = {
    list: [{ symbol, name: '合成样本', data: {state: 'ok', complete: true, historyStart: dates[0], corporateActions: []} }],
    market: {schema: 1}, status: {schema: 1, state: 'ok', coverage: {}}, researchBundles: {}, researchIndex: null
  };
  setUpConfirmedReminder(fixture, dates, calendar);
  const {market, status, buyReminders:feed} = fixture;
  const opportunities = buildOpportunityIndex({
    market, status, calendar, asOf: now.toISOString(), details: {[symbol]: market.stocks[0]}
  });
  const rawNews = markIssuerChecked({schema: 1, source: '巨潮资讯', events: []}, now.toISOString(), day);
  return {market, status, calendar, opportunities, feed, rawNews};
}

test('outside-site notices require the same dated market confirmation and issuer lookup as the page', () => {
  const data = checkedInputs();
  const result = buildReminderNotices(data, now);
  assert.equal(result.state, 'checked');
  assert.equal(result.ready.length, 1);
  assert.equal(result.ready[0].id, data.feed.current[0].id);
  assert.equal(result.ready[0].breakout, data.feed.current[0].breakout);
  assert.equal(result.ready[0].confirmationDate, day);
  assert.equal(result.validUntil, new Date(now.getTime() + 22 * 60000).toISOString());
  for (const variation of [
    {...data, feed:null}, {...data, status:{...data.status, state:'failed'}},
    {...data, feed:{...data.feed, scoreGeneratedAt:'2026-12-02T00:00:00Z'}},
    {...data, rawNews:{...data.rawNews, coverage:{priority:{}}}},
    {...data, rawNews:{...data.rawNews, generatedAt:'2026-12-02T07:00:00Z'}},
    {...data, rawNews:{...data.rawNews, state:'failed'}}
  ]) assert.deepEqual(buildReminderNotices(variation, now).ready, []);
});

test('notifications carry no candidate when registry evidence is missing', () => {
  const result = buildReminderNotices({}, now);
  assert.equal(result.state, 'unavailable');
  assert.equal(result.validUntil, null);
  assert.deepEqual(result.ready, []);
});

test('a failed collector can retain an unexpired Windows notice, with its original evidence times', () => {
  const original = checkedInputs();
  const prior = {...buildReminderNotices(original,now), producer:'allen-windows'};
  const failed = {...original, rawNews:{...original.rawNews, state:'failed', events:[], firstSeenHistory:[],
    markets:{sse:{state:'failed'},szse:{state:'failed'}}}};
  const built = buildReminderNotices(failed,now);
  assert.equal(built.state,'unavailable');
  assert.equal(prior.ready.length,1);
  assert.equal(noticeAfterAcquisition(built,prior,failed,now),prior);
  assert.equal(noticeAfterAcquisition(built,prior,failed,new Date(prior.validUntil)),built);
  for (const variation of [
    {...prior,producer:'unknown'}, {...prior, dataThrough:'2026-12-01'}, {...prior, extra:'unexpected'},
    {...prior, validUntil:'2026-12-06T00:00:00.000Z'},
    {...prior, ready:[{...prior.ready[0], privateField:'unexpected'}]},
    {...prior, ready:[{...prior.ready[0], confirmationDate:'2026-11-30'}]},
    {...prior, ready:[prior.ready[0],prior.ready[0]]},
  ]) assert.equal(noticeAfterAcquisition(built,variation,failed,now),built);
  const changed = { ...failed.rawNews,firstSeenHistory:[{symbol,kind:'review'}] };
  assert.equal(noticeAfterAcquisition(built,prior,{...failed,rawNews:changed},now),built);
  assert.equal(noticeAfterAcquisition(prior,null,failed,now),prior);
  assert.equal(noticeAfterAcquisition(built,prior,original,now),built);
});
