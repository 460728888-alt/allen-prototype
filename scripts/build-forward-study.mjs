import {builderDataURL} from '../local-paths.js';
import fs from 'node:fs/promises';
import {advanceForwardStudy} from '../forward-score-study.js';
import {isCurrentResearchBatch} from '../personal-domain.js';
import {reviewPublishedQuotes} from '../source-integrity-review.js';
import {applyCandidatePriceAudit} from '../candidate-price-review.js';

if (process.env.DATABASE_URL) throw Error('前瞻验证只读取本站公开文件');
const directory = builderDataURL();
const read = async file => JSON.parse(await fs.readFile(new URL(file,directory),'utf8'));
const [ledger,rawMarket,rawStatus,opportunities,calendar,researchIndex,researchStatus] = await Promise.all([
 read('forward-study.json'),read('market.json'),read('status.json'),read('opportunities.json'),read('calendar.json'),
 read('research-index.json').catch(()=>null),read('research-status.json').catch(()=>null)
]);
const now = new Date();
const reviewed = reviewPublishedQuotes(rawStatus,rawMarket);
const {market,status} = applyCandidatePriceAudit(reviewed.status,reviewed.market,opportunities,now);
const resolved = new Set(ledger.outcomes.map(item=>[item.date,item.horizon,item.symbol].join('|')));
const tracked = new Set(ledger.batches.flatMap(batch=>batch.periods.flatMap(period=>
 [...period.selected,...period.controls].filter(item=>!resolved.has([batch.date,period.horizon,item.symbol].join('|'))).map(item=>item.symbol)
)));
const details = {};
for (const stock of market.stocks) {
 if (stock.data?.state==='ok' && tracked.has(stock.symbol) && /^\d{6}\.(SS|SZ)$/.test(stock.symbol)) {
  const detail = await read('stocks/'+stock.symbol+'.json').catch(()=>null);
  if (detail) details[stock.symbol]=detail;
 }
}
const longDataCurrent = isCurrentResearchBatch(researchStatus,researchIndex)
 && opportunities.researchGeneratedAt===researchIndex.generatedAt;
const result = advanceForwardStudy(ledger,{market,status,opportunities,calendar,details,longDataCurrent,asOf:now.toISOString()});
if (result.ledger!==ledger) {
 const temporary = new URL('forward-study.json.tmp-'+process.pid,directory);
 await fs.writeFile(temporary,JSON.stringify(result.ledger)+'\n',{flag:'wx'});
 await fs.rename(temporary,new URL('forward-study.json',directory));
}
console.log('FORWARD_STUDY_STATUS '+JSON.stringify({
  registration:result.registration,resolution:result.resolution,
  batches:result.ledger.batches.length,outcomes:result.ledger.outcomes.length
}));
