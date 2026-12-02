import { officialFilingSymbol, safeOfficialPdf, validDay } from './official-filing.js';
import { safeAnnouncementUrl } from './research-domain.js';
import { NEWS_FRESHNESS_MS } from './live-news.js';

const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const amountValue = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const cnDay = ms => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const fraction = (count, total) => total > 0 ? 100 * count / total : null;
const pctChange = (current, previous) => positive(current) && positive(previous) ? (current / previous - 1) * 100 : null;
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !validDay(value.slice(0, 10))) return NaN;
  return Date.parse(value);
}

const datePositions = new WeakMap();
function dayIndex(snapshot, date) {
  const dates = snapshot?.dates;
  if (!Array.isArray(dates) || !validDay(snapshot.dataThrough) || !validDay(date) || date > snapshot.dataThrough) return -1;
  let index = datePositions.get(dates);
  if (!index) {
    const ordered = dates.every((day, i) => validDay(day) && (!i || dates[i - 1] < day));
    index = ordered ? new Map(dates.map((item, i) => [item, i])) : new Map();
    datePositions.set(dates, index);
  }
  return index.get(date) ?? -1;
}

function dailyMove(stock, index) {
  const prices = stock.series?.close;
  return index < 1 ? null : pctChange(prices?.[index], prices?.[index - 1]);
}

function volumeRatio(stock, index) {
  if (index < 20) return null;
  const volumes = stock.series?.volume;
  if (!Array.isArray(volumes) || !positive(volumes[index])) return null;
  let sum = 0;
  for (let i = index - 20; i < index; i++) {
    if (!positive(volumes[i])) return null;
    sum += volumes[i];
  }
  return volumes[index] / (sum / 20);
}

function amountAt(stock, index, latest) {
  const value = amountValue(stock.series?.amount?.[index]);
  return value ?? (latest ? amountValue(stock.amount) : null);
}

export function replayStock(snapshot, stock, date) {
  const i = dayIndex(snapshot, date);
  const empty = { close: null, changePct: null, volumeRatio: null, amount: null, marketCap: null, markers: [] };
  if (i < 0 || !stock) return empty;
  const latest = date === snapshot.dataThrough;
  const close = stock.series?.close?.[i];
  return { close: positive(close) ? close : null, changePct: dailyMove(stock, i),
    volumeRatio: volumeRatio(stock, i), amount: amountAt(stock, i, latest),
    marketCap: latest && positive(stock.marketCap) ? stock.marketCap : null,
    markers: latest && Array.isArray(stock.markers) ? stock.markers.filter(item => item?.date === date) : [] };
}

