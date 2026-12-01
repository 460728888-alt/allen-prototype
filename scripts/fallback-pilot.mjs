import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { calendarExpectation, normalizeDailyChart } from '../lib/data-contract.js';

const tencentHost = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get';
const eastmoneyHost = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const yahooHost = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const windowDays = 550, maxStored = 260;
const windows = [61, 120, 251];
const priceKeys = ['open', 'high', 'low', 'close'];
const allowedSymbol = /^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/;
const sampleSeed = 'allen-fallback-pilot-2026-12-01-v1';
const overrides = ['300750.SZ', '002384.SZ'];

const isoDay = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
  && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0, 10) === x;
const chinaDay = time => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const timestamp = day => Date.parse(day + 'T09:30:00+08:00') / 1000;
const closeEnough = (a, b) => Math.abs(a - b) <= .005;
const finitePositive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
function positive(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const n = Number(value);
  return finitePositive(n) ? n : null;
}

function sourceId(symbol) {
  if (!allowedSymbol.test(symbol)) throw Error('unsupported_symbol');
  const code = symbol.slice(0, 6), shanghai = symbol.endsWith('.SS');
  return { code, tencent: (shanghai ? 'sh' : 'sz') + code, secid: (shanghai ? '1.' : '0.') + code,
    market: shanghai ? 1 : 0 };
}
function board(symbol) {
  if (/^68/.test(symbol)) return 'star';
  if (/^30/.test(symbol)) return 'chinext';
  return symbol.endsWith('.SS') ? 'sh-main' : 'sz-main';
}
const hash = input => createHash('sha256').update(sampleSeed + '|' + input).digest('hex');
function cohort(market, status) {
  const clean = market.stocks.filter(s => s.data?.state === 'ok' && s.dataThrough === market.dataThrough).map(s => s.symbol);
  const flagged = status.failures.filter(f => f.message === '日线价格关系异常').map(f => f.symbol);
  const pick = (list, segment, limit) => list.filter(s => allowedSymbol.test(s) && board(s) === segment && !overrides.includes(s))
    .sort((a, b) => hash(a).localeCompare(hash(b))).slice(0, limit);
  const chosen = [];
  for (const segment of ['sh-main', 'sz-main', 'chinext', 'star']) {
    for (const symbol of pick(flagged, segment, 8)) chosen.push({ symbol, cohort: 'prior_ohlc_issue', board: segment });
    for (const symbol of pick(clean, segment, 4)) chosen.push({ symbol, cohort: 'prior_clean', board: segment });
  }
  for (const symbol of overrides) {
    if (!flagged.includes(symbol)) throw Error('Known diagnostic case absent from frozen snapshot');
    chosen.push({ symbol, cohort: 'known_example', board: board(symbol) });
  }
  return chosen;
}

async function fetchText(url, referer, timeoutMs = 15000) {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: {
      'User-Agent': 'Mozilla/5.0 AllenPublicResearch/1', Accept: '*/*', Referer: referer,
    } });
  } catch (error) {
    const reason = error.cause?.code || error.name || 'unknown';
    throw Object.assign(Error('network_' + reason), { transient: true, cause: error });
  }
  if (!response.ok) throw Error('http_' + response.status);
  const body = await response.text();
  if (body.length > 2000000) throw Error('response_too_large');
  return body.trim();
}

export function parseRawRows(rows, { from, through, dates, lotsToShares }, provider) {
  if (!Array.isArray(rows) || !rows.length) throw Error('explicit_raw_daily_rows_missing');
  const map = new Map(), dateSet = new Set(dates), excluded = { before: 0, after: 0 };
  for (const values of rows) {
    if (!Array.isArray(values) || !isoDay(values[0])) throw Error('invalid_daily_date');
    const [date, o, c, h, l, volume, amount] = values;
    if (date < from || date > through) {
      if (provider !== 'tencent') throw Error('out_of_requested_daily_window:' + date);
      excluded[date < from ? 'before' : 'after']++;
      continue;
    }
    if (!dateSet.has(date) || map.has(date)) throw Error('unexpected_or_duplicate_daily_date:' + date);
    const row = { date, open: positive(o), close: positive(c), high: positive(h), low: positive(l),
      volume: positive(volume) === null ? null : Number(volume) * lotsToShares,
      amount: provider === 'eastmoney' ? positive(amount) : null };
    // Preserve malformed rows so one missing bar cannot silently make dates adjacent.
    map.set(date, row);
  }
  if (!map.size) throw Error('no_daily_rows_in_requested_window');
  map.excludedProviderRows = excluded;
  return map;
}

