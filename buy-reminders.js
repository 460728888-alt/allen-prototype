import {calendarExpectation, originalScaleComparable} from './lib/data-contract.js';
import {selectHorizonView} from './opportunity-index.js';
import {stockQuality} from './personal-domain.js';
import {hasCurrentIssuerCheck, newsImpact} from './live-news.js';

const SCORE_VERSION = 'horizon-research-1';
const HOLD_SESSIONS = 3;
const positive = value => Number.isFinite(value) && value > 0;
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const stamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const symbolCode = value => typeof value === 'string' && /^\d{6}\.(SS|SZ)$/.test(value);
const terminal = record => record.state === 'ended' || record.state === 'expired';
const sameQuote = (a, b) => positive(a) && positive(b) && Math.abs(a - b) <= 1e-10 * Math.max(a, b);

function validRecord(r) {
  if (!r || !symbolCode(r.symbol) || !day(r.triggerDate) || r.id !== r.symbol + '@' + r.triggerDate
      || typeof r.name !== 'string' || r.scoreVersion !== SCORE_VERSION || !stamp(r.firstSeenAt)
      || !stamp(r.marketGeneratedAt) || Date.parse(r.marketGeneratedAt) < Date.parse(r.triggerDate + 'T15:05:00+08:00')
      || Date.parse(r.firstSeenAt) < Date.parse(r.marketGeneratedAt) || !positive(r.invalidation) || !(r.breakout > r.invalidation)
      || !positive(r.breakout) || !positive(r.triggerClose) || r.triggerClose < r.breakout
      || !positive(r.triggerVolume) || !positive(r.priorAverageVolume) || r.triggerVolume / r.priorAverageVolume < 1.5
      || !['tracking','confirmed','ended','expired'].includes(r.state) || !day(r.lastCheckedDate)
      || r.lastCheckedDate < r.triggerDate || !Array.isArray(r.checks) || r.heldDays !== r.checks.length
      || r.heldDays > HOLD_SESSIONS || !(r.pendingDate === null || day(r.pendingDate))) return false;
  let previous = r.triggerDate;
  for (const check of r.checks) {
    if (!day(check?.date) || check.date <= previous || check.date > r.lastCheckedDate
        || !positive(check.close) || check.close < r.breakout || !stamp(check.marketGeneratedAt)
        || Date.parse(check.marketGeneratedAt) < Date.parse(check.date + 'T15:05:00+08:00')) return false;
    previous = check.date;
  }
  if (r.heldDays === HOLD_SESSIONS) {
    if (r.confirmationDate !== previous || !stamp(r.confirmedAt)
        || Date.parse(r.confirmedAt) < Date.parse(r.checks.at(-1).marketGeneratedAt) || r.state === 'tracking') return false;
  } else if (r.confirmationDate !== null || r.confirmedAt !== null || r.state === 'confirmed') return false;
  return terminal(r) ? typeof r.endReason === 'string' && r.endReason.length > 0 : r.endReason === null;
}

export function validBuyReminderLedger(ledger) {
  if (ledger?.version !== 1 || !Array.isArray(ledger.records)) return false;
  const ids = new Set(), active = new Set();
  for (const r of ledger.records) {
    if (!validRecord(r) || ids.has(r.id) || (!terminal(r) && active.has(r.symbol))) return false;
    ids.add(r.id);
    if (!terminal(r)) active.add(r.symbol);
  }
  return true;
}