export function sectorRotation(snapshot, date) {
  const i = dayIndex(snapshot, date);
  const stocks = Array.isArray(snapshot?.stocks) ? snapshot.stocks : [];
  const result = { date, previousDate: null, benchmarkPct: null, rows: [], shifts: [],
    coverage: { selected: stocks.length, returns: 0, amounts: 0, volumeRatios: 0, pairedActivity: 0 },
    reason: '以当前样本和行业分类回看。活跃度为放量股占比，箭头配对同时转冷、转热的行业。' };
  if (i < 0 || !stocks.length) return { ...result, reason: '所选交易日缺少可核验的样本。' };
  result.previousDate = snapshot.dates[i - 1] ?? null;
  const sectors = new Map(), allReturns = [];
  let totalAmount = 0;
  for (const stock of stocks) {
    const industry = stock.industry || '行业未核验';
    const group = sectors.get(industry) ?? [];
    const change = dailyMove(stock, i);
    const volume = volumeRatio(stock, i), priorVolume = volumeRatio(stock, i - 1);
    const amount = amountAt(stock, i, date === snapshot.dataThrough);
    group.push({ change, volume, priorVolume, amount, priorAmount: i ? amountAt(stock, i - 1, false) : null });
    sectors.set(industry, group);
    if (change !== null) allReturns.push(change);
    if (volume !== null) result.coverage.volumeRatios++;
    if (volume !== null && priorVolume !== null) result.coverage.pairedActivity++;
    if (amount !== null) {
      result.coverage.amounts++;
      totalAmount += amount;
    }
  }
  result.coverage.returns = allReturns.length;
  result.benchmarkPct = mean(allReturns);
  for (const [industry, items] of sectors) {
    const moves = items.filter(item => item.change !== null).map(item => item.change);
    const activity = items.filter(item => item.volume !== null);
    const paired = activity.filter(item => item.priorVolume !== null);
    const hotter = paired.filter(item => item.volume >= 1.5).length;
    const previouslyHot = paired.filter(item => item.priorVolume >= 1.5).length;
    const amounts = items.filter(item => item.amount !== null);
    const observedAmount = amounts.length ? amounts.reduce((sum, item) => sum + item.amount, 0) : null;
    const amount = amounts.length === items.length ? observedAmount : null;
    const priorTotal = items.every(item => item.priorAmount !== null)
      ? items.reduce((sum, item) => sum + item.priorAmount, 0) : null;
    const change = mean(moves);
    result.rows.push({ industry, count: items.length, changePct: change,
      returnCoverage: moves.length, breadthPct: fraction(moves.filter(x => x > 0).length, moves.length),
      relativePct: change !== null && result.benchmarkPct !== null ? change - result.benchmarkPct : null,
      amount, observedAmount, amountCoverage: amounts.length,
      observedSharePct: observedAmount !== null && totalAmount > 0 ? 100 * observedAmount / totalAmount : null,
      amountChangePct: amount !== null && positive(priorTotal) ? (amount / priorTotal - 1) * 100 : null,
      sampleSharePct: amount !== null && result.coverage.amounts === stocks.length && totalAmount > 0 ? 100 * amount / totalAmount : null,
      marketSharePct: null, activityCoverage: activity.length, pairedActivityCoverage: paired.length,
      activityPct: fraction(activity.filter(item => item.volume >= 1.5).length, activity.length),
      activityChangePp: fraction(hotter - previouslyHot, paired.length) });
  }
  result.rows.sort((a, b) => a.industry.localeCompare(b.industry, 'zh-CN'));
  const pairedSectors = result.rows.filter(row => row.pairedActivityCoverage >= 2 && row.industry !== '行业未核验');
  const warming = pairedSectors.filter(row => row.activityChangePp > 0).sort((a,b) => b.activityChangePp - a.activityChangePp);
  const cooling = pairedSectors.filter(row => row.activityChangePp < 0).sort((a,b) => a.activityChangePp - b.activityChangePp);
  for (let j = 0; j < Math.min(warming.length, cooling.length, 3); j++) {
    result.shifts.push({ from: cooling[j].industry, to: warming[j].industry,
      changePp: warming[j].activityChangePp, fromChangePp: cooling[j].activityChangePp, toChangePp: warming[j].activityChangePp });
  }
  return result;
}

const safeTitle = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 300 && !/[<>\u0000-\u001f\u007f]/.test(value);
const officialSource = '巨潮资讯', indexSource = '东方财富公告索引';

function cleanEvent(raw, source, allowedSymbols, cutoff) {
  const official = source === officialSource;
  const symbol = raw?.symbol, key = raw?.sourceId ?? raw?.id;
  if (!allowedSymbols.has(symbol) || !officialFilingSymbol(symbol) || typeof key !== 'string' || !safeTitle(raw.title)) return null;
  const day = raw.publishedDate ?? (official ? raw.sourceDate : raw.noticeDate);
  const seen = timestamp(raw.observedAt);
  if (!Number.isFinite(seen) || seen > cutoff || !validDay(day) || day > cnDay(seen)) return null;
  if (official) {
    if (safeOfficialPdf(raw.url)?.fileId !== key) return null;
  } else if (!safeAnnouncementUrl(raw.url, symbol) || !raw.url.endsWith('/' + key + '.html')) return null;
  const kind = official && ['risk', 'review', 'info'].includes(raw.kind) ? raw.kind : 'info';
  return { id: (official ? 'cninfo:' : 'eastmoney:') + symbol + ':' + key, sourceId: key,
    symbol, title: raw.title.trim(), publishedDate: day, precision: 'day', observedAt: raw.observedAt,
    kind, source, url: raw.url, bodyRead: false };
}

