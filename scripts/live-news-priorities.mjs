import {builderDataURL} from '../local-paths.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { HORIZONS, selectHorizonView } from '../opportunity-index.js';
import { applyCandidatePriceAudit } from '../candidate-price-review.js';
import { assessData, isCurrentResearchBatch } from '../personal-domain.js';
import { reviewPublishedQuotes } from '../source-integrity-review.js';

const validSymbol = symbol => typeof symbol === 'string' && /^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(symbol);
const readOptional = file => {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { return null; }
};

// Each collector run can check at most six issuers. Continue after the last group when more are waiting.
export function prioritizeIssuerLookups(confirmed, nearConfirmation, ranked, previousSymbols = []) {
  const selected = new Set();
  for (const list of [confirmed, nearConfirmation, ranked]) {
    const group = [...new Set(list)].filter(symbol => validSymbol(symbol) && !selected.has(symbol));
    const remaining = 6 - selected.size;
    if (!remaining) break;
    const last = group.length > remaining ? previousSymbols.filter(symbol => group.includes(symbol)).at(-1) : null;
    const start = last ? group.indexOf(last) + 1 : 0;
    const next = [...group.slice(start), ...group.slice(0, start)];
    for (const symbol of next.slice(0, remaining)) selected.add(symbol);
  }
  return [...selected];
}

async function main(output, previousFeedPath) {
  const { isCurrentReminderFeed } = await import('../buy-reminder-feed.js');
  const read=file=>JSON.parse(readFileSync(new URL(file,builderDataURL()), 'utf8'));
  const market=read('market.json'), status=read('status.json'), calendar=read('calendar.json');
  const research=read('research-index.json'), researchStatus=read('research-status.json');
  let index=read('opportunities.json');
  const now=new Date();
  const reviewed=reviewPublishedQuotes(status,market);
  const checked=applyCandidatePriceAudit(reviewed.status,reviewed.market,index,now);
  if((checked.status.integrityReviewed||checked.audit?.mismatch) && index.marketGeneratedAt===checked.market.generatedAt){
   index={...index,coverage:{...index.coverage,priceUsable:checked.status.coverage.usable}};
  }
  const assessment=assessData(checked.status,checked.market,calendar,now);
  const longDataCurrent=isCurrentResearchBatch(researchStatus,research) && index.researchGeneratedAt===research.generatedAt;
  const ranked=Object.keys(HORIZONS).map(horizon=>selectHorizonView(index,{
   market:checked.market,assessment,horizon,now,longDataCurrent,limit:2
  }).rows);
  const rankedSymbols = [0,1].flatMap(rank => ranked.map(rows => rows[rank]?.stock.symbol).filter(Boolean));
  const feed = readOptional(new URL('buy-reminders.json', builderDataURL()));
  const current = isCurrentReminderFeed(feed, {status:checked.status,market:checked.market,opportunities:index,assessment,now});
  const confirmed = current ? feed.current.map(row => row.symbol) : [];
  const nearConfirmation = current ? feed.ledger.records.filter(row => row.state === 'tracking' &&
    row.heldDays === 2 && row.lastCheckedDate === feed.dataThrough).map(row => row.symbol) : [];
  const previous = previousFeedPath ? readOptional(previousFeedPath) : null;
  const symbols = prioritizeIssuerLookups(confirmed, nearConfirmation, rankedSymbols, Object.keys(previous?.coverage?.priority ?? {}));
  writeFileSync(output, JSON.stringify(symbols)+'\n');
  console.log('PUBLIC_NEWS_PRIORITIES='+JSON.stringify(symbols));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2], process.argv[3]);
