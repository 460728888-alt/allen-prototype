import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { officialIssuerDirectory, safeOfficialPdf, validDay } from '../official-filing.js';

const base = 'https://www.cninfo.com.cn';
const source = '巨潮资讯';
const boards = { sse: 'shmb;shkcp;', szse: 'szmb;szcy;' };
const pageSize = 30;
const priorityLimit = 6;
const dayMs = 86_400_000;
const dayShanghai = ms => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const symbolOf = code => typeof code === 'string'
  ? /^6\d{5}$/.test(code) ? code + '.SS' : /^[03]\d{5}$/.test(code) ? code + '.SZ' : null
  : null;
const exchangeOf = symbol => symbol?.endsWith('.SS') ? 'sse' : symbol?.endsWith('.SZ') ? 'szse' : null;
const itemKey = item => item.symbol + ':' + item.id;
const isoTime = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const safeError = error => /^[a-z0-9_]{1,60}$/i.test(error?.message ?? '') ? error.message : 'request_failed';

export function classifyAnnouncement(title) {
  const clean = title.replace(/\s+/g, '').replace(/^[^：:]{1,30}[：:]/, '');
  if (/^(?:关于)?(?:公司|本公司)股票(?:交易)?(?:将被|被|实施|继续实施|终止上市|进入退市整理期)/.test(clean)
      && /退市风险警示|其他风险警示|终止上市|退市整理期/.test(clean)
      && !/撤销|撤回|更正|修订|取消|回复|申请|可能|风险提示|延期|进展|问询|H股|香港|联交所/i.test(clean)) return 'risk';
  if (/停牌|复牌|风险警示|退市|终止上市|立案|行政处罚|交易异常波动|业绩预告|业绩快报|业绩修正|重大资产重组|股东减持|控制权|重大合同|重大诉讼/.test(clean)) return 'review';
  return 'info';
}

