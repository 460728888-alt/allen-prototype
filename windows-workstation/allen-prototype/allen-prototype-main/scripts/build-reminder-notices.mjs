import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { NEWS_FRESHNESS_MS, normalizeNewsFeed } from '../live-news.js';
import { buyReminderView } from '../buy-reminders.js';
import { isCurrentReminderFeed } from '../buy-reminder-feed.js';
import { assessData } from '../personal-domain.js';
import { reviewPublishedQuotes } from '../source-integrity-review.js';
import { applyCandidatePriceAudit } from '../candidate-price-review.js';
import { calendarExpectation } from '../lib/data-contract.js';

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
  const result = buildReminderNotices({ market, status, calendar, opportunities, feed, rawNews });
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