export function buildUniverseEvents(stocks, rawAnnouncementItems, rawOfficialFeed, generatedAt, previousEvents = []) {
  const limit = timestamp(generatedAt);
  if (!Number.isFinite(limit) || !Array.isArray(stocks)) return [];
  const allowed = new Set(stocks.map(s => s.symbol));
  const records = new Map(), conflicts = new Set();
  function add(raw, source, cutoff) {
    const row = cleanEvent(raw, source, allowed, cutoff);
    if (!row || conflicts.has(row.id)) return;
    const existing = records.get(row.id);
    if (existing && (existing.title !== row.title || existing.url !== row.url || existing.publishedDate !== row.publishedDate)) {
      conflicts.add(row.id);
      records.delete(row.id);
      return;
    }
    if (!existing || timestamp(row.observedAt) < timestamp(existing.observedAt)) records.set(row.id, row);
  }
  if (Array.isArray(previousEvents)) for (const row of previousEvents) {
    if ([officialSource, indexSource].includes(row?.source) && row.sourceId) add(row, row.source, limit);
  }
  if (Array.isArray(rawAnnouncementItems)) for (const item of rawAnnouncementItems) add(item, indexSource, limit);
  const captured = timestamp(rawOfficialFeed?.generatedAt);
  if (rawOfficialFeed?.schema === 1 && rawOfficialFeed.source === officialSource &&
      ['ok', 'partial'].includes(rawOfficialFeed.state) && Number.isFinite(captured) && captured <= limit) {
    for (const field of ['events', 'firstSeenHistory']) if (Array.isArray(rawOfficialFeed[field])) {
      for (const item of rawOfficialFeed[field]) add(item, officialSource, captured);
    }
  }
  return Array.from(records.values()).sort((a,b) => a.id.localeCompare(b.id));
}

export function withLiveUniverseEvents(snapshot, normalizedView, now = Date.now()) {
  const ms = now instanceof Date ? now.getTime() : now;
  const observed = timestamp(normalizedView?.observedAt);
  if (!Number.isFinite(ms) || !snapshot || !Number.isFinite(observed) || observed > ms ||
      ms - observed > NEWS_FRESHNESS_MS || !(timestamp(snapshot.generatedAt) <= ms) ||
      !['ready','partial'].includes(normalizedView.state) || !Array.isArray(normalizedView.events) ||
      !Array.isArray(snapshot.stocks) || cnDay(ms) !== snapshot.dataThrough || cnDay(observed) !== snapshot.dataThrough) return snapshot;
  const feed = { schema: 1, source: officialSource, generatedAt: normalizedView.observedAt,
    state: normalizedView.state === 'ready' ? 'ok' : 'partial', events: normalizedView.events };
  const effective = new Date(Math.max(observed, timestamp(snapshot.generatedAt))).toISOString();
  return { ...snapshot, eventObservedThrough: effective,
    liveObservedEvents: buildUniverseEvents(snapshot.stocks, [], feed, effective, snapshot.events) };
}

function knownThrough(snapshot, date) {
  if (dayIndex(snapshot, date) < 0) return NaN;
  const through = date === snapshot.dataThrough ? (snapshot.eventObservedThrough ?? snapshot.generatedAt) : snapshot.generatedAt;
  return Math.min(timestamp(through), Date.parse(date + 'T23:59:59.999+08:00'));
}

export function visibleEvents(snapshot, date, {dayOnly = false} = {}) {
  const cutoff = knownThrough(snapshot, date);
  const records = date === snapshot?.dataThrough ? snapshot.liveObservedEvents ?? snapshot.events : snapshot?.events;
  if (!Number.isFinite(cutoff) || !Array.isArray(records)) return [];
  // Resolve duplicate sources after applying the time cutoff. A later official
  // PDF must never become the evidence displayed for a prior date.
  const deduped = new Map(), firstSeen = new Map();
  for (const item of records) {
    if (!item || !validDay(item.publishedDate) || item.publishedDate > date ||
        !(timestamp(item.observedAt) <= cutoff)) continue;
    const key = [item.symbol, item.publishedDate, item.title].join('|');
    firstSeen.set(key, Math.min(firstSeen.get(key) ?? Infinity, timestamp(item.observedAt)));
    const old = deduped.get(key);
    if (!old || (old.source !== officialSource && item.source === officialSource)) deduped.set(key, item);
  }
  const previous = snapshot.dates[dayIndex(snapshot, date) - 1];
  const start = previous ? Date.parse(previous + 'T23:59:59.999+08:00') : Date.parse(date + 'T00:00:00+08:00') - 1;
  return [...deduped].filter(([key]) => !dayOnly || firstSeen.get(key) > start)
    .map(([,row]) => row).sort((a,b) => b.publishedDate.localeCompare(a.publishedDate) ||
    timestamp(b.observedAt) - timestamp(a.observedAt) || a.id.localeCompare(b.id));
}

