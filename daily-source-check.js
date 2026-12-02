import {assertWindow, calendarExpectation, finiteNumber} from './lib/data-contract.js';
import {HORIZONS, validPeriod} from './opportunity-index.js';

const SOURCE = 'Tencent';
const ENDPOINT = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get';
const FIELDS = ['open', 'high', 'low', 'close'];
const YAHOO = new Set(['Yahoo Finance / query1.finance.yahoo.com', 'Yahoo Finance / query2.finance.yahoo.com']);
const TOP_PER_PERIOD = 6;
const MAX_CHECK_MS = 22000;
const PER_REQUEST_MS = 7000;
const WORKERS = 4;
const equitySymbol = symbol => typeof symbol === 'string' && /^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(symbol);

export function selectDailyCheckCandidates(index) {
 const items = Array.isArray(index?.items) ? index.items : [];
 return Object.fromEntries(Object.keys(HORIZONS).map(period => {
  const candidates = items.filter(item => {
   const score = item?.research?.periods?.[period];
   return equitySymbol(item?.symbol) && validPeriod(score, period) && score.reviewCandidate;
  }).sort((a, b) => b.research.periods[period].score - a.research.periods[period].score || a.symbol.localeCompare(b.symbol));
  return [period, [...new Set(candidates.map(item => item.symbol))].slice(0, TOP_PER_PERIOD)];
 }));
}

function checkedOHLC(row) {
 try {
  assertWindow([row], 1, {volume:false});
  return row;
 } catch {
  return null;
 }
}

function expectedRawBar(detail, symbol, date, marketGeneratedAt) {
 if (detail?.symbol !== symbol || detail.generatedAt !== marketGeneratedAt || detail.dataThrough !== date
   || detail.data?.state !== 'ok' || detail.data?.complete !== true || detail.currency !== 'CNY'
   || detail.data.priceBasis !== 'judgment_day_raw' || !YAHOO.has(detail.source?.provider)) return null;
 const history = detail.history;
 const bar = Array.isArray(history) ? history.at(-1) : null;
 if (bar?.date !== date || bar.complete !== true || bar.scaleFactor !== 1) return null;
 return checkedOHLC(bar);
}

function decodeIndependentDay(body, providerSymbol, date) {
 const rows = body?.data?.[providerSymbol]?.day;
 if (body?.code !== 0 || !Array.isArray(rows) || rows.length > 10) return null;
 const exact = rows.filter(row => Array.isArray(row) && row[0] === date);
 if (exact.length !== 1) return null;
 const [day, open, close, high, low] = exact[0];
 return checkedOHLC({date:day, complete:true, open:finiteNumber(open), high:finiteNumber(high), low:finiteNumber(low), close:finiteNumber(close)});
}

async function compareSymbol({symbol, date, from, baseline, fetchImpl, timeout}) {
 const providerSymbol = (symbol.endsWith('.SS') ? 'sh' : 'sz') + symbol.slice(0, 6);
 const url = new URL(ENDPOINT);
 // The trailing empty adjustment parameter requests unadjusted daily prices.
 url.searchParams.set('param', [providerSymbol, 'day', from, date, '8', ''].join(','));
 let body;
 try {
  const response = await fetchImpl(url.href, {headers:{Accept:'application/json', Referer:'https://finance.qq.com/', 'User-Agent':'Mozilla/5.0 AllenPersonalResearch/1'},
   signal:AbortSignal.timeout(timeout)});
  if (!response.ok) return {state:'request_failed', reason:'independent_http_' + response.status, date};
  body = await response.json();
 } catch (error) {
  return {state:'request_failed', reason:error?.name === 'TimeoutError' ? 'independent_timeout' : 'independent_request_or_json_failed', date};
 }
 const independent = decodeIndependentDay(body, providerSymbol, date);
 if (!independent) return {state:'unverified', reason:'independent_code_date_or_raw_prices_unverified', date};
 // Raw China A-share quotes use a 0.01 CNY tick. This ignores Yahoo Float32 noise only.
 const fields = FIELDS.filter(field => Math.round(baseline[field] * 100) !== Math.round(independent[field] * 100));
 return {state:fields.length ? 'mismatch' : 'match', reason:fields.length ? 'four_prices_disagree' : 'four_prices_agree', fields, date};
}

export async function checkCandidateDailyPrices({index, details={}, calendar, fetchImpl=globalThis.fetch, clock=Date.now}={}) {
 const started = clock(), date = index?.priceDataThrough ?? null, marketGeneratedAt = index?.marketGeneratedAt ?? null;
 const active = ['ok','partial'].includes(index?.state);
 const periods = selectDailyCheckCandidates(active ? index : null);
 const symbols = [...new Set(Object.values(periods).flat())];
 const counts = {selected:symbols.length, requested:0, match:0, mismatch:0, request_failed:0, unverified:0};
 const results = new Map();
 const indexTime = Date.parse(index?.generatedAt);
 const marketTime = Date.parse(marketGeneratedAt);
 // Check the release's completed session, including when a frozen release is audited later.
 const expectation = indexTime <= started ? calendarExpectation(calendar, new Date(indexTime)) : null;
 const current = expectation?.verified && expectation.expected === date && index?.expectedThrough === date && marketTime <= indexTime;
 const from = current ? expectation.sessions.at(-5) ?? date : null;
 let next = 0;
 async function worker() {
  while (next < symbols.length) {
   const symbol = symbols[next++];
   const baseline = current ? expectedRawBar(details[symbol], symbol, date, marketGeneratedAt) : null;
   const remaining = MAX_CHECK_MS - (clock() - started);
   let result;
   if (!baseline) result = {state:'unverified', reason:current ? 'published_batch_or_raw_prices_unverified' : 'session_unverified_or_stale', date};
   else if (remaining <= 0) result = {state:'unverified', reason:'request_budget_exhausted', date};
   else {
    counts.requested++;
    result = await compareSymbol({symbol,date,from,baseline,fetchImpl,timeout:Math.min(PER_REQUEST_MS,remaining)});
   }
   counts[result.state]++;
   results.set(symbol, result);
  }
 }
 await Promise.all(Array.from({length:Math.min(WORKERS,symbols.length)},worker));
 return {schema:1,source:SOURCE,marketGeneratedAt,priceDataThrough:date,checkedAt:new Date(started).toISOString(),
  elapsedMs:Math.max(0,clock() - started),periods,counts,rows:Object.fromEntries(symbols.map(symbol=>[symbol,results.get(symbol)]))};
}
