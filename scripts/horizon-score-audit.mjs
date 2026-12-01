import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildHorizonResearch, HORIZON_SCORE_VERSION } from '../horizon-score.js';
import { priceLevels } from '../lib/price-levels.js';

const positive = value => Number.isFinite(value) && value > 0;
const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const columns = ['open', 'high', 'low', 'close'];
const decisions = [
  { id: 'development', first: '2021-01-01', last: '2023-12-31' },
  { id: 'selection', first: '2024-01-01', last: '2024-12-31' },
  { id: 'later2025', first: '2025-01-01', last: '2025-12-31' },
];
const horizons = [
  { id: 'short5', period: 'short', days: 5 },
  { id: 'short10', period: 'short', days: 10 },
  { id: 'medium20', period: 'medium', days: 20 },
  { id: 'medium60', period: 'medium', days: 60 },
];
const retry = 5, slots = 6, cost = .003;
const shortlist = ['refinedTies', 'strictEvidence', 'confirmed'];
const methodNames = ['current', ...shortlist, 'currentTop1', 'currentAll', 'strength', 'poolReference'];
const isSplit = action => ['splits', 'split'].includes(action.type);
const complete = (row, volume = true) => row && columns.every(key => positive(row[key]))
  && row.high >= Math.max(row.open, row.close, row.low)
  && row.low <= Math.min(row.open, row.close, row.high)
  && (!volume || positive(row.volume));
const codeOrder = (a, b) => a.symbol.localeCompare(b.symbol);
const assetReturn = (start, end) => end / start - 1;
const adjusted = (row, key) => positive(row?.adjustmentFactor) && positive(row?.[key]) ? row[key] * row.adjustmentFactor : null;
const withinRange = (x, a, b) => x >= a && x <= b;

export function prepareSeries(series, sessions, protocol) {
  const validDates = new Set(sessions);
  const symbols = new Set([...protocol.universe.map(stock => stock.symbol), protocol.benchmark]);
  const out = new Map();
  for (const asset of series) {
    if (!symbols.has(asset.symbol) || out.has(asset.symbol)) throw Error('Unsupported or duplicate asset in frozen series');
    if (!Array.isArray(asset.rows) || !Array.isArray(asset.actions)) throw Error('Frozen rows or actions missing');
    const dated = new Map();
    for (const row of asset.rows) {
      if (row.date >= protocol.sealedTestFrom || row.date < protocol.requestFrom) throw Error('Sealed or out-of-range data received');
      if (dated.has(row.date)) throw Error('Duplicate dates in frozen series');
      dated.set(row.date, row);
    }
    const actions = asset.actions.map(action => {
      if (!validDates.has(action.date)) {
        if (typeof action.date !== 'string' || action.date >= protocol.sealedTestFrom || action.date < protocol.requestFrom) throw Error('Invalid or sealed corporate action');
      }
      return action;
    });
    const unexpected = [...dated.keys()].filter(date => !validDates.has(date));
    out.set(asset.symbol, { symbol: asset.symbol, bars: sessions.map(date => dated.get(date) || null), actions, unexpected });
  }
  return out;
}

export function asOfStock(asset, sessions, index) {
  const through = sessions[index], anchor = asset.bars[index]?.adjustmentFactor;
  if (!positive(anchor)) return null;
  const start = Math.max(0, index - 119);
  const data = { state: 'ok', complete: true, dataThrough: through, expectedThrough: through,
    corporateActions: asset.actions.filter(action => action.date <= through) };
  const last60From = sessions[Math.max(0, index - 59)];
  if (data.corporateActions.some(action => isSplit(action) && action.date >= last60From)
      || asset.unexpected?.some(date => date >= last60From && date <= through)) return null;
  const history = asset.bars.slice(start, index + 1).map((row, i) => {
    if (!row || !positive(row.adjustmentFactor)) return { date: sessions[start + i], complete: true, missingSession: true };
    const factor = row.adjustmentFactor / anchor, result = { ...row, complete: true };
    for (const key of columns) result[key] = positive(row[key]) ? row[key] * factor : null;
    return result;
  });
  const last60 = history.slice(-60);
  if (last60.length !== 60 || !last60.every(row => complete(row))) return null;
  const levels = priceLevels(history);
  if (levels.state !== 'ok') return null;
  return { symbol: asset.symbol, history, levels, data, dataThrough: through };
}

