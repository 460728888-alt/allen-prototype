import fs from 'node:fs';
import {collectOfficialFilings} from '../official-filing-source.js';
const symbols = ['600036.SS', '600519.SS', '688981.SS', '000858.SZ', '300750.SZ', '301029.SZ'];
const bundles = {};
for (const symbol of symbols) {
  const b = JSON.parse(fs.readFileSync(new URL('../data/research/' + symbol + '.json', import.meta.url), 'utf8'));
  if (b.symbol === symbol) bundles[symbol] = b;
}
const coverage = await collectOfficialFilings(bundles, symbols, {deadline: Date.now() + 40000});
const result = {coverage, bySymbol: Object.fromEntries(symbols.map(symbol => [symbol, bundles[symbol]?.financial?.reports.slice(0, 2).map(r =>
  ({period: r.reportDate, notice: r.noticeDate, state: r.officialFilingState, filing: r.officialFiling}))]))};
fs.mkdirSync('official-filing-evidence', {recursive: false});
fs.writeFileSync('official-filing-evidence/probe.json', JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
console.log('OFFICIAL_FILING_PROBE ' + JSON.stringify(result));
