import {calendarExpectation} from './lib/data-contract.js';
import {chinaMinute, minuteFeedStatus} from './intraday-engine.js';
import {NEWS_FRESHNESS_MS} from './live-news.js';
import {validBuyReminderFeed} from './buy-reminder-feed.js';

export function sessionInfo(calendar, now) {
  const expected = calendarExpectation(calendar, new Date(now));
  if (!expected.verified) return {phase:'unknown'};
  const {date,minute} = chinaMinute(now);
  const phase = !calendar.sessions.includes(date) ? 'holiday' : minute < 570 ? 'before' :
    minute >= 900 ? 'after' : minute >= 897 ? 'auction' : minute >= 690 && minute < 780 ? 'lunch' : 'open';
  return {phase, date, through:expected.expected, triggerDay:expected.sessions.at(-4),
    next:calendar.sessions.find(d => d > expected.expected), lastSession:calendar.validThrough};
}

// Only the published, issuer-checked list can supply a stock for the trading page.
// The separate daily ledger authenticates its batch, stock identity and levels.
export function tradePlan(data, now = Date.now()) {
  const {calendar,status,daily,notice,monitor} = data;
  const session = sessionInfo(calendar,now);
  const unavailable = {state:'unavailable', session, rows:[]};
  const through = session.through;
  if (!through || !['ok','partial'].includes(status?.state) || status.dataThrough !== through ||
      status.closingCheck?.date !== through || !validBuyReminderFeed(daily) || daily.dataThrough !== through ||
      status.generatedAt !== daily.marketGeneratedAt || notice?.schema !== 1 ||
      notice.version !== 'buy-review-notices-1' || notice.state !== 'checked' ||
      notice.dataThrough !== through || notice.marketGeneratedAt !== daily.marketGeneratedAt ||
      notice.scoreGeneratedAt !== daily.scoreGeneratedAt || !Array.isArray(notice.ready)) return unavailable;
  const published = Date.parse(notice.asOf), news = Date.parse(notice.newsCheckedAt), expiry = Date.parse(notice.validUntil);
  const boundary = Date.parse(session.next ? session.next+'T15:05:00+08:00' : session.lastSession+'T23:59:59+08:00');
  if (!(Date.parse(daily.marketGeneratedAt) >= Date.parse(through+'T15:05:00+08:00') &&
        Date.parse(daily.generatedAt) <= published && news <= published && published <= now && now < expiry &&
        expiry <= Math.min(news + NEWS_FRESHNESS_MS,boundary))) return unavailable;
  const confirmed = new Map(daily.current.map(row => [row.id,row]));
  const seen = new Set(), rows = [];
  const checkMinute = session.date === session.next && monitor?.phase === 'intraday' &&
    minuteFeedStatus({now,calendar}).state !== 'outside_session';
  const events = new Map((checkMinute && Array.isArray(monitor.events) ? monitor.events : []).map(e => [e?.key,e]));
  for (const row of notice.ready) {
    const source = confirmed.get(row?.id);
    if (!source || seen.has(row.symbol) || row.triggerDate !== session.triggerDay ||
        row.id !== row.symbol+'@'+row.triggerDate || row.confirmationDate !== through ||
        !['name','symbol','confirmationDate','breakout','invalidation'].every(k => row[k] === source[k])) return unavailable;
    seen.add(row.symbol);
    const e = events.get('intraday:'+row.id), quote = Date.parse(e?.quoteAt);
    const live = e && ['symbol','triggerDate','confirmationDate','breakout','invalidation'].every(k => e[k] === row[k]) &&
      e.marketGeneratedAt === notice.marketGeneratedAt && e.scoreGeneratedAt === notice.scoreGeneratedAt &&
      [e.price,e.minuteClose].every(value => Number.isFinite(value) && value >= row.breakout) &&
      quote <= now && now - quote < 90000 && Number.isFinite(e.expires) && now < e.expires && e.expires <= quote + 90000;
    rows.push({...row,quoteAt:live ? e.quoteAt : null, expires:live ? e.expires : null,
      price:live ? e.price : null, minuteClose:live ? e.minuteClose : null});
  }
  rows.sort((a,b) => Number(Boolean(b.quoteAt)) - Number(Boolean(a.quoteAt)) || a.symbol.localeCompare(b.symbol));
  if (rows.length && session.date === session.next && ['auction','after'].includes(session.phase)) {
    return {state:'finished',session,rows:[],newsAt:notice.newsCheckedAt,coverage:status.closingCheck.counts?.match};
  }
  const waitingChecks = daily.current.length > rows.length;
  return {session,rows,state:rows.some(r => r.quoteAt) ? 'live' : rows.length ? 'watch' : 'empty',
    newsAt:notice.newsCheckedAt, coverage:status.closingCheck.counts?.match, waitingChecks};
}
