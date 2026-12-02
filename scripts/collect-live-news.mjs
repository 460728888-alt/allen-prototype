import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { officialIssuerDirectory, safeOfficialPdf, validDay } from '../official-filing.js';

const base = 'https://www.cninfo.com.cn';
const source = '巨潮资讯';
const exchanges = { sse: '.SS', szse: '.SZ' };
const pageSize = 50;
const dayMs = 86_400_000;
const dayShanghai = ms => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const symbolOf = code => typeof code === 'string'
  ? /^6\d{5}$/.test(code) ? code + '.SS' : /^[03]\d{5}$/.test(code) ? code + '.SZ' : null
  : null;
const itemKey = item => item.symbol + ':' + item.id;
const isoTime = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const safeError = error => /^[a-z0-9_]{1,60}$/i.test(error?.message ?? '') ? error.message : 'request_failed';

export function classifyAnnouncement(title) {
  const clean = title.replace(/\s+/g, '').replace(/^[^：:]{1,30}[：:]/, '');
  if (/^(?:关于)?(?:公司|本公司)股票(?:交易)?(?:将被|被|实施|继续实施|终止上市|进入退市整理期)/.test(clean)
      && /退市风险警示|其他风险警示|终止上市|退市整理期/.test(clean)
      && !/撤销|撤回|更正|修订|取消|回复|申请|可能|风险提示|延期|进展|问询/.test(clean)) return 'risk';
  if (/停牌|复牌|风险警示|退市|立案|行政处罚|交易异常波动|业绩预告|业绩快报|业绩修正|重大资产重组|股东减持|控制权|重大合同|重大诉讼/.test(clean)) return 'review';
  return 'info';
}

