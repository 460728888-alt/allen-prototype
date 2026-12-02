import { advanceBuyReminders, validBuyReminderLedger } from './buy-reminders.js';
import { calendarExpectation } from './lib/data-contract.js';
import { OPPORTUNITY_VERSION, selectHorizonView } from './opportunity-index.js';

export const BUY_REMINDER_FEED_VERSION = 'daily-buy-reminders-1';
const readable = state => state === 'ok' || state === 'partial';
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const stamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
const signalKeys = ['id', 'name', 'symbol', 'breakout', 'invalidation', 'confirmationDate'];

// An external reminder needs only today's first completed confirmation. The ledger retains older evidence.
export function currentBuyConfirmations(ledger, dataThrough) {
  return ledger.records.filter(record => record.state === 'confirmed' &&
    record.confirmationDate === dataThrough && record.lastCheckedDate === dataThrough && record.pendingDate === null)
    .map(record => Object.fromEntries(signalKeys.map(key => [key, record[key]])))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function validBuyReminderFeed(feed) {
  if (feed?.schema !== 1 || feed.version !== BUY_REMINDER_FEED_VERSION || !readable(feed.state) ||
      !date(feed.dataThrough) || !(stamp(feed.marketGeneratedAt) <= stamp(feed.scoreGeneratedAt)) ||
      !(stamp(feed.scoreGeneratedAt) <= stamp(feed.generatedAt)) ||
      !validBuyReminderLedger(feed.ledger) || !Array.isArray(feed.current)) return false;
  const sourceTime = stamp(feed.marketGeneratedAt), builtTime = stamp(feed.generatedAt);
  if (feed.ledger.records.some(record =>
    record.lastCheckedDate > feed.dataThrough || (record.pendingDate && record.pendingDate > feed.dataThrough) ||
    stamp(record.firstSeenAt) > builtTime || stamp(record.marketGeneratedAt) > sourceTime ||
    (record.confirmedAt && stamp(record.confirmedAt) > builtTime) ||
    record.checks.some(check => stamp(check.marketGeneratedAt) > sourceTime))) return false;
  const derived = currentBuyConfirmations(feed.ledger, feed.dataThrough);
  return derived.length === feed.current.length && derived.every((row, i) =>
    signalKeys.every(key => row[key] === feed.current[i]?.[key]));
}

function sameBatch(feed, {status, market, opportunities, assessment, now}) {
  return assessment?.canJudge === true && readable(status?.state) && readable(opportunities?.state) &&
    opportunities.schema === 1 && opportunities.version === OPPORTUNITY_VERSION &&
    opportunities.scoreVersion === 'horizon-research-1' && opportunities.kind === 'unvalidated_research_score' &&
    opportunities.probabilitiesEnabled === false && opportunities.qualified === null && opportunities.formalStrategyChanged === false &&
    feed.dataThrough === assessment.expectedThrough && feed.dataThrough === status.dataThrough &&
    feed.dataThrough === market?.dataThrough && feed.dataThrough === opportunities.priceDataThrough &&
    feed.marketGeneratedAt === market.generatedAt && feed.marketGeneratedAt === status.generatedAt &&
    feed.marketGeneratedAt === opportunities.marketGeneratedAt && feed.scoreGeneratedAt === opportunities.generatedAt &&
    stamp(feed.generatedAt) <= now.getTime() + 5000;
}

export function isCurrentReminderFeed(feed, {status, market, opportunities, assessment, now = new Date()} = {}) {
  return validBuyReminderFeed(feed) && sameBatch(feed, {status, market, opportunities, assessment, now});
}

// A failed rebuild leaves the previous public ledger on disk. Readers independently check the live batch.
export function buildBuyReminderFeed(previous, {status, market, opportunities, assessment, calendar, details = {}, now = new Date()}) {
  if (previous !== null && !validBuyReminderFeed(previous)) throw Error('原公开提醒档案格式异常，保留原文件');
  const batch = {status, market, opportunities, assessment, now};
  if (previous && sameBatch(previous, batch)) return previous;
  const view = selectHorizonView(opportunities, {market, assessment, now, horizon: 'short', limit: 1});
  const expected = calendarExpectation(calendar, now);
  if (!expected.verified || expected.expected !== assessment?.expectedThrough || expected.expected !== market?.dataThrough ||
      !(stamp(market?.generatedAt) >= Date.parse(expected.expected + 'T15:05:00+08:00')) ||
      !(stamp(market?.generatedAt) <= now.getTime()) || !['empty','ready'].includes(view.state)) throw Error('收盘行情与短期评分无法核验，保留上次提醒档案');
  const feed = {schema: 1, version: BUY_REMINDER_FEED_VERSION, state: assessment.state,
    dataThrough: market.dataThrough, generatedAt: now.toISOString(), marketGeneratedAt: market.generatedAt,
    scoreGeneratedAt: opportunities.generatedAt};
  if (!sameBatch(feed, batch) || !readable(feed.state) || (previous &&
    (previous.dataThrough > feed.dataThrough || stamp(previous.marketGeneratedAt) > stamp(feed.marketGeneratedAt) ||
     stamp(previous.scoreGeneratedAt) > stamp(feed.scoreGeneratedAt) || stamp(previous.generatedAt) > now.getTime() + 5000))) {
    throw Error('拒绝使用过时或不一致的版本更新提醒档案');
  }
  feed.ledger = advanceBuyReminders(previous?.ledger ?? {version: 1, records: []}, {
    market, assessment, index: opportunities, calendar, details, now
  });
  feed.current = currentBuyConfirmations(feed.ledger, feed.dataThrough);
  if (!validBuyReminderFeed(feed)) throw Error('新提醒档案未通过校验');
  return feed;
}
