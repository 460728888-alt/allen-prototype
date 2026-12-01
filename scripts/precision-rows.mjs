import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildHorizonResearch } from '../horizon-score.js';
import { prepareSeries, asOfStock, outcome } from './horizon-score-audit.mjs';

const partitions = {
  train: ['2021-01-01', '2022-12-31'],
  tune: ['2023-01-01', '2023-12-31'],
  check: ['2024-01-01', '2024-12-31'],
  review: ['2025-01-01', '2025-12-31'],
};
const keys = [
  'date', 'symbol', 'partition', 'eligible', 'confirmed', 'score', 'strength', 'priorRise', 'pullback',
  'volumeRatio', 'rangeRatio', 'width', 'gap', 'held', 'ret1', 'ret5', 'ret20', 'relative20', 'ma20Distance',
  'dayVolumeRatio', 'index5', 'index20', 'breadth', 'outcome', 'gross', 'indexGross', 'delayed', 'adverse',
];
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const ret = (start, end) => Number.isFinite(start) && start > 0 && Number.isFinite(end) && end > 0 ? end / start - 1 : null;
const safeNumber = x => typeof x === 'number' && Number.isFinite(x);
const positive = x => safeNumber(x) && x > 0;
const closeAt = (asset, i) => asset.bars[i]?.close ?? null;
const format = x => x === true ? '1' : x === false ? '0' : x === null || x === undefined ? '' : String(x);
const partFor = date => Object.keys(partitions).find(id => date >= partitions[id][0] && date <= partitions[id][1]);

function partOf(period) {
  return Object.fromEntries(period.components.map(component => [component.id, component]));
}

export function previousFormation(stock, period) {
  if (period.state !== 'ok' || period.reviewCandidate !== true) return null;
  const c = partOf(period);
  if (!['volumeDry', 'compression', 'lowHeld', 'nearBreakout'].every(id => c[id].points > 0)) return null;
  return { date: stock.dataThrough, breakout: stock.levels.breakout, invalidation: stock.levels.invalidation };
}

export function confirmsPriorFormation(stock, yesterday, previousDate) {
  if (!yesterday || yesterday.date !== previousDate || !positive(yesterday.breakout) || !positive(yesterday.invalidation)) return false;
  const current = stock.history.at(-1), prior20 = stock.history.slice(-21, -1);
  if (prior20.length !== 20 || !prior20.every(bar => positive(bar.volume))) return false;
  if (stock.data.corporateActions.some(event => event.date > previousDate && event.date <= current.date)) return false;
  return current.close >= yesterday.breakout && current.close > yesterday.invalidation
    && current.volume >= 1.5 * mean(prior20.map(bar => bar.volume));
}

function dailyFeatures(stock, period, indexFeatures, previous, previousDate) {
  if (period.state !== 'ok') return null;
  const bars = stock.history, close = bars.at(-1).close;
  const c = partOf(period), ret20 = ret(bars.at(-21).close, close);
  const recent20 = bars.slice(-20);
  return {
    symbol: stock.symbol, eligible: period.reviewCandidate, confirmed: confirmsPriorFormation(stock, previous, previousDate),
    score: period.score, strength: ret(bars.at(-61).close, close), priorRise: c.priorTrend.value.priceRise,
    pullback: c.pullback.value.fraction, volumeRatio: c.volumeDry.value, rangeRatio: c.compression.value.rangeRatio,
    width: c.compression.value.widthFraction, gap: c.nearBreakout.value, held: c.lowHeld.value,
    ret1: ret(bars.at(-2).close, close), ret5: ret(bars.at(-6).close, close), ret20,
    relative20: safeNumber(indexFeatures.index20) ? ret20 - indexFeatures.index20 : null,
    ma20Distance: ret(mean(recent20.map(bar => bar.close)), close),
    dayVolumeRatio: bars.at(-1).volume / mean(bars.slice(-21, -1).map(bar => bar.volume)), ...indexFeatures,
  };
}

