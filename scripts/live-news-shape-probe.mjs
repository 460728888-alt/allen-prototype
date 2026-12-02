import { collectLiveNews } from './collect-live-news.mjs';
import { officialIssuerDirectory, safeOfficialPdf } from '../official-filing.js';

const mapSymbol = code => typeof code === 'string' && /^6\d{5}$/.test(code) ? code + '.SS'
  : typeof code === 'string' && /^[03]\d{5}$/.test(code) ? code + '.SZ' : null;
const safeId = value => /^[a-z0-9_-]{1,48}$/i.test(String(value ?? '')) ? String(value) : null;
const day = ms => new Date(ms + 28_800_000).toISOString().slice(0, 10);
const now = Date.now(), through = day(now), since = day(now - 86_400_000);
let directory = new Map(), directorySize = null;
const seenByMarket = {};
const reasonByMarket = {};
const firstRejectByMarket = {};
const datesByMarket = {};
const pages = [];
const sample = {};
const add = (counter, key) => (counter[key] = (counter[key] ?? 0) + 1);

function inspect(rows, exchange, attempt) {
  const marketSuffix = exchange === 'sse' ? '.SS' : '.SZ';
  const diagnostics = reasonByMarket[exchange] ??= {};
  const first = firstRejectByMarket[exchange] ??= {};
  const records = sample[exchange] ??= {};
  const dates = datesByMarket[exchange] ??= {};
  const ids = seenByMarket[exchange] ??= new Set();
  for (const row of rows) {
    const symbol = mapSymbol(row?.secCode);
    const id = safeId(row?.announcementId);
    const expectedOrg = directory.get(symbol);
    const path = typeof row?.adjunctUrl === 'string' && /^finalpage\/\d{4}-\d{2}-\d{2}\/\d{5,24}\.(?:PDF|pdf)$/.test(row.adjunctUrl) ? row.adjunctUrl : null;
    const url = path ? safeOfficialPdf('https://static.cninfo.com.cn/' + path) : null;
    const ms = !Number.isNaN(Number(row?.announcementTime)) && /^\d{13}$/.test(String(row?.announcementTime)) ? Number(row.announcementTime) : null;
    const date = ms !== null ? day(ms) : null;
    const title = typeof row?.announcementTitle === 'string' ? row.announcementTitle : null;
    const titleSafe = title && title.length <= 500 && !/[<>]/.test(title.normalize('NFKC').replace(/<\/?em(?:\s+class=["'][A-Za-z0-9 _-]{1,60}["'])?>/gi,''));
    add(dates, date ?? 'invalid');
    const reasons = [];
    if (!symbol) reasons.push('not_a_share');
    else if (!symbol.endsWith(marketSuffix)) reasons.push('wrong_market');
    if (!expectedOrg) reasons.push('directory_missing');
    else if (expectedOrg !== row.orgId) reasons.push('org_mismatch');
    if (!titleSafe) reasons.push('title_invalid');
    if (!/^(?:pdf)$/i.test(row?.adjunctType ?? '')) reasons.push('not_pdf');
    if (!url) reasons.push('attachment_path');
    else if (url.fileId !== id) reasons.push('id_differs_from_pdf');
    if (ms === null) reasons.push('epoch_invalid');
    else if (ms > attempt) reasons.push('epoch_in_future');
    if (date && (date < since || date > through)) reasons.push('day_outside');
    if (id && ids.has(id)) reasons.push('duplicate_id');
    if (id) ids.add(id);
    for (const reason of reasons) {
      add(diagnostics, reason);
      if (records[reason]) continue;
      records[reason] = { symbol, id, actualOrg: safeId(row?.orgId), directoryOrg: safeId(expectedOrg), sourceTime: ms === null ? null : new Date(ms).toISOString(), date,
        path, pathKind: typeof row?.adjunctUrl === 'string' ? row.adjunctUrl.match(/^[a-zA-Z/]{1,30}/)?.[0] ?? null : null, adjType: safeId(row?.adjunctType),
        titleLength: title?.length, titlePrefix: title?.replace(/<[^>]*>/g,'').slice(0,35) };
    }
    add(first, reasons[0] ?? 'accepted');
  }
}

async function fetchImpl(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) return res;
  const data = await res.clone().json();
  if (new URL(url).pathname.endsWith('szse_stock.json') && Array.isArray(data?.stockList)) {
    const symbols = data.stockList.map(row => mapSymbol(row?.code)).filter(Boolean);
    directory = officialIssuerDirectory(data, symbols);
    directorySize = { raw: data.stockList.length, sh: [...directory.keys()].filter(x => x.endsWith('.SS')).length,
      sz: [...directory.keys()].filter(x => x.endsWith('.SZ')).length };
  }
  if (new URL(url).pathname.endsWith('hisAnnouncement/query') && Array.isArray(data?.announcements)) {
    const exchange = options.body.get('column');
    pages.push({ exchange, page: options.body.get('pageNum'), rowCount: data.announcements.length, keys: Object.keys(data),
      total: data.totalRecordNum, hasMore: data.hasMore, totalpages: data.totalpages });
    inspect(data.announcements, exchange, Date.now());
  }
  return res;
}

const feed = await collectLiveNews({ fetchImpl });
console.log('LIVE_NEWS_SHAPE=' + JSON.stringify({ directorySize, pages, datesByMarket, reasonByMarket, firstRejectByMarket, sample, markets: feed.markets }));
