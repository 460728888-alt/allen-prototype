import fs from 'node:fs';
import { normalizeStock } from '../market-build.js';
import { buildHorizonResearch } from '../horizon-score.js';
import { calendarExpectation } from '../lib/data-contract.js';
import { compareWindows, fetchTencent, fetchYahoo, fetchSinaFactors, yahooInputs } from './fallback-pilot.mjs';

const read = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const through = '2026-12-01', now = new Date(through + 'T16:30:00+08:00'), from = '2025-05-31';
const calendar = read('data/calendar.json');
const expectation = calendarExpectation(calendar, now);
if (!expectation.verified || expectation.expected !== through) throw Error('Frozen trading session not verified');
const dates = expectation.sessions.filter(day => day >= from && day <= through);
const context = { from, through, dates, now };
const proofs = read('baostock-evidence/raw-proof.json');

function convertIndependent(incoming) {
  const result = new Map();
  for (const [date, row] of Object.entries(incoming)) {
    if (row.tradestatus !== '1' || row.isST !== '0') continue;
    const [open, high, low, close, volume] = row.pricesAndShares;
    result.set(date, { date, open, high, low, close, volume, amount: row.amount });
  }
  return result;
}

function assembleQuote(original, raw, factors, chronology, count) {
  const selected = chronology.slice(-count);
  if (selected.length !== count) throw Error('Invalid verified window');
  const columns = ['open', 'high', 'low', 'close', 'volume'];
  const quote = Object.fromEntries(columns.map(name => [name, selected.map(date => raw.get(date)[name])]));
  return {
    ...original,
    timestamp: selected.map(date => Date.parse(date + 'T09:30:00+08:00') / 1000),
    indicators: { quote: [quote], adjclose: [{ adjclose: selected.map(date => raw.get(date).close * factors.values.get(date).factor) }] },
  };
}

function evaluate(symbol, chart, label, finance) {
  const { stock, detail } = normalizeStock({ symbol }, chart, { calendar, now, provider: label });
  const research = buildHorizonResearch(detail, finance, { asOf: now.toISOString() });
  return { qualityState: stock.data.state, reasons: stock.data.reasons, dataThrough: stock.dataThrough,
    price: stock.price, history: detail.history.length, levels: { state: stock.levels.state, breakout: stock.levels.breakout,
      invalidation: stock.levels.invalidation }, periods: Object.fromEntries(Object.entries(research.periods).map(([h, p]) =>
      [h, { state: p.state, score: p.score, reviewCandidate: p.reviewCandidate, reason: p.state === 'ok' ? null : p.reason }])) };
}

async function test(symbol, incoming) {
  const [tencent, yahooChart, sina] = await Promise.all([
    fetchTencent(symbol, context), fetchYahoo(symbol, context), fetchSinaFactors(symbol),
  ]);
  const yahoo = yahooInputs(yahooChart, context);
  if (!yahoo) throw Error('Missing independently checkable source factor');
  const second = convertIndependent(incoming);
  const proof = compareWindows({ context, tencent, eastmoney: second, yahoo, sina });
  const financePath = 'data/research/' + symbol + '.json';
  const finance = fs.existsSync(financePath) ? read(financePath) : null;
  const baseline = evaluate(symbol, yahooChart, 'Yahoo Finance', finance);
  if (proof.matchingActionSessions < 61) return { symbol, state: 'not_verified', baseline, proof };
  const candidateChart = assembleQuote(yahooChart, tencent, yahoo, dates, proof.matchingActionSessions);
  const candidate = evaluate(symbol, candidateChart, 'Shadow: Tencent raw; BaoStock price and volume; Yahoo and Sina factor check', finance);
  return { symbol, state: 'shadow_only', baseline, candidate, proof };
}

const stocks = [];
for (const [symbol, incoming] of Object.entries(proofs)) {
  if (!/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(symbol)) throw Error('Unexpected public security id');
  try { stocks.push(await test(symbol, incoming)); }
  catch (error) { stocks.push({ symbol, state: 'failed', reason: String(error.message).slice(0, 160) }); }
}
const summary = Object.fromEntries(['short', 'medium', 'long'].map(h => [h, {
  baseline: stocks.filter(s => s.baseline?.periods[h]?.state === 'ok').length,
  shadow: stocks.filter(s => s.candidate?.periods[h]?.state === 'ok').length,
  previouslyBlockedRecovered: stocks.filter(s => s.baseline?.qualityState !== 'ok' && s.candidate?.periods[h]?.state === 'ok').length,
}]));
const result = { through, sample: stocks.length, summary, liveFallbackEnabled: false, independentCorporateActionsAudit: false, stocks };
fs.writeFileSync('baostock-evidence/shadow-score.json', JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log('FALLBACK_SHADOW_SCORE ' + JSON.stringify(result));
