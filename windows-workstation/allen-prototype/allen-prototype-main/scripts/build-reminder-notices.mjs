import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { NEWS_FRESHNESS_MS, normalizeNewsFeed } from '../live-news.js';
import { buyReminderView } from '../buy-reminders.js';
import { isCurrentReminderFeed } from '../buy-reminder-feed.js';
import { assessData } from '../personal-domain.js';
import { reviewPublishedQuotes } from '../source-integrity-review.js';
import { applyCandidatePriceAudit } from '../candidate-price-review.js';
import { calendarExpectation } from '../lib/data-contract.js';

const noticeKeys = ['schema','version','producer','asOf','state','marketGeneratedAt','scoreGeneratedAt','dataThrough','newsCheckedAt','validUntil','ready'];
const rowKeys = ['id','symbol','name','triggerDate','confirmationDate','breakout','invalidation'];
const exactKeys = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

// The news-feed branch is writable by the existing trusted publishers. A failed
// acquisition may retain its last Windows notice only until its original expiry.
export function noticeAfterAcquisition(built, prior, {rawNews,calendar,market,status}, now = new Date()) {
  const failedAt = timestamp(rawNews?.generatedAt);
  if (built.state !== 'unavailable' || rawNews?.schema !== 1 || rawNews.state !== 'failed' || rawNews.source !== '巨潮资讯' ||
      !(failedAt <= now.getTime() && now.getTime() - failedAt < NEWS_FRESHNESS_MS) ||
      !Array.isArray(rawNews.events) || rawNews.events.length ||
      !['sse','szse'].every(k => rawNews.markets?.[k]?.state === 'failed') ||
      !exactKeys(prior,noticeKeys) || prior.schema !== 1 || prior.version !== built.version ||
      prior.producer !== 'allen-windows' || prior.state !== 'checked' || !Array.isArray(prior.ready) || prior.ready.length > 1200) return built;
  const expected = calendarExpectation(calendar,now);
  const day = expected.expected;
  if (!expected.verified || prior.dataThrough !== day || market?.dataThrough !== day || status?.dataThrough !== day ||
      market.generatedAt !== status.generatedAt || !['ok','partial'].includes(status.state)) return built;
  const next = calendar.sessions.find(d => d > day);
  const limit = Date.parse(next ? next + 'T15:05:00+08:00' : calendar.validThrough + 'T23:59:59+08:00');
  const [prices,scores,news,issued,end] = [prior.marketGeneratedAt,prior.scoreGeneratedAt,prior.newsCheckedAt,prior.asOf,prior.validUntil].map(timestamp);
  if (!(prices >= Date.parse(day + 'T15:05:00+08:00') && prices >= timestamp(market.generatedAt) &&
        prices <= scores && scores <= issued && news <= issued && issued <= now.getTime() &&
        now.getTime() < end && end <= Math.min(limit, news + NEWS_FRESHNESS_MS))) return built;
  const symbols = new Set(), trigger = expected.sessions.at(-4);
  for (const row of prior.ready) {
    if (!exactKeys(row,rowKeys) || !/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(row.symbol) ||
        symbols.has(row.symbol) || row.triggerDate !== trigger || row.confirmationDate !== day ||
        row.id !== row.symbol+'@'+row.triggerDate || typeof row.name !== 'string' || !row.name || row.name.length > 120 ||
        !Number.isFinite(row.breakout) || !Number.isFinite(row.invalidation) || !(row.breakout > row.invalidation && row.invalidation > 0)) return built;
    symbols.add(row.symbol);
  }
  if (!Array.isArray(rawNews.firstSeenHistory) || rawNews.firstSeenHistory.some(event =>
    symbols.has(event?.symbol) && event.kind !== 'info')) return built;
  return prior;
}