export async function fetchTencent(symbol, context) {
  const id = sourceId(symbol), name = 'allen_raw_kline';
  const query = new URLSearchParams({ _var: name, param: [id.tencent, 'day', context.from, context.through, '640', ''].join(','),
    r: '0.8205512681390605' });
  const raw = await fetchText(tencentHost + '?' + query, 'https://gu.qq.com/');
  const data = JSON.parse(raw.startsWith(name + '=') ? raw.slice(name.length + 1).replace(/;$/, '') : raw);
  if (data.code !== 0 || !data.data?.[id.tencent]) throw Error('tencent_symbol_or_status_not_verified');
  return parseRawRows(data.data[id.tencent].day, { ...context, lotsToShares: /^68[89]/.test(symbol) ? 1 : 100 }, 'tencent');
}
async function fetchEastmoney(symbol, context) {
  const id = sourceId(symbol);
  const query = new URLSearchParams({ secid: id.secid, klt: '101', fqt: '0', beg: context.from.replaceAll('-', ''),
    end: context.through.replaceAll('-', ''), lmt: '640', fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57', rtntype: '6' });
  const requested = () => fetchText(eastmoneyHost + '?' + query, 'https://quote.eastmoney.com/', 9000);
  let text;
  try { text = await requested(); }
  catch (error) {
    if (!error.transient) throw error;
    await new Promise(resolve => setTimeout(resolve, 350));
    text = await requested();
  }
  const json = JSON.parse(text);
  const d = json.data;
  if (json.rc !== 0 || d?.code !== id.code || Number(d.market) !== id.market || !Array.isArray(d.klines))
    throw Error('eastmoney_symbol_or_status_not_verified');
  return parseRawRows(d.klines.map(x => x.split(',')), { ...context, lotsToShares: 100 }, 'eastmoney');
}
export async function fetchYahoo(symbol, context) {
  const period1 = Date.parse(context.from + 'T00:00:00+08:00') / 1000;
  const period2 = Date.parse(context.through + 'T00:00:00+08:00') / 1000 + 86400;
  const query = new URLSearchParams({ period1, period2, interval: '1d', events: 'div,splits', includeAdjustedClose: 'true' });
  const data = JSON.parse(await fetchText(yahooHost + symbol + '?' + query, 'https://finance.yahoo.com/'));
  const chart = data.chart?.result?.[0];
  if (!chart || chart.meta?.symbol !== symbol || !Array.isArray(chart.timestamp)) throw Error('yahoo_symbol_or_status_not_verified');
  return chart;
}
export function parseSinaFactors(text, stockId) {
  const prefix = 'var ' + stockId + 'qfq=';
  // This is a fixed JSON payload inside a source wrapper. No code from the response is executed.
  const body = text.replace(/^\uFEFF/, '').trim();
  if (!body.startsWith(prefix)) throw Error('unexpected_sina_factor_wrapper');
  const json = body.slice(prefix.length).replace(/\s*;?\s*\/\*[\s\S]*?\*\/\s*$/, '').replace(/;\s*$/, '').trim();
  const data = JSON.parse(json).data;
  if (!Array.isArray(data) || !data.length) throw Error('sina_factor_rows_missing');
  const out = new Map();
  for (const row of data) {
    const factor = positive(row?.f);
    if (!isoDay(row?.d) || factor === null || out.has(row.d) || row.s !== undefined || row.u !== undefined)
      throw Error('unsupported_or_duplicate_sina_factor');
    out.set(row.d, factor);
  }
  return [...out].sort((a, b) => a[0].localeCompare(b[0]));
}
export async function fetchSinaFactors(symbol) {
  const id = sourceId(symbol).tencent;
  const body = await fetchText('https://finance.sina.com.cn/realstock/company/' + id + '/qfq.js', 'https://finance.sina.com.cn/');
  return parseSinaFactors(body, id);
}

function validCandle(row) {
  return row && priceKeys.every(k => finitePositive(row[k])) && row.high >= Math.max(row.open, row.close, row.low)
    && row.low <= Math.min(row.open, row.close, row.high);
}
export function pairRawBars(tencent, eastmoney) {
  if (!validCandle(tencent) || !validCandle(eastmoney)) return 'raw_price_missing_or_invalid';
  if (!priceKeys.every(k => closeEnough(tencent[k], eastmoney[k]))) return 'raw_price_disagreement';
  if (!finitePositive(tencent.volume) || !finitePositive(eastmoney.volume) || !finitePositive(eastmoney.amount)) return 'quantity_or_amount_missing';
  const averageFill = eastmoney.amount / eastmoney.volume;
  if (averageFill < eastmoney.low * .995 || averageFill > eastmoney.high * 1.005) return 'amount_volume_units_unverified';
  const difference = Math.abs(tencent.volume - eastmoney.volume);
  if (difference > Math.max(100, Math.max(tencent.volume, eastmoney.volume) * .001)) return 'normalized_volume_disagreement';
  return null;
}

export function yahooInputs(chart, context) {
  if (!chart) return null;
  const q = chart.indicators?.quote?.[0], adj = chart.indicators?.adjclose?.[0]?.adjclose;
  if (!q || !Array.isArray(adj)) return null;
  const values = new Map(), dates = new Set(context.dates);
  for (const [i, t] of chart.timestamp.entries()) {
    if (!finitePositive(t)) throw Error('invalid_yahoo_timestamp');
    const date = chinaDay(t * 1000);
    if (date < context.from || date > context.through || !dates.has(date) || values.has(date)) throw Error('unexpected_or_duplicate_yahoo_date');
    const close = positive(q.close?.[i]), adjusted = positive(adj[i]);
    values.set(date, { open: positive(q.open?.[i]), high: positive(q.high?.[i]), low: positive(q.low?.[i]),
      close, factor: close && adjusted ? adjusted / close : null });
  }
  const actionDays = new Set();
  for (const [type, source] of Object.entries(chart.events ?? {})) {
    if (!['dividends', 'splits'].includes(type) || !source || typeof source !== 'object') throw Error('unrecognized_yahoo_event_type');
    for (const event of Object.values(source)) {
      if (!finitePositive(event?.date)) throw Error('invalid_yahoo_event');
      const day = chinaDay(event.date * 1000);
      if (day > context.through || day < context.from || !dates.has(day)) throw Error('unverified_yahoo_event_session');
      actionDays.add(day);
    }
  }
  return { values, actionDays };
}

export function compareWindows({ context, tencent, eastmoney, yahoo, sina }) {
  const prices = [], raw = [], txOnly = [], factorEvidence = [], factors = [], actions = [], issues = {}, review = [];
  const days = context.dates.slice(-maxStored);
  const issue = name => { issues[name] = (issues[name] || 0) + 1; };
  const lastYahoo = yahoo?.values.get(context.through)?.factor;
  let nextFactor = 0, currentSina = null, previousYahoo = null, previousSina = null;
  let maxAdjustmentDisagreement = 0;
  const entries = sina ?? [];
  const anchorSina = entries.findLast(entry => entry[0] <= context.through)?.[1];
  for (const date of days) {
    const tx = tencent?.get(date), em = eastmoney?.get(date), y = yahoo?.values.get(date);
    const rawIssue = pairRawBars(tx, em), txGood = validCandle(tx) && finitePositive(tx.volume);
    txOnly.push(txGood);
    prices.push(validCandle(tx) && validCandle(em) && priceKeys.every(k => closeEnough(tx[k], em[k])));
    raw.push(!rawIssue);
    if (rawIssue) issue(rawIssue);
    while (nextFactor < entries.length && entries[nextFactor][0] <= date) currentSina = entries[nextFactor++][1];
    let factorGood = false, actionGood = false;
    if (txGood) {
      if (!y || !finitePositive(y.close) || !closeEnough(y.close, tx.close) || !finitePositive(y.factor) || !finitePositive(lastYahoo)) issue('yahoo_raw_close_or_factor_unverified');
      else if (!finitePositive(currentSina) || !finitePositive(anchorSina)) issue('sina_factor_missing_at_session');
      else {
        const yahooRatio = y.factor / lastYahoo, sinaRatio = anchorSina / currentSina;
        const error = Math.abs(yahooRatio / sinaRatio - 1);
        maxAdjustmentDisagreement = Math.max(maxAdjustmentDisagreement, error);
        factorGood = error <= .003;
        if (!factorGood) issue('independent_adjustment_disagreement');
        const factorChanged = previousYahoo !== null && Math.abs(y.factor / previousYahoo - 1) > .0005;
        const sinaChanged = previousSina !== null && Math.abs(currentSina / previousSina - 1) > .0005;
        const actionRequired = factorChanged || sinaChanged;
        actionGood = factorGood && (!actionRequired || yahoo.actionDays.has(date));
        if (factorGood && !actionGood) issue('factor_step_without_source_action');
        if (actionRequired) review.push({ date, yahooEventReported: yahoo.actionDays.has(date), factorChanged, sinaChanged });
      }
    }
    factorEvidence.push(factorGood);
    factors.push(factorGood && !rawIssue);
    actions.push(actionGood && !rawIssue);
    previousYahoo = finitePositive(y?.factor) ? y.factor : null;
    previousSina = currentSina;
  }
  const consecutive = values => {
    let count = 0;
    for (let i = values.length - 1; i >= 0 && values[i]; i--) count++;
    return count;
  };
  return { tencentSessions: consecutive(txOnly), priceSessions: consecutive(prices), rawSessions: consecutive(raw),
    adjustmentEvidenceSessions: consecutive(factorEvidence), factorSessions: consecutive(factors), matchingActionSessions: consecutive(actions),
    maximumRelativeFactorDifference: factorEvidence.some(Boolean) ? maxAdjustmentDisagreement : null,
    reportedFactorSteps: review, issues };
}

function statusOfOriginal(chart, item, context, calendar) {
  if (!chart) return null;
  const value = normalizeDailyChart(chart, { symbol: item.symbol, calendar, now: context.now });
  return { state: value.data.state, reasons: value.data.reasons, dataThrough: value.data.dataThrough };
}

async function sampleStock(item, context, calendar) {
  const fetches = await Promise.allSettled([
    fetchTencent(item.symbol, context), fetchEastmoney(item.symbol, context),
    fetchYahoo(item.symbol, context), fetchSinaFactors(item.symbol),
  ]);
  const names = ['tencent', 'eastmoney', 'yahoo', 'sina'], sources = {};
  const data = {};
  for (const [i, result] of fetches.entries()) {
    const source = names[i];
    if (result.status === 'fulfilled') {
      data[source] = result.value;
      sources[source] = { state: 'received', outsideWindow: result.value?.excludedProviderRows ?? null };
    } else sources[source] = { state: 'not_verified', reason: String(result.reason?.message || result.reason).slice(0, 160) };
  }
  let yahoo = null, original = null;
  try {
    yahoo = yahooInputs(data.yahoo, context);
    original = statusOfOriginal(data.yahoo, item, context, calendar);
  } catch (error) { sources.yahoo = { state: 'not_verified', reason: String(error.message).slice(0, 160) }; }
  const result = compareWindows({ context, ...data, yahoo });
  return { ...item, sources, original, chineseSourceBar: data.tencent?.get(context.through) ?? null, ...result,
    verifiedForLiveScoring: false };
}

function summarize(rows) {
  return Object.fromEntries([...new Set(rows.map(r => r.cohort))].map(cohort => {
    const sample = rows.filter(r => r.cohort === cohort);
    return [cohort, { stocks: sample.length, byWindow: Object.fromEntries(windows.map(days => [days, {
      tencentComplete: sample.filter(r => r.tencentSessions >= days).length,
      preliminaryAdjustmentEvidence: sample.filter(r => r.adjustmentEvidenceSessions >= days).length,
      pricePairs: sample.filter(r => r.priceSessions >= days).length,
      rawPairs: sample.filter(r => r.rawSessions >= days).length,
      adjustmentPairs: sample.filter(r => r.factorSessions >= days).length,
      factorStepsMatchYahoo: sample.filter(r => r.matchingActionSessions >= days).length,
    }])), originalYahooOkay: sample.filter(r => r.original?.state === 'ok').length,
      originalYahooInvalid: sample.filter(r => r.original?.reasons?.includes('日线价格关系异常')).length }];
  }));
}

async function main() {
  const out = process.argv[2] || 'fallback-evidence';
  const read = filename => JSON.parse(fs.readFileSync(new URL('../data/' + filename, import.meta.url), 'utf8'));
  const calendar = read('calendar.json'), status = read('status.json'), market = read('market.json');
  const through = status.dataThrough;
  if (through !== '2026-12-01' || through !== market.dataThrough || status.generatedAt !== market.generatedAt)
    throw Error('Expected the frozen 2026-12-01 market status and pool');
  const now = new Date(through + 'T16:30:00+08:00'), end = Date.parse(through + 'T00:00:00+08:00') + 86400000;
  const from = chinaDay(end - windowDays * 86400000);
  const schedule = calendarExpectation(calendar, now);
  if (!schedule.verified || schedule.expected !== through) throw Error('Missing reviewed trading-day boundary');
  const context = { from, through, now, dates: schedule.sessions.filter(date => date >= from && date <= through) };
  const selected = cohort(market, status), rows = [];
  const flaggedByMarket = Object.fromEntries(['.SS', '.SZ'].map(suffix => [suffix, status.failures.filter(f =>
    f.message === '日线价格关系异常' && f.symbol.endsWith(suffix)).length]));
  if (selected.filter(r => r.cohort === 'prior_ohlc_issue').length !== 16) throw Error('Expected sixteen frozen abnormal cases');
  fs.mkdirSync(out, { recursive: false });
  fs.writeFileSync(out + '/frozen-sample.json', JSON.stringify({ sampleSeed, from, through, flaggedByMarket, selected }, null, 2) + '\n', { flag: 'wx' });
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < selected.length) {
      const item = selected[next++];
      rows.push(await sampleStock(item, context, calendar));
    }
  }));
  rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const result = { through, expectedDates: context.dates.length, flaggedByMarket, summary: summarize(rows), rows,
    completeCorporateActionVerification: false, productionFallbackEnabled: false };
  fs.writeFileSync(out + '/report.json', JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log('SOURCE_FALLBACK_PILOT ' + JSON.stringify(result));
  console.log('SOURCE_FALLBACK_SUMMARY ' + JSON.stringify(result.summary));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