function onePrice(row) { return Math.abs(row.high - row.low) < .005; }
function limitLikeOpen(row, previous, changedScale) {
  return !changedScale && complete(previous, false) && row.high - row.open < .005
    && assetReturn(previous.close, row.open) >= .049;
}
function limitLikeClose(row, previous, changedScale) {
  return !changedScale && complete(previous, false) && row.close - row.low < .005
    && assetReturn(previous.close, row.close) <= -.049;
}
export function outcome(asset, index, hold, benchmark, { recordAdverse = false } = {}) {
  const entryIndex = index + 1, entry = asset.bars[entryIndex], start = adjusted(entry, 'open');
  if (!complete(entry) || !positive(start)) return { state: 'notEntered', reason: 'entry_bar_unavailable' };
  const changedAtEntry = asset.actions.some(action => action.date === entry.date);
  if (asset.actions.some(action => isSplit(action) && action.date === entry.date)) {
    return { state: 'notEntered', reason: 'split_at_entry' };
  }
  if (onePrice(entry) || limitLikeOpen(entry, asset.bars[index], changedAtEntry)) {
    return { state: 'notEntered', reason: 'open_price_lock_proxy' };
  }
  const exitIndex = index + hold;
  for (let k = exitIndex; k <= exitIndex + retry; k++) {
    const row = asset.bars[k], end = adjusted(row, 'close');
    if (!complete(row) || !positive(end) || onePrice(row) ||
        limitLikeClose(row, asset.bars[k - 1], asset.actions.some(action => action.date === row.date))) continue;
    if (asset.actions.some(action => isSplit(action) && action.date > entry.date && action.date <= row.date)) {
      return { state: 'unresolved', reason: 'split_while_held' };
    }
    const benchmarkOpen = benchmark?.bars[entryIndex], benchmarkClose = benchmark?.bars[k];
    const benchmarkEntry = complete(benchmarkOpen, false) ? benchmarkOpen.open : null;
    const benchmarkExit = complete(benchmarkClose, false) ? benchmarkClose.close : null;
    const trackedLows = recordAdverse ? asset.bars.slice(entryIndex, k + 1).map(bar =>
      complete(bar) ? adjusted(bar, 'low') : null) : [];
    const adverse = trackedLows.length && trackedLows.every(positive) ? Math.min(...trackedLows) / start - 1 : null;
    return {
      ...(recordAdverse ? { adverse } : {}),
      state: 'completed', gross: assetReturn(start, end), delayed: k > exitIndex,
      indexGross: positive(benchmarkEntry) && positive(benchmarkExit) ? assetReturn(benchmarkEntry, benchmarkExit) : null,
    };
  }
  return { state: 'unresolved', reason: 'exit_not_verified_after_five_retries' };
}

function rankStock(stock, period, id) {
  const c = Object.fromEntries(period.components.map(part => [part.id, part]));
  const bar = stock.history.at(-1), before = stock.history.slice(-21, -1);
  const strength = assetReturn(stock.history.at(-61).close, bar.close);
  if (id === 'short') {
    const volumeRatio = c.volumeDry.value, compression = c.compression.value, gap = c.nearBreakout.value;
    const strict = c.volumeDry.points > 0 && c.compression.points > 0 && c.lowHeld.points > 0 && c.nearBreakout.points > 0;
    const confirmed = strict && bar.close >= stock.levels.breakout
      && bar.volume >= 1.5 * average(before.map(row => row.volume));
    return { symbol: stock.symbol, score: period.score, candidate: period.reviewCandidate, strength,
      tie: -(Math.abs(gap) + .05 * compression.widthFraction + .01 * volumeRatio), strict, confirmed };
  }
  const level = c.trend.value, position = c.position.value, risk = c.pathRisk.value;
  return { symbol: stock.symbol, score: period.score, candidate: period.reviewCandidate, strength,
    tie: -Math.abs(position) + .25 * risk,
    strict: level.close > level.ma20 && withinRange(position, 0, .08) && c.strength.value.ma60Slope20 > 0
      && c.participation.points > 0 && c.pathRisk.points > 0,
    confirmed: false };
}