function itemTitle(raw) {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  const title = raw.normalize('NFKC').replace(/<\/?em(?:\s+class=["'][A-Za-z0-9 _-]{1,60}["'])?>/gi, '').replace(/\s+/g, ' ').trim();
  return title && title.length <= 300 && !/[<>\u0000-\u001f\u007f]/.test(title) ? title : null;
}

function normalizeAnnouncement(row, context) {
  const { issuers, since, through, seenAt } = context;
  const symbol = symbolOf(row?.secCode);
  if (!symbol) return {};
  const id = String(row.announcementId ?? '');
  const title = itemTitle(row.announcementTitle);
  const ms = typeof row.announcementTime === 'number' ? row.announcementTime
    : /^\d{13}$/.test(row.announcementTime ?? '') ? Number(row.announcementTime) : NaN;
  const url = typeof row.adjunctUrl === 'string' && row.adjunctUrl.startsWith('finalpage/')
    ? safeOfficialPdf('https://static.cninfo.com.cn/' + row.adjunctUrl) : null;
  if (!issuers.has(symbol) || issuers.get(symbol) !== row.orgId || !title
    || !/^(?:pdf)$/i.test(row.adjunctType ?? '') || !url || url.fileId !== id
    || !Number.isSafeInteger(ms) || ms < Date.UTC(1990, 0, 1) || ms > seenAt) return { rejected: true, symbol };
  const date = dayShanghai(ms);
  if (date < since || date > through) return { rejected: true };
  return { sourceTime: ms, item: { id, symbol, title, sourceDate: date, observedAt: new Date(seenAt).toISOString(), url: url.url, kind: classifyAnnouncement(title) } };
}

async function request(path, { fetchImpl, clock, deadline }, form = null) {
  const remaining = deadline - clock();
  if (remaining <= 0) throw Error('time_budget');
  const headers = { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 AllenPublicResearch/1',
    Referer: base + '/new/commonUrl/pageOfSearch?url=disclosure/list/search' };
  const response = await fetchImpl(base + path, {
    headers: form ? { ...headers, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Origin: base, 'X-Requested-With': 'XMLHttpRequest' } : headers,
    method: form ? 'POST' : 'GET',
    ...(form ? { body: new URLSearchParams(form) } : {}),
    signal: AbortSignal.timeout(Math.max(1, Math.min(8000, remaining))),
  });
  if (!response.ok) throw Error('http_' + response.status);
  try {
    const payload = await response.json();
    return { payload, seenAt: clock() };
  } catch {
    throw Error('invalid_json');
  }
}

function collectPrevious(previous, at, since) {
  if (previous?.schema !== 1 || previous.source !== source || !Array.isArray(previous.events) || previous.events.length > 240) return new Map();
  const history = Array.isArray(previous.firstSeenHistory) && previous.firstSeenHistory.length <= 180 ? previous.firstSeenHistory : [];
  const records = new Map(), riskSince = dayShanghai(at - 3 * dayMs);
  for (const event of [...history, ...previous.events]) {
    if (!event || !isoTime(event.observedAt) || Date.parse(event.observedAt) > at || !validDay(event.sourceDate)
      || dayShanghai(Date.parse(event.observedAt)) < event.sourceDate || typeof event.title !== 'string'
      || itemTitle(event.title) !== event.title || typeof event.symbol !== 'string'
      || symbolOf(event.symbol.slice(0, 6)) !== event.symbol || typeof event.id !== 'string'
      || safeOfficialPdf(event.url)?.fileId !== event.id) continue;
    const kind = classifyAnnouncement(event.title);
    if (event.sourceDate < (kind === 'risk' ? riskSince : since)) continue;
    const key = itemKey(event), old = records.get(key);
    if (old?.kind === 'risk' && !sameTitleAndSource(old, event)) continue;
    records.set(key, { id: event.id, symbol: event.symbol, title: event.title, sourceDate: event.sourceDate,
      observedAt: event.observedAt, url: event.url, kind });
  }
  return records;
}

function failedBatch(error) {
  return { state: 'failed', requestedPages: 0, receivedPages: 0, providerRows: 0, providerTotal: null,
    error: safeError(error), events: [], rejected: [], ignoredRows: 0 };
}

async function collectBatch(context, exchange, target = null) {
  const { since, through, issuers, previous } = context;
  const targetOrg = target && issuers.get(target);
  if (target && !targetOrg) return failedBatch(Error('issuer_not_verified'));
  const stock = target ? target.slice(0, 6) + ',' + targetOrg : '';
  const meta = { ...failedBatch(Error('request_failed')), requestedPages: 1 };
  try {
    const { payload, seenAt } = await request('/new/hisAnnouncement/query', context,
      { pageNum: '1', pageSize: String(pageSize), column: exchange, tabName: 'fulltext',
        plate: target ? '' : boards[exchange], stock, searchkey: '', secid: '', category: '', trade: '', seDate: since + '~' + through,
        sortName: '', sortType: '', isHLtitle: 'false' });
    const rows = payload?.announcements;
    const statedTotal = payload?.totalRecordNum;
    if ((!Array.isArray(rows) && !(rows === null && statedTotal === 0)) || (rows?.length ?? 0) > pageSize) throw Error('announcements_format');
    meta.receivedPages = 1;
    meta.providerRows = rows?.length ?? 0;
    meta.providerTotal = Number.isSafeInteger(statedTotal) && statedTotal >= 0 ? statedTotal : null;
    if (target && (rows ?? []).some(row => row?.secCode !== target.slice(0, 6) || row.orgId !== targetOrg)) {
      throw Error('priority_identity_mismatch');
    }
    const selected = new Map(), conflicts = new Set();
    for (const row of rows ?? []) {
      const { item, rejected, symbol, sourceTime } = normalizeAnnouncement(row, { issuers, since, through, seenAt });
      if (rejected || (item && exchangeOf(item.symbol) !== exchange)) meta.rejected.push(symbol ?? item.symbol);
      else if (!item) meta.ignoredRows++;
      else addItem(selected, conflicts, item, meta.rejected, previous.get(itemKey(item)), sourceTime);
    }
    meta.events = [...selected.values()];
    const complete = payload.hasMore === false && meta.providerTotal === meta.providerRows;
    if (!meta.providerRows && !complete) throw Error('empty_response_unverified');
    meta.error = meta.rejected.length ? 'unverified_rows' : !complete ? 'page_limit' : null;
    meta.state = meta.error ? 'partial' : 'ok';
  } catch (error) {
    meta.error = safeError(error);
  }
  return meta;
}

function sameTitleAndSource(first, second) {
  return first.title === second.title && first.url === second.url && first.sourceDate === second.sourceDate;
}

function addItem(events, conflicts, item, rejected, previous = null, sourceTime = 0) {
  const key = itemKey(item);
  if (conflicts.has(key)) return;
  const existing = events.get(key);
  if (existing && !sameTitleAndSource(existing, item)) {
    events.delete(key);
    conflicts.add(key);
    rejected.push(item.symbol);
    return;
  }
  if (previous && sameTitleAndSource(previous, item) && Date.parse(previous.observedAt) >= sourceTime) {
    item.observedAt = previous.observedAt;
  }
  if (!existing || item.observedAt < existing.observedAt) events.set(key, item);
}

async function collectRequests(requests, context) {
  const results = new Map();
  let next = 0;
  async function worker() {
    while (next < requests.length) {
      const [key, exchange, symbol] = requests[next++];
      results.set(key, await collectBatch(context, exchange, symbol));
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, requests.length) }, worker));
  return results;
}

function summarizeBatch({ state, providerRows, providerTotal, requestedPages, receivedPages, events, error }) {
  return { state, providerRows, providerTotal, requestedPages, receivedPages, acceptedEvents: events.length, error };
}

export async function collectLiveNews({ fetchImpl = globalThis.fetch, clock = Date.now, previous = null,
  maxDurationMs = 24_000, prioritySymbols = [] } = {}) {
  if (!Number.isInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > 35_000) throw Error('invalid_request_budget');
  if (!Array.isArray(prioritySymbols)) throw Error('invalid_priority_symbols');
  const priorities = [...new Set(prioritySymbols.filter(symbol => typeof symbol === 'string'
    && symbolOf(symbol.slice(0, 6)) === symbol))].slice(0, priorityLimit);
  const start = clock();
  const through = dayShanghai(start), since = dayShanghai(start - dayMs);
  const context = { fetchImpl, clock, deadline: start + maxDurationMs, since, through, previous: collectPrevious(previous, start, since) };
  const exchanges = Object.keys(boards);
  const requests = exchanges.map(exchange => [exchange, exchange, null])
    .concat(priorities.map(symbol => [symbol, exchangeOf(symbol), symbol]));
  let results;
  try {
    const { payload } = await request('/new/data/szse_stock.json', context);
    if (!Array.isArray(payload?.stockList) || payload.stockList.length > 20_000) throw Error('issuer_directory_format');
    const issuers = officialIssuerDirectory(payload, payload.stockList.map(row => symbolOf(row?.code)).filter(Boolean));
    if (!issuers.size) throw Error('issuer_directory_empty');
    const settings = { ...context, issuers };
    // The unfiltered API repeats a combined list. The board filters give each exchange its own latest page.
    results = await collectRequests(requests, settings);
  } catch (error) {
    results = new Map(requests.map(([key]) => [key, failedBatch(error)]));
  }

  const items = new Map(), conflicts = new Set(), conflictingSymbols = [];
  for (const batch of results.values()) {
    for (const event of batch.events) addItem(items, conflicts, event, conflictingSymbols);
  }
  const events = [...items.values()].sort((a, b) => b.sourceDate.localeCompare(a.sourceDate)
    || b.observedAt.localeCompare(a.observedAt) || b.id.localeCompare(a.id) || a.symbol.localeCompare(b.symbol));
  const markets = Object.fromEntries(exchanges.map(exchange => {
    const latest = results.get(exchange);
    const targeted = priorities.filter(symbol => exchangeOf(symbol) === exchange).map(symbol => results.get(symbol));
    const rejectedRows = latest.rejected.length + targeted.reduce((sum, batch) => sum + batch.rejected.length, 0)
      + conflictingSymbols.filter(symbol => exchangeOf(symbol) === exchange).length;
    const priorityChecked = targeted.filter((batch) => batch.state !== 'failed').length;
    const complete = latest.state === 'ok' && !rejectedRows && targeted.every((batch) => batch.state === 'ok');
    const state = complete ? 'ok' : latest.state !== 'failed' || priorityChecked ? 'partial' : 'failed';
    return [exchange, { state, scope: 'exchange_latest_page', complete, requestedPages: latest.requestedPages,
      receivedPages: latest.receivedPages, rejectedRows, ignoredRows: latest.ignoredRows,
      acceptedEvents: events.filter(event => exchangeOf(event.symbol) === exchange).length,
      priorityRequested: targeted.length, priorityChecked,
      error: latest.error || (targeted.some((batch) => batch.state !== 'ok') ? 'priority_incomplete'
        : rejectedRows ? 'unverified_rows' : null) }];
  }));
  const firstSeenHistory = [...context.previous.values()].filter(event => {
    const current = items.get(itemKey(event));
    if (event.kind === 'risk') return !current || !sameTitleAndSource(event, current);
    return !current && !conflicts.has(itemKey(event));
  }).sort((a, b) => Number(b.kind === 'risk') - Number(a.kind === 'risk') || b.sourceDate.localeCompare(a.sourceDate) || b.observedAt.localeCompare(a.observedAt)).slice(0, 180);
  const marketStates = Object.values(markets).map(market => market.state);
  const state = marketStates.every(value => value === 'failed') ? 'failed' : marketStates.every(value => value === 'ok') ? 'ok' : 'partial';
  return { schema: 1, source, generatedAt: new Date(clock()).toISOString(), state, since, through, markets, events, firstSeenHistory,
    coverage: { latest: Object.fromEntries(exchanges.map(exchange => [exchange, summarizeBatch(results.get(exchange))])),
      priority: Object.fromEntries(priorities.map(symbol => {
        const batch = summarizeBatch(results.get(symbol));
        return [symbol, conflictingSymbols.includes(symbol) ? { ...batch, state: 'partial', error: 'conflicting_rows' } : batch];
      })) } };
}

async function main(output, previousPath = output, priorityPath) {
  if (!output) throw Error('Usage: node scripts/collect-live-news.mjs OUTPUT [PREVIOUS] [PRIORITY_JSON]');
  let previous = null;
  try {
    previous = JSON.parse(await fs.readFile(previousPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const prioritySymbols = priorityPath ? JSON.parse(await fs.readFile(priorityPath, 'utf8')) : [];
  const feed = await collectLiveNews({ previous, prioritySymbols });
  const temp = output + '.tmp-' + process.pid;
  await fs.writeFile(temp, JSON.stringify(feed) + '\n', { flag: 'wx' });
  try {
    await fs.rename(temp, output);
  } finally {
    await fs.rm(temp, { force: true });
  }
  console.log('LIVE_NEWS_RESULT=' + JSON.stringify({
    state: feed.state, generatedAt: feed.generatedAt, since: feed.since, through: feed.through, markets: feed.markets,
    events: feed.events.length, coverage: feed.coverage,
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[2], process.argv[3], process.argv[4]);
}
