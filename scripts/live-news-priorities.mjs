import { readFileSync, writeFileSync } from 'node:fs';
import { HORIZONS, selectHorizonView } from '../opportunity-index.js';
import { applyCandidatePriceAudit } from '../candidate-price-review.js';
import { assessData, isCurrentResearchBatch } from '../personal-domain.js';
import { reviewPublishedQuotes } from '../source-integrity-review.js';

const read=file=>JSON.parse(readFileSync(new URL('../data/'+file,import.meta.url), 'utf8'));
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
const symbols=[...new Set([0,1].flatMap(rank=>ranked.map(rows=>rows[rank]?.stock.symbol).filter(Boolean)))];
writeFileSync(process.argv[2],JSON.stringify(symbols)+'\n');
console.log('PUBLIC_NEWS_PRIORITIES='+JSON.stringify(symbols));