const featureOrder = (a, b) => b.score - a.score || b.tie - a.tie || codeOrder(a, b);
function selections(ranked, period) {
  const current = ranked.filter(x => x.candidate).sort((a, b) => b.score - a.score || codeOrder(a, b));
  const refined = [...current].sort(featureOrder);
  return {
    current: current.slice(0, slots),
    refinedTies: refined.slice(0, slots),
    strictEvidence: refined.filter(x => x.strict).slice(0, slots),
    confirmed: period === 'short' ? refined.filter(x => x.confirmed).slice(0, slots) : [],
    currentTop1: current.slice(0, 1),
    currentAll: current,
    strength: [...ranked].sort((a, b) => b.strength - a.strength || codeOrder(a, b)).slice(0, slots),
    poolReference: ranked,
  };
}

function metrics() {
  const summary = { selected: 0, completed: 0, notEntered: 0, unresolved: 0, delayed: 0, signalDays: 0,
    grossUp: 0, netUp: 0, netUp60: 0, grossSum: 0, netSum: 0, benchmarkMatched: 0, benchmarkBeaten: 0,
    benchmarkDifference: 0, reasons: {}, returns: [], cashDay: 0, portfolioDayUnresolved: 0, timeline: [],
    blockPlanned: 0, blockMeasured: 0, blockEquity: 1, blockPeak: 1, blockDrawdown: 0, stockCount: new Set() };
  return summary;
}
function accumulate(m, picks, getOutcome, { date, block, budget }) {
  let dayNet = 0, unresolved = 0, completed = 0;
  if (picks.length) m.signalDays++;
  m.selected += picks.length;
  for (const pick of picks) {
    m.stockCount.add(pick.symbol);
    const out = getOutcome(pick.symbol);
    m[out.state]++;
    if (out.reason) m.reasons[out.reason] = (m.reasons[out.reason] || 0) + 1;
    if (out.state === 'unresolved') unresolved++;
    if (out.state !== 'completed') continue;
    completed++;
    const net = out.gross - cost;
    dayNet += net;
    m.grossSum += out.gross; m.netSum += net;
    m.grossUp += Number(out.gross > 0); m.netUp += Number(net > 0); m.netUp60 += Number(out.gross > .006);
    m.delayed += Number(out.delayed);
    if (out.indexGross !== null) {
      m.benchmarkMatched++;
      const diff = net - (out.indexGross - cost);
      m.benchmarkBeaten += Number(diff > 0);
      m.benchmarkDifference += diff;
    }
  }
  m.returns.push(completed ? dayNet / completed : null);
  const returnOnSlots = unresolved ? null : budget ? dayNet / budget : 0;
  m.timeline.push({ date, value: returnOnSlots });
  if (unresolved) m.portfolioDayUnresolved++;
  else if (!completed) m.cashDay++;
  if (block) {
    m.blockPlanned++;
    if (returnOnSlots !== null) {
      m.blockMeasured++;
      m.blockEquity *= 1 + returnOnSlots;
      m.blockPeak = Math.max(m.blockPeak, m.blockEquity);
      m.blockDrawdown = Math.min(m.blockDrawdown, m.blockEquity / m.blockPeak - 1);
    }
  }
}

function reportMetric(m) {
  const ratio = (x, y) => y ? x / y : null;
  const blockComplete = m.blockPlanned > 0 && m.blockMeasured === m.blockPlanned;
  return { selected: m.selected, completed: m.completed, notEntered: m.notEntered, unresolved: m.unresolved,
    delayed: m.delayed, signalDays: m.signalDays, stockCount: m.stockCount.size,
    grossUpRate: ratio(m.grossUp, m.completed), netUpRate30bps: ratio(m.netUp, m.completed), netUpRate60bps: ratio(m.netUp60, m.completed),
    meanGross: ratio(m.grossSum, m.completed), meanNet30bps: ratio(m.netSum, m.completed),
    signalDayMeanNet30bps: average(m.returns.filter(x => x !== null)), benchmarkMatched: m.benchmarkMatched,
    beatIndexRate: ratio(m.benchmarkBeaten, m.benchmarkMatched), meanExcessVsIndex: ratio(m.benchmarkDifference, m.benchmarkMatched),
    fixedSlotMean: average(m.timeline.map(x => x.value).filter(x => x !== null)),
    daysWithUnresolvedPositions: m.portfolioDayUnresolved, simulatedCashDays: m.cashDay, reasons: m.reasons,
    nonoverlap: { blocks: m.blockPlanned, measuredBlocks: m.blockMeasured, return: blockComplete ? m.blockEquity - 1 : null,
      blockBoundaryDrawdown: blockComplete ? m.blockDrawdown : null } };
}