function evidencedSupplyPath(edge, cutoff) {
  const evidence = edge?.evidence;
  const published = validDay(evidence?.publishedAt) ? Date.parse(evidence.publishedAt + 'T00:00:00+08:00') : timestamp(evidence?.publishedAt);
  const validThrough = edge?.validThrough ?? evidence?.validThrough;
  return (!validThrough || (validDay(validThrough) && cnDay(cutoff) <= validThrough)) && edge?.kind === 'supplyChain' && edge.directed === true && edge.role === 'supplier_to_customer' &&
    officialFilingSymbol(edge.from) && officialFilingSymbol(edge.to) && edge.from !== edge.to &&
    typeof evidence?.source === 'string' && safeTitle(evidence.title) && typeof evidence.quote === 'string' && evidence.quote.trim() &&
    (safeOfficialPdf(evidence.url) || safeAnnouncementUrl(evidence.url)) &&
    published <= timestamp(evidence.observedAt) && timestamp(evidence.observedAt) <= cutoff;
}

export function eventImpact(snapshot, selected, date, edges = []) {
  const event = visibleEvents(snapshot, date).find(item => item.id === selected?.id);
  const empty = { direct: [], indirect: [], outcomes: [], reason: '所选日期尚无这条可核验公告记录。' };
  if (!event) return empty;
  const cutoff = knownThrough(snapshot, date);
  const stocks = new Map(snapshot.stocks.map(stock => [stock.symbol, stock]));
  if (!stocks.has(event.symbol)) return empty;
  // A routine filing is not evidence of a supply shock just because a company has suppliers.
  const supplyTopic = event.title.match(/供应中断|供货|供应链|原材料供应|采购合同|采购协议|购销合同|销售合同|交付|停工|停产|复工复产|恢复生产|暂停生产|产能调整|减产|限产/);
  const indirect = new Map();
  for (const edge of supplyTopic && Array.isArray(edges) ? edges : []) {
    if (!evidencedSupplyPath(edge, Math.min(cutoff, timestamp(event.observedAt)))) continue;
    const downstream = edge.from === event.symbol;
    const symbol = downstream ? edge.to : edge.to === event.symbol ? edge.from : null;
    if (!stocks.has(symbol) || indirect.has(symbol)) continue;
    indirect.set(symbol, { symbol, via: event.symbol, type: 'supplyChain', relation: downstream ? '已披露的下游客户' : '已披露的上游供应商', basis: '标题涉及“' + supplyTopic[0] + '”，与已披露的供货关系共同构成待核查线索。', evidence: edge.evidence });
  }
  const impact = { direct: [event.symbol], indirect: [...indirect.values()], outcomes: [], anchorDate: null,
    reason: !supplyTopic ? '已定位公告主体，标题未提供指向供应或生产变化的线索。' : indirect.size ?
      '标题涉及“' + supplyTopic[0] + '”。路径依据当时已取得的供应关系披露，履约及实际影响待核对。' : '已定位公告涉及的公司。当前样本缺少当时已核实的上下游路径。' };
  const last = dayIndex(snapshot, date);
  const observed = timestamp(event.observedAt);
  // Before the replay window we cannot identify the first close after observation.
  const anchor = cnDay(observed) < snapshot.dates[0] ? -1 : snapshot.dates.findIndex(day => Date.parse(day + 'T15:00:00+08:00') >= observed);
  const endKnown = Math.min(cutoff, timestamp(snapshot.generatedAt));
  if (anchor < 0 || anchor > last || Date.parse(snapshot.dates[anchor] + 'T15:00:00+08:00') > endKnown) return impact;
  impact.anchorDate = snapshot.dates[anchor];
  for (const symbol of [...impact.direct, ...indirect.keys()]) {
    const stock = stocks.get(symbol);
    for (const horizon of [1,3,5]) {
      const end = anchor + horizon;
      const through = end <= last && Date.parse(snapshot.dates[end] + 'T15:00:00+08:00') <= endKnown ? snapshot.dates[end] : null;
      const closes = through ? stock.series?.close?.slice(anchor, end + 1) : null;
      const ret = closes?.length === horizon + 1 && closes.every(positive) ? pctChange(closes.at(-1), closes[0]) : null;
      impact.outcomes.push({ symbol, horizon, through, baseline: impact.anchorDate, returnPct: ret });
    }
  }
  return impact;
}