function itemTitle(raw) {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  const title = raw.normalize('NFKC').replace(/<\/?em(?:\s+class=["'][A-Za-z0-9 _-]{1,60}["'])?>/gi, '').replace(/\s+/g, ' ').trim();
  return title && title.length <= 300 && !/[<>\u0000-\u001f\u007f]/.test(title) ? title : null;
}

function normalizeAnnouncement(row, context) {
  const { exchange, issuers, since, through, seenAt } = context;
  const symbol = symbolOf(row?.secCode);
  if (!symbol) return { ignored: true };
  const id = String(row.announcementId ?? '');
  const title = itemTitle(row.announcementTitle);
  const ms = typeof row.announcementTime === 'number' ? row.announcementTime
    : /^\d{13}$/.test(row.announcementTime ?? '') ? Number(row.announcementTime) : NaN;
  const url = typeof row.adjunctUrl === 'string' && row.adjunctUrl.startsWith('finalpage/')
    ? safeOfficialPdf('https://static.cninfo.com.cn/' + row.adjunctUrl) : null;
  if (!symbol.endsWith(exchanges[exchange]) || !issuers.has(symbol) || issuers.get(symbol) !== row.orgId || !title
    || !/^(?:pdf)$/i.test(row.adjunctType ?? '') || !url || url.fileId !== id
    || !Number.isSafeInteger(ms) || ms < Date.UTC(1990, 0, 1) || ms > seenAt) return { rejected: true };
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

function collectPrevious(previous, at) {
  if (previous?.schema !== 1 || previous.source !== source || !Array.isArray(previous.events) || previous.events.length > 500) return new Map();
  return new Map(previous.events.filter(event => event && isoTime(event.observedAt) && Date.parse(event.observedAt) <= at
    && validDay(event.sourceDate) && dayShanghai(Date.parse(event.observedAt)) >= event.sourceDate)
    .map(event => [itemKey(event), event]));
}

async function collectExchange(exchange, context) {
  const { since, through, issuers, maximumPages, previous } = context;
  const meta = { state: 'failed', requestedPages: 0, receivedPages: 0, rejectedRows: 0,
    ignoredRows: 0, acceptedEvents: 0, complete: false, error: null };
  const selected = new Map(), conflicts = new Set();
  let total = null, rawCount = 0;
  try {
    for (let page = 1; page <= maximumPages; page++) {
      meta.requestedPages++;
      const { payload, seenAt } = await request('/new/hisAnnouncement/query', context,
        { pageNum: String(page), pageSize: String(pageSize), column: exchange, tabName: 'fulltext',
          plate: '', stock: '', searchkey: '', secid: '', category: '', trade: '', seDate: since + '~' + through,
          sortName: '', sortType: '', isHLtitle: 'false' });
      const rows = payload?.announcements;
      const statedTotal = payload?.totalRecordNum;
      if ((!Array.isArray(rows) && !(rows === null && statedTotal === 0)) || (rows?.length ?? 0) > pageSize) throw Error('announcements_format');
      if (Number.isSafeInteger(statedTotal) && statedTotal >= 0) {
        if (total !== null && total !== statedTotal) meta.error = 'changed_during_pagination';
        total = statedTotal;
      }
      meta.receivedPages++;
      for (const row of rows ?? []) {
        const { item, rejected, sourceTime } = normalizeAnnouncement(row, { exchange, issuers, since, through, seenAt });
        if (rejected) meta.rejectedRows++;
        else if (!item) meta.ignoredRows++;
        else {
          const key = itemKey(item);
          if (conflicts.has(key)) continue;
          const existing = selected.get(key);
          if (existing && (existing.title !== item.title || existing.url !== item.url || existing.sourceDate !== item.sourceDate)) {
            selected.delete(key);
            conflicts.add(key);
            meta.rejectedRows++;
          } else if (!existing) {
            const previousEvent = previous.get(key);
            if (previousEvent?.title === item.title && previousEvent.url === item.url && previousEvent.sourceDate === item.sourceDate
              && Date.parse(previousEvent.observedAt) >= sourceTime) {
              item.observedAt = previousEvent.observedAt;
            }
            selected.set(key, item);
          }
        }
      }
      rawCount += rows?.length ?? 0;
      if (payload.hasMore === false || (total !== null && rawCount >= total)) {
        meta.complete = (total === null || rawCount === total) && payload.hasMore !== true && !meta.error;
        if (!meta.complete) meta.error = meta.error || 'incomplete_pagination';
        break;
      }
      if (!rows.length) {
        meta.error = 'incomplete_pagination';
        break;
      }
    }
  } catch (error) {
    meta.error = safeError(error);
  }
  if (meta.rejectedRows) {
    meta.complete = false;
    meta.error = meta.error || 'unverified_rows';
  }
  if (!meta.complete && !meta.error) meta.error = 'page_limit';
  meta.state = !meta.receivedPages ? 'failed' : meta.complete ? 'ok' : 'partial';
  meta.acceptedEvents = selected.size;
  return { meta, events: [...selected.values()] };
}

export async function collectLiveNews({ fetchImpl = globalThis.fetch, clock = Date.now, previous = null,
  maxDurationMs = 24_000, maximumPages = 3 } = {}) {
  if (!Number.isInteger(maximumPages) || maximumPages < 1 || maximumPages > 4
    || !Number.isInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > 35_000) throw Error('invalid_request_budget');
  const start = clock();
  const through = dayShanghai(start), since = dayShanghai(start - dayMs);
  const context = { fetchImpl, clock, deadline: start + maxDurationMs, since, through, maximumPages, previous: collectPrevious(previous, start) };
  const columns = Object.keys(exchanges);
  let parts;
  try {
    const { payload } = await request('/new/data/szse_stock.json', context);
    if (!Array.isArray(payload?.stockList) || payload.stockList.length > 20_000) throw Error('issuer_directory_format');
    const symbols = payload.stockList.map(row => symbolOf(row?.code)).filter(Boolean);
    const issuers = officialIssuerDirectory(payload, symbols);
    if (!issuers.size) throw Error('issuer_directory_empty');
    parts = await Promise.all(columns.map(exchange => collectExchange(exchange, { ...context, issuers })));
  } catch (error) {
    parts = columns.map(() => ({ meta: { state: 'failed', requestedPages: 0, receivedPages: 0, rejectedRows: 0,
      ignoredRows: 0, acceptedEvents: 0, complete: false, error: safeError(error) }, events: [] }));
  }
  const state = parts.every(part => part.meta.state === 'failed') ? 'failed'
    : parts.every(part => part.meta.state === 'ok') ? 'ok' : 'partial';
  const events = parts.flatMap(part => part.events).sort((a, b) => b.sourceDate.localeCompare(a.sourceDate)
    || b.observedAt.localeCompare(a.observedAt) || b.id.localeCompare(a.id) || a.symbol.localeCompare(b.symbol));
  return { schema: 1, source, generatedAt: new Date(clock()).toISOString(), state, since, through,
    markets: Object.fromEntries(columns.map((exchange, i) => [exchange, parts[i].meta])), events };
}

async function main(output, previousPath = output) {
  if (!output) throw Error('Usage: node scripts/collect-live-news.mjs OUTPUT [PREVIOUS]');
  let previous = null;
  try {
    previous = JSON.parse(await fs.readFile(previousPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const feed = await collectLiveNews({ previous });
  const temp = output + '.tmp-' + process.pid;
  await fs.writeFile(temp, JSON.stringify(feed) + '\n', { flag: 'wx' });
  try {
    await fs.rename(temp, output);
  } finally {
    await fs.rm(temp, { force: true });
  }
  console.log('LIVE_NEWS_RESULT=' + JSON.stringify({
    state: feed.state, generatedAt: feed.generatedAt, since: feed.since, through: feed.through, markets: feed.markets, events: feed.events.length,
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[2], process.argv[3]);
}