export function pairedInterval(strategy, reference, blockLength) {
  const values = strategy.map((row, i) => {
    const peer = reference[i];
    if (row.date !== peer?.date) throw Error('Misaligned comparison dates');
    return row.value === null || peer.value === null ? null : row.value - peer.value;
  });
  const observed = values.filter(x => x !== null);
  const blocks = Math.floor(values.length / blockLength);
  const result = { mean: average(observed), pairedDates: observed.length, blockLength, approximateBlocks: blocks, low: null, high: null };
  if (blocks < 3 || observed.length < 20) return result;
  let state = 20261201, samples = [];
  for (let rep = 0; rep < 1000; rep++) {
    let count = 0, sum = 0;
    for (let offset = 0; offset < values.length; offset += blockLength) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      const start = Math.floor((state >>> 0) / 4294967296 * values.length);
      for (let j = 0; j < Math.min(blockLength, values.length - offset); j++) {
        const value = values[(start + j) % values.length];
        if (value !== null) { count++; sum += value; }
      }
    }
    if (count) samples.push(sum / count);
  }
  samples = samples.sort((a, b) => a - b);
  return samples.length >= 950 ? { ...result, low: samples[Math.floor(.025 * samples.length)], high: samples[Math.floor(.975 * samples.length)] } : result;
}

function runSegment(assets, sessions, protocol, segment) {
  const benchmark = assets.get(protocol.benchmark);
  const start = sessions.findIndex(date => date >= segment.first);
  const end = sessions.findLastIndex(date => date <= segment.last);
  const byHorizon = Object.fromEntries(horizons.map(h => [h.id, {
    dates: 0, scoreableStockDays: 0, quarterMetrics: new Map(),
    methods: Object.fromEntries(methodNames.filter(method => method !== 'confirmed' || h.period === 'short').map(method => [method, metrics()])),
  }]));
  for (let i = start; i <= end - 5 - retry; i++) {
    const date = sessions[i], day = { short: [], medium: [] };
    const asOf = date + 'T16:30:00+08:00';
    for (const [symbol, asset] of assets) {
      if (symbol === protocol.benchmark) continue;
      const stock = asOfStock(asset, sessions, i);
      if (!stock) continue;
      const score = buildHorizonResearch(stock, null, { asOf });
      for (const id of ['short', 'medium']) {
        const period = score.periods[id];
        if (period.state === 'ok') day[id].push(rankStock(stock, period, id));
      }
    }
    for (const h of horizons) {
      if (i + h.days + retry > end) continue;
      const bucket = byHorizon[h.id], ranked = day[h.period], picks = selections(ranked, h.period);
      bucket.dates++;
      bucket.scoreableStockDays += ranked.length;
      const quarter = date.slice(0, 4) + 'Q' + Math.ceil(Number(date.slice(5, 7)) / 3);
      if (!bucket.quarterMetrics.has(quarter)) {
        bucket.quarterMetrics.set(quarter, Object.fromEntries(Object.keys(bucket.methods).map(method => [method, metrics()])));
      }
      const outcomes = new Map();
      const getOutcome = symbol => {
        if (!outcomes.has(symbol)) outcomes.set(symbol, outcome(assets.get(symbol), i, h.days, benchmark));
        return outcomes.get(symbol);
      };
      for (const [method, m] of Object.entries(bucket.methods)) {
        const chosen = picks[method];
        const config = { date, block: (i - start) % (h.days + retry) === 0,
          budget: method === 'currentAll' || method === 'poolReference' ? chosen.length : method === 'currentTop1' ? 1 : slots };
        accumulate(m, chosen, getOutcome, config);
        accumulate(bucket.quarterMetrics.get(quarter)[method], chosen, getOutcome, { ...config, block: false });
      }
    }
  }
  return Object.fromEntries(horizons.map(h => {
    const x = byHorizon[h.id], blockLength = Math.max(10, h.days + retry);
    const methods = Object.fromEntries(Object.entries(x.methods).map(([name, metric]) => [name, {
      ...reportMetric(metric),
      vsCurrent: name === 'current' ? null : pairedInterval(metric.timeline, x.methods.current.timeline, blockLength),
      vsPool: pairedInterval(metric.timeline, x.methods.poolReference.timeline, blockLength),
      quarters: Object.fromEntries([...x.quarterMetrics].map(([q, part]) => [q, {
        completed: part[name].completed, meanNet30bps: reportMetric(part[name]).meanNet30bps,
        fixedSlotMean: reportMetric(part[name]).fixedSlotMean,
      }])),
    }]));
    return [h.id, { dates: x.dates, scoreableStockDays: x.scoreableStockDays, methods }];
  }));
}