function main() {
  const [directory, output] = process.argv.slice(2);
  if (!directory || !output || process.env.DATABASE_URL) throw Error('Frozen data and isolated output folder required');
  const read = filename => JSON.parse(fs.readFileSync(directory + '/' + filename, 'utf8'));
  const protocol = read('protocol.json'), { sessions } = read('calendar.json');
  if (protocol.id !== 'allen-long-history-development-20261110-v2' || protocol.sealedTestFrom !== '2026-01-01'
      || protocol.universe.length !== 240 || new Set(protocol.universe.map(x => x.symbol)).size !== 240
      || sessions.length !== 1455 || sessions[0] !== '2020-01-02' || sessions.at(-1) !== '2025-12-31'
      || sessions.some((date, i) => i > 0 && date <= sessions[i - 1])) throw Error('Unexpected frozen protocol or calendar');
  const assets = prepareSeries(read('series.json'), sessions, protocol), benchmark = assets.get(protocol.benchmark);
  if (!benchmark) throw Error('Frozen benchmark missing');
  const stocks = [...assets].filter(([symbol]) => symbol !== protocol.benchmark);
  const datesByPartition = Object.fromEntries(Object.keys(partitions).map(key => [key, []]));
  const coverage = Object.fromEntries(Object.keys(partitions).map(key => [key, { usableShort: 0, currentCandidates: 0, sequentialConfirmations: 0, rows: 0 }]));
  const metadata = { datesByPartition, coverage, sourceRun: 42733142406, sourceArtifact: 13726081098,
    requested: protocol.universe.length, received: stocks.length, excludedFinalTest: true };
  fs.mkdirSync(output);
  const file = fs.openSync(output + '/signals.csv', 'wx');
  let prior = new Map();
  try {
    fs.writeSync(file, keys.join(',') + '\n');
    const start = sessions.findIndex(date => date >= partitions.train[0]);
    for (let i = start - 1; i < sessions.length; i++) {
      const date = sessions[i], partition = partFor(date);
      // The outcome can run through five delayed-exit sessions after the fifth session.
      const collect = partition && sessions[i + 10] && sessions[i + 10] <= partitions[partition][1];
      const indexFeatures = { index5: ret(closeAt(benchmark, i - 5), closeAt(benchmark, i)),
        index20: ret(closeAt(benchmark, i - 20), closeAt(benchmark, i)) };
      const candidates = [], nextPrior = new Map();
      let rising = 0, scoreable = 0;
      for (const [symbol, asset] of stocks) {
        const stock = asOfStock(asset, sessions, i);
        if (!stock) continue;
        const period = buildHorizonResearch(stock, null, { asOf: date + 'T16:30:00+08:00' }).periods.short;
        const formation = previousFormation(stock, period);
        if (formation) nextPrior.set(symbol, formation);
        if (!collect) continue;
        const row = dailyFeatures(stock, period, indexFeatures, prior.get(symbol), sessions[i - 1]);
        if (!row) continue;
        scoreable++;
        if (row.ma20Distance > 0) rising++;
        if (row.eligible || row.confirmed) candidates.push({ row, asset });
      }
      prior = nextPrior;
      if (!collect) continue;
      datesByPartition[partition].push(date);
      coverage[partition].usableShort += scoreable;
      const breadth = scoreable ? rising / scoreable : null;
      const results = [];
      for (const { row, asset } of candidates) {
        const result = outcome(asset, i, 5, benchmark, { recordAdverse: true });
        coverage[partition].rows++;
        coverage[partition].currentCandidates += Number(row.eligible);
        coverage[partition].sequentialConfirmations += Number(row.confirmed);
        const line = { date, partition, ...row, breadth, outcome: result.state,
          gross: result.gross, indexGross: result.indexGross, delayed: result.delayed, adverse: result.adverse };
        results.push(keys.map(key => format(line[key])).join(','));
      }
      if (results.length) fs.writeSync(file, results.join('\n') + '\n');
    }
  } finally { fs.closeSync(file); }
  fs.writeFileSync(output + '/meta.json', JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' });
  console.log('PRECISION_DATA ' + JSON.stringify({ ...metadata, datesByPartition: Object.fromEntries(
    Object.entries(datesByPartition).map(([id, dates]) => [id, dates.length])) }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
