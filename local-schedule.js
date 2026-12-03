import {calendarExpectation, chinaDate} from './lib/data-contract.js';

export function nextLocalJob({calendar, marketStatus, refreshStatus, newsStatus, news, now = new Date()} = {}) {
  const expected = calendarExpectation(calendar, now);
  if (!expected.verified) return {mode:null, reason:'calendar_unverified', expected:null};
  const china = new Date(now.getTime() + 8 * 3600_000);
  const minute = china.getUTCHours() * 60 + china.getUTCMinutes();
  const date = chinaDate(now);
  if (minute < 8 * 60 || minute >= 23 * 60) return {mode:null, reason:'outside_update_hours', expected:expected.expected};
  const since = stamp => {
    const time = Date.parse(stamp ?? '');
    return Number.isFinite(time) ? now.getTime() - time : Infinity;
  };
  const attempts = refreshStatus?.attemptsDate === date ? refreshStatus.attemptsToday ?? 0 : 0;
  const retryDue = since(refreshStatus?.lastAttemptAt) >= 30 * 60_000 && attempts < 3;
  const isComplete = ['ok','partial'].includes(marketStatus?.state) && marketStatus.dataThrough === expected.expected;
  const canRetry = refreshStatus?.state !== 'ok' && refreshStatus?.dataThrough === expected.expected;
  // Wait until 15:10 for a newly completed day; morning catch-up can acquire the
  // prior completed day. No setting depends on the Windows machine's timezone.
  const justClosed = expected.sessionState === 'completed' && minute < 15 * 60 + 10;
  if (!justClosed && retryDue && (!isComplete || canRetry)) return {mode:'all', reason:'completed_daily_data_due', expected:expected.expected};
  if (since(newsStatus?.lastAttemptAt) >= 5 * 60_000 && since(news?.generatedAt) >= 5 * 60_000) {
    return {mode:'news', reason:'disclosure_check_due', expected:expected.expected};
  }
  return {mode:null, reason:'up_to_date_or_retry_wait', expected:expected.expected};
}