function currentBatch({assessment, market, index, calendar, now}) {
  if (!assessment?.canJudge || !(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  const expected = calendarExpectation(calendar, now);
  if (!expected.verified || expected.expected !== assessment.expectedThrough
      || expected.expected !== market?.dataThrough || !stamp(market.generatedAt)
      || Date.parse(market.generatedAt) < Date.parse(expected.expected + 'T15:05:00+08:00')
      || Date.parse(market.generatedAt) > now.getTime() || !Array.isArray(market.stocks)) return null;
  const view = selectHorizonView(index, {market, assessment, now, horizon:'short', minimum:70, limit:1200});
  if (!['ready','empty'].includes(view.state)) return null;
  return {date:expected.expected, sessions:expected.sessions,
    bySymbol:new Map(market.stocks.map(s => [s.symbol, s])), rows:view.rows, assessment, generatedAt:market.generatedAt};
}

function usableStock(stock, batch, origin) {
  return stockQuality(stock, batch.assessment).canJudge && stock.generatedAt === batch.generatedAt
    && stock.dataThrough === batch.date && stock.priceAudit?.state !== 'mismatch'
    && stock.data.sourceIntegrity?.state !== 'quarantined' && stock.data.priceBasis === 'judgment_day_raw'
    && day(stock.data.historyStart) && stock.data.historyStart <= origin && Array.isArray(stock.data.corporateActions)
    && stock.data.corporateActions.every(a => day(a?.date)) && originalScaleComparable({dataThrough:origin}, stock);
}

function triggerFor(row, batch, details) {
  const stock = row.stock, levels = stock.levels;
  if (!row.research.reviewCandidate || row.stage?.id !== 'trigger' || stock.structure?.stage !== '向上突破待确认'
      || !usableStock(stock, batch, batch.date) || levels?.state !== 'ok' || levels.dataThrough !== batch.date
      || !positive(levels.breakout) || !(stock.price >= levels.breakout)) return null;
  const invalidation = levels.invalidation ?? levels.stop;
  if (!positive(invalidation) || invalidation >= levels.breakout) return null;
  // The compact market summary rounds the volume ratio. Recheck the underlying 21 dated bars.
  const detail = details?.[stock.symbol], dates = batch.sessions.slice(-21), bars = detail?.history?.slice(-21);
  const complete = detail?.symbol === stock.symbol && detail.generatedAt === batch.generatedAt
    && detail.dataThrough === batch.date && dates.length === 21 && Array.isArray(bars) && bars.length === 21
    && bars.every((b,i) => b?.date === dates[i] && b.complete === true && !b.missingSession && positive(b.volume))
    && sameQuote(bars.at(-1).close, stock.price);
  if (!complete) throw Error('无法核对触发日原始量价数据 ' + stock.symbol);
  const triggerVolume = bars[20].volume;
  const priorAverageVolume = bars.slice(0, 20).reduce((sum, b) => sum + b.volume, 0) / 20;
  if (!positive(priorAverageVolume) || triggerVolume / priorAverageVolume < 1.5) return null;
  return {breakout:levels.breakout, invalidation, triggerClose:stock.price, triggerVolume, priorAverageVolume};
}

function barsFor(stock) {
  const rows = stock?.miniHistory ?? stock?.history;
  return Array.isArray(rows) ? rows : [];
}

function checkedQuotes(stock, record, date) {
  const rows = barsFor(stock), byDate = new Map(rows.map(r => [r?.date, r]));
  if (byDate.size !== rows.length) return 'missing';
  const complete = r => r?.complete === true && !r.missingSession && positive(r.close) && positive(r.volume);
  const current = byDate.get(date);
  if (!complete(current) || !sameQuote(current.close, stock.price)) return 'missing';
  for (const item of [{date:record.triggerDate, close:record.triggerClose}, ...record.checks]) {
    const row = byDate.get(item.date);
    if (!complete(row)) return 'missing';
    if (!sameQuote(row.close, item.close)) return 'revised';
  }
  return 'ok';
}

function finish(record, date, state, reason) {
  return {...record, state, lastCheckedDate:date, pendingDate:null, endReason:reason};
}

function advanceRecord(record, batch, signals, observedAt) {
  if (terminal(record) || record.lastCheckedDate > batch.date) return record;
  const {date, sessions} = batch, start = sessions.indexOf(record.triggerDate);
  if (start < 0) return {...record, pendingDate:date};
  const elapsed = sessions.length - 1 - start;
  if (elapsed > HOLD_SESSIONS) return finish(record, date, 'expired', record.confirmationDate
    ? '已进入下一收盘批次，原提醒已归档。' : '三个交易日的核验窗口已结束，未取得完整确认。');
  const stock = batch.bySymbol.get(record.symbol);
  if (!usableStock(stock, batch, record.triggerDate)) return {...record, pendingDate:date};
  const quotes = checkedQuotes(stock, record, date);
  if (quotes === 'revised') return finish(record, date, 'ended', '原先核验过的收盘数据已修订，停止沿用这条提醒。');
  if (quotes !== 'ok') return {...record, pendingDate:date};
  if (elapsed === 0) {
    const signal = signals.get(record.symbol);
    if (!signal || ['breakout','invalidation','triggerVolume','priorAverageVolume'].some(k => signal[k] !== record[k]))
      return finish(record, date, 'ended', '触发日条件已修订，停止沿用原判断。');
    return {...record, pendingDate:null};
  }
  if (stock.price <= record.invalidation) return finish(record, date, 'ended', '完整收盘触及原失效价，停止跟踪。');
  if (stock.price < record.breakout) return finish(record, date, 'ended', '完整收盘跌回原突破位下方，守位中断。');
  if (record.pendingDate && record.pendingDate < date) return {...record, pendingDate:record.pendingDate};
  if (record.checks.some(c => c.date === date)) return {...record, pendingDate:null};
  // A later mini-chart may show a missed close; it cannot substitute for that day's published check.
  if (record.heldDays !== elapsed - 1 || (record.checks.at(-1)?.date ?? record.triggerDate) !== sessions.at(-2))
    return {...record, pendingDate:record.pendingDate ?? sessions[start + record.heldDays + 1]};
  const checks = [...record.checks, {date, close:stock.price, marketGeneratedAt:batch.generatedAt}];
  const next = {...record, checks, heldDays:checks.length, lastCheckedDate:date, pendingDate:null};
  return checks.length === HOLD_SESSIONS
    ? {...next, state:'confirmed', confirmationDate:date, confirmedAt:observedAt} : next;
}

export function advanceBuyReminders(previousLedger, context) {
  const previous = previousLedger ?? {version:1, records:[]};
  if (!validBuyReminderLedger(previous)) throw Error('买前提醒历史无法核验');
  const batch = currentBatch(context);
  if (!batch) return previous;
  const observedAt = context.now.toISOString(), signals = new Map();
  for (const row of batch.rows) {
    const signal = triggerFor(row, batch, context.details);
    if (signal) signals.set(row.stock.symbol, signal);
  }
  const records = previous.records.map(record => advanceRecord(record, batch, signals, observedAt));
  const open = new Set(records.filter(r => !terminal(r)).map(r => r.symbol));
  const known = new Set(records.map(r => r.id));
  for (const [symbol, signal] of signals) {
    const id = symbol + '@' + batch.date;
    if (known.has(id) || open.has(symbol)) continue;
    const stock = batch.bySymbol.get(symbol);
    records.push({id, symbol, name:stock.name || symbol, triggerDate:batch.date, ...signal,
      firstSeenAt:observedAt, marketGeneratedAt:batch.generatedAt, scoreVersion:SCORE_VERSION,
      state:'tracking', lastCheckedDate:batch.date, heldDays:0, checks:[], pendingDate:null,
      confirmationDate:null, confirmedAt:null, endReason:null});
  }
  return {version:1, records};
}

function evidenceIsCurrent(record, batch) {
  const stock = batch.bySymbol.get(record.symbol), start = batch.sessions.indexOf(record.triggerDate);
  return start >= 0 && record.lastCheckedDate === batch.date && !record.pendingDate
    && batch.sessions.length - 1 - start === record.heldDays
    && record.checks.every((c,i) => c.date === batch.sessions[start + i + 1])
    && usableStock(stock, batch, record.triggerDate) && checkedQuotes(stock, record, batch.date) === 'ok';
}

export function buyReminderView(ledger, context) {
  const batch = currentBatch(context);
  const valid = validBuyReminderLedger(ledger);
  const view = {status:'unavailable', message:'提醒数据待核对，暂时无法判断。', ready:[], tracking:[], paused:[], history:[]};
  if (!valid) return view;
  const {news, acknowledged, now} = context;
  for (const record of [...ledger.records].reverse()) {
    const read = Boolean(acknowledged && Object.hasOwn(acknowledged, record.id) && acknowledged[record.id]);
    const add = (group, displayReason) => view[group].push({...record, displayReason, read});
    if (terminal(record)) { add('history', record.endReason); continue; }
    if (record.confirmationDate && batch?.date > record.confirmationDate) {
      add('history', '原确认已过本次收盘有效期。'); continue;
    }
    if (!batch || !evidenceIsCurrent(record, batch)) {
      add('paused', '当期行情、连续交易日或原始价格口径待核对，暂停提醒。'); continue;
    }
    const hit = Array.isArray(news?.events) && Array.isArray(news.coveredMarkets) ? newsImpact(news, record.symbol) : null;
    if (hit && (hit.status !== 'none' || hit.hold === true)) {
      add('paused', '有相关公告待复核' + (hit.item?.title ? ' · ' + hit.item.title : '。')); continue;
    }
    if (record.state === 'tracking') {
      add('tracking', '已放量触及原突破位，随后完整收盘已守住 ' + record.heldDays + '/3 日。'); continue;
    }
    if (!hit || !hasCurrentIssuerCheck(news, record.symbol, now.getTime())) {
      add('paused', '三个收盘日已守位，最新个股公告待核对。'); continue;
    }
    add('ready', '放量突破后连续三个交易日收盘守住原突破位，已核查最新个股公告。');
  }
  if (batch) {
    view.status = view.ready.length ? 'ready' : 'waiting';
    view.message = view.ready.length ? '以下股票满足买前复核提醒条件。'
      : view.paused.length ? '还有数据或公告需要核对，当前没有可发出的买前提醒。' : '当前可核验范围内暂无已确认的买前提醒。';
  }
  return view;
}