export function chooseTuning(development, selection, id) {
  const ranked = shortlist.filter(name => {
    const d = development[id].methods[name], v = selection[id].methods[name], baseline = selection[id].methods.current;
    return d && v && d.completed >= 100 && v.completed >= 45 && v.signalDays >= 20
      && v.selected > 0 && v.unresolved / v.selected <= .05
      && d.vsCurrent.mean > 0 && v.vsCurrent.low > 0 && v.fixedSlotMean > Math.max(0, baseline.fixedSlotMean);
  }).sort((a, b) => selection[id].methods[b].vsCurrent.mean - selection[id].methods[a].vsCurrent.mean || a.localeCompare(b));
  return ranked[0] || null;
}

function main() {
  const [folder, output = 'score-audit-out'] = process.argv.slice(2);
  if (!folder || process.env.DATABASE_URL) throw Error('Verified frozen source folder required, and no database');
  const read = filename => JSON.parse(fs.readFileSync(folder + '/' + filename, 'utf8'));
  const protocol = read('protocol.json'), calendar = read('calendar.json');
  const sessions = calendar.sessions, series = read('series.json');
  if (protocol.id !== 'allen-long-history-development-20261110-v2' || protocol.sealedTestFrom !== '2026-01-01'
      || protocol.universe.length !== 240 || new Set(protocol.universe.map(x => x.symbol)).size !== 240
      || sessions.length !== 1455 || sessions[0] !== '2020-01-02' || sessions.at(-1) !== '2025-12-31'
      || sessions.some((date, index) => index > 0 && date <= sessions[index - 1])) throw Error('Unexpected frozen protocol or calendar');
  const assets = prepareSeries(series, sessions, protocol);
  if (!assets.has(protocol.benchmark)) throw Error('Frozen benchmark data missing');
  fs.mkdirSync(output, { recursive: false });
  const development = runSegment(assets, sessions, protocol, decisions[0]);
  const selection = runSegment(assets, sessions, protocol, decisions[1]);
  const tuning = Object.fromEntries(horizons.map(h => [h.id, chooseTuning(development, selection, h.id)]));
  fs.writeFileSync(output + '/locked-before-2025.json', JSON.stringify(tuning, null, 2) + '\n', { flag: 'wx' });
  console.log('SCORE_TUNING_LOCK ' + JSON.stringify(tuning));
  console.log('SCORE_FROZEN_COVERAGE ' + JSON.stringify({ requested: protocol.universe.length, received: assets.size - 1, benchmark: protocol.benchmark }));
  const later = runSegment(assets, sessions, protocol, decisions[2]);
  const evidenceForChange = Object.fromEntries(horizons.map(({id}) => {
    const name = tuning[id], trial = name ? later[id].methods[name] : null;
    return [id, Boolean(trial && trial.completed >= 45 && trial.signalDays >= 20
      && trial.unresolved / trial.selected <= .05 && trial.fixedSlotMean > 0 && trial.vsCurrent.low > 0
      && Number.isFinite(trial.nonoverlap.blockBoundaryDrawdown)
      && Number.isFinite(later[id].methods.current.nonoverlap.blockBoundaryDrawdown)
      && trial.nonoverlap.blockBoundaryDrawdown >= later[id].methods.current.nonoverlap.blockBoundaryDrawdown)];
  }));
  const report = { version: 1, scoreVersion: HORIZON_SCORE_VERSION, sampleStocks: protocol.universe.length,
    receivedStocks: assets.size - 1, sourceRun: 42733142406, sourceArtifact: 13726081098, sourceCommit: process.env.GITHUB_SHA ?? null,
    cuts: decisions, horizons, permanent2026HoldoutOpened: false, forwardSignalEvidence: false,
    current: { researchFloor: 70, homepageSlots: slots, tieBreak: 'symbol' },
    costsBps: [30, 60], retryExitSessions: retry, tuning, evidenceForChange, development, selection, later2025: later,
    long: { state: 'insufficient', reason: 'no_as_of_report_archive_and_live_signals_immature', evaluated: 0, accuracy: null },
  };
  fs.writeFileSync(output + '/report.json', JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  const take = m => ({ n: m.completed, selected: m.selected, enteredButUnresolved: m.unresolved, notEntered: m.notEntered,
    grossUp: m.grossUpRate, netUp30: m.netUpRate30bps, netUp60: m.netUpRate60bps, meanNet: m.meanNet30bps,
    beatsIndex: m.beatIndexRate, meanExcess: m.meanExcessVsIndex, meanSlots: m.fixedSlotMean,
    dd: m.nonoverlap.blockBoundaryDrawdown, blocks: m.nonoverlap.blocks, pairedPool: m.vsPool, pairedCurrent: m.vsCurrent });
  const pct = n => Number.isFinite(n) ? (100 * n).toFixed(2) + '%' : '未核验';
  const lines = ['## 网站现行评分的历史自测（2025 年）', '',
    '冻结样本取得行情 ' + (assets.size - 1) + '／' + protocol.universe.length + ' 只。每日取网站评分前六只。使用次日开盘和计划退出日收盘估算。', '',
    '| 计划持有 | 模拟完成／入选 | 上涨比例 | 扣 0.30% 后盈利比例 | 扣费平均收益 | 每笔较同期间沪指 |',
    '|---|---:|---:|---:|---:|---:|'];
  for (const {id,days} of horizons) {
    const m = later[id].methods.current;
    lines.push('| ' + days + ' 个交易日 | ' + m.completed + '／' + m.selected + ' | ' + pct(m.grossUpRate) + ' | ' + pct(m.netUpRate30bps) + ' | ' + pct(m.meanNet30bps) + ' | ' + pct(m.meanExcessVsIndex) + ' |');
  }
  lines.push('', '候选规则按 2021–2023 年和 2024 年的表现锁定后检查 2025 年。超过原版的要求包含净收益、日期区间、样本量和模拟回撤。',
    '', '| 持有期 | 用早期资料锁定的候选 | 2025 年通过调整门槛 |', '|---|---|---|');
  const labels = { refinedTies: '同分按证据排序', strictEvidence: '提高证据门槛', confirmed: '等放量确认' };
  for (const {id,days} of horizons) lines.push('| ' + days + ' 日 | ' + (labels[tuning[id]] || '无') + ' | ' + (evidenceForChange[id] ? '通过' : '未通过') + ' |');
  lines.push('', '完整统计包含失败、延期、未决退出、分季表现、60 基点成本、基准及回撤。固定股票样本不代表历史全市场。日线不能核实实际成交。',
    '', '长期评分缺历史当期财报，线上首批记录尚未到期。2026 封存历史未读取。');
  const markdown = lines.join('\n') + '\n';
  fs.writeFileSync(output + '/summary.md', markdown, { flag: 'wx' });
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  for (const id of Object.keys(later)) {
    const x = later[id], summaries = Object.fromEntries(Object.entries(x.methods).map(([k, m]) => [k, take(m)]));
    console.log('SCORE_AUDIT_RESULT ' + JSON.stringify({ id, dates: x.dates, scoreableStockDays: x.scoreableStockDays,
      selection: Object.fromEntries(Object.entries(selection[id].methods).map(([k, m]) => [k, { n: m.completed, meanSlots: m.fixedSlotMean, pairedCurrent: m.vsCurrent }])),
      later: summaries, tuning: tuning[id], evidenceForChange: evidenceForChange[id] }));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