// A compact public copy of the same view that the homepage presents. Only a
// fresh issuer-specific disclosure check can unlock a price confirmation.
export function buildReminderNotices({ market, status, calendar, opportunities, feed, rawNews }, now = new Date()) {
  const base = {
    schema: 1, version: 'buy-review-notices-1', asOf: now.toISOString(), state: 'unavailable',
    marketGeneratedAt: market?.generatedAt ?? null, scoreGeneratedAt: opportunities?.generatedAt ?? null,
    dataThrough: market?.dataThrough ?? null, newsCheckedAt: null, validUntil: null, ready: []
  };
  if (!feed || !market || !status || !opportunities || !calendar || !rawNews) return base;
  const reviewed = reviewPublishedQuotes(status, market);
  const checked = applyCandidatePriceAudit(reviewed.status, reviewed.market, opportunities, now);
  const assessment = assessData(checked.status, checked.market, calendar, now);
  const context = { market: checked.market, status: checked.status, calendar, opportunities, assessment, now };
  if (!isCurrentReminderFeed(feed, context)) return base;
  const news = normalizeNewsFeed(rawNews, now.getTime());
  if (!['ready', 'partial'].includes(news.state)) return base;
  const expectation = calendarExpectation(calendar, now);
  const nextSession = calendar.sessions.find(date => date > expectation.expected);
  const calendarLimit = Date.parse(calendar.validThrough + 'T23:59:59+08:00');
  const endOfBatch = nextSession ? Date.parse(nextSession + 'T15:05:00+08:00') : calendarLimit;
  const endOfNews = Date.parse(news.observedAt) + NEWS_FRESHNESS_MS;
  const expiry = Math.min(endOfBatch, endOfNews, calendarLimit);
  if (!Number.isFinite(expiry) || expiry <= now.getTime()) return base;
  const view = buyReminderView(feed.ledger, { ...context, index: opportunities, news, acknowledged: {} });
  if (view.status === 'unavailable') return base;
  const ready = view.ready.map(({ id, symbol, name, triggerDate, confirmationDate, breakout, invalidation }) => ({
    id, symbol, name, triggerDate, confirmationDate, breakout, invalidation
  }));
  return {
    ...base, state: 'checked', newsCheckedAt: news.observedAt, validUntil: new Date(expiry).toISOString(), ready
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [newsPath, outputPath] = process.argv.slice(2);
  if (!newsPath || !outputPath) throw Error('Expected public news input and notice output paths');
  const readJSON = async file => JSON.parse(await readFile(file, 'utf8'));
  const readData = name => readJSON(new URL('../data/' + name + '.json', import.meta.url));
  const [market, status, calendar, opportunities, feed, rawNews] = await Promise.all([
    readData('market'), readData('status'), readData('calendar'), readData('opportunities'),
    readData('buy-reminders').catch(() => null), readJSON(newsPath)
  ]);
  const inputs = { market, status, calendar, opportunities, feed, rawNews };
  const now = new Date();
  let result = buildReminderNotices(inputs, now);
  if (result.state === 'unavailable' && rawNews?.state === 'failed' &&
      process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REPOSITORY === '460728888-alt/allen-prototype' &&
      process.env.GITHUB_REF === 'refs/heads/main') {
    // refresh-live-news.yml fetched news-feed into FETCH_HEAD before running this script.
    let previous = null;
    try {
      previous = JSON.parse(execFileSync('git', ['show','FETCH_HEAD:buy-review-notices.json'], {
        encoding:'utf8',maxBuffer:512*1024,timeout:5000,stdio:['ignore','pipe','ignore'],
      }));
    } catch { /* Missing branch or unreadable prior notice leaves the failed status intact. */ }
    result = noticeAfterAcquisition(result, previous, inputs, now);
  }
  const temp = outputPath + '.tmp-' + process.pid;
  try {
    await writeFile(temp, JSON.stringify(result) + '\n', {flag:'wx'});
    await rename(temp, outputPath);
  } finally {
    await rm(temp, {force:true});
  }
  console.log('BUY_REVIEW_NOTICES=' + JSON.stringify({
    state: result.state, dataThrough: result.dataThrough, validUntil: result.validUntil, ready: result.ready.length
  }));
}
