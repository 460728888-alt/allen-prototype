import {builderDataURL} from '../local-paths.js';
import fs from 'node:fs/promises';
import { assessData } from '../personal-domain.js';
import { reviewPublishedQuotes } from '../source-integrity-review.js';
import { applyCandidatePriceAudit } from '../candidate-price-review.js';
import { buildBuyReminderFeed } from '../buy-reminder-feed.js';

if (process.env.DATABASE_URL) throw Error('买前提醒只读取公开行情文件');
const folder = builderDataURL();
const file = new URL('buy-reminders.json', folder);
const read = async name => JSON.parse(await fs.readFile(new URL(name, folder), 'utf8'));
const [rawStatus, rawMarket, opportunities, calendar] = await Promise.all(
  ['status.json', 'market.json', 'opportunities.json', 'calendar.json'].map(read)
);
let previous;
try {
  previous = await read('buy-reminders.json');
} catch (error) {
  // Initialization is explicit and can never discard a present or corrupt file.
  if (error.code !== 'ENOENT' || !process.argv.includes('--initialize')) throw error;
  previous = null;
}
const now = new Date();
const reviewed = reviewPublishedQuotes(rawStatus, rawMarket);
const {market, status} = applyCandidatePriceAudit(reviewed.status, reviewed.market, opportunities, now);
const assessment = assessData(status, market, calendar, now);
const sameDay = new Set((previous?.ledger?.records ?? [])
  .filter(record => record.triggerDate === market?.dataThrough).map(record => record.symbol));
const details = {};
// Only possible trigger days need the original unrounded volume window. Follow-ups use the current verified close.
if (assessment.canJudge) {
  for (const stock of market.stocks) {
    if (stock.data?.state !== 'ok' || stock.dataThrough !== assessment.expectedThrough ||
        (stock.structure?.stage !== '向上突破待确认' && !sameDay.has(stock.symbol))) continue;
    if (!/^\d{6}\.(SS|SZ)$/.test(stock.symbol)) throw Error('触发股票代码无法核验');
    const detail = await read('stocks/' + stock.symbol + '.json');
    if (detail.symbol !== stock.symbol || detail.dataThrough !== stock.dataThrough ||
        detail.generatedAt !== market.generatedAt) throw Error('触发股票明细与收盘批次不一致');
    details[stock.symbol] = detail;
  }
}
const result = buildBuyReminderFeed(previous, {status, market, opportunities, assessment, calendar, details, now});
if (result !== previous) {
  const temp = new URL('buy-reminders.json.tmp-' + process.pid, folder);
  try {
    await fs.writeFile(temp, JSON.stringify(result) + '\n', {flag: 'wx'});
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, {force: true});
  }
}
const counts = {};
for (const row of result.ledger.records) counts[row.state] = (counts[row.state] || 0) + 1;
console.log('BUY_REMINDER_STATUS ' + JSON.stringify({
  dataThrough: result.dataThrough, generatedAt: result.generatedAt, marketGeneratedAt: result.marketGeneratedAt,
  changed: result !== previous, current: result.current.length, counts
}));
