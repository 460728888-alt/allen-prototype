import {builderDataURL} from '../local-paths.js';
import fs from 'node:fs';
import path from 'node:path';
import {buildOpportunityIndex} from '../opportunity-index.js';
import {checkCandidateDailyPrices} from '../daily-source-check.js';
if(process.env.DATABASE_URL)throw Error('机会索引构建禁止连接数据库');
const dir=builderDataURL(),read=p=>JSON.parse(fs.readFileSync(new URL(p,dir),'utf8'));
const market=read('market.json'),status=read('status.json'),calendar=read('calendar.json');
let researchIndex=null;try{researchIndex=read('research-index.json')}catch{}
const details={},researchBundles={},errors=[];
for(const s of market.stocks||[]){
 if(!/^\d{6}\.(SS|SZ)$/.test(s?.symbol))continue;
 try{details[s.symbol]=read('stocks/'+s.symbol+'.json')}catch(e){errors.push({symbol:s.symbol,source:'detail',reason:String(e.message).slice(0,140)})}
 const entry=researchIndex?.symbols?.[s.symbol];
 if(entry?.path==='data/research/'+s.symbol+'.json')try{researchBundles[s.symbol]=read('research/'+s.symbol+'.json')}catch(e){errors.push({symbol:s.symbol,source:'financial',reason:String(e.message).slice(0,140)})}
}
const result=buildOpportunityIndex({market,status,calendar,details,researchBundles,researchIndex,asOf:new Date().toISOString()});
result.readFailures=errors;
result.dailyPriceCheck=await checkCandidateDailyPrices({index:result,details,calendar});
console.log('DAILY_PRICE_CHECK '+JSON.stringify(result.dailyPriceCheck.counts));
const tops={};for(const h of ['short','medium','long'])tops[h]=result.items.filter(x=>x.research.periods[h].reviewCandidate===true).sort((a,b)=>b.research.periods[h].score-a.research.periods[h].score||a.symbol.localeCompare(b.symbol)).slice(0,6).map(x=>({symbol:x.symbol,name:market.stocks.find(s=>s.symbol===x.symbol)?.name,score:x.research.periods[h].score,dataThrough:x.research.priceDataThrough,reportDate:x.research.periods[h].reportDate}));
console.log('HORIZON_RESEARCH_TOP '+JSON.stringify(tops));
const file=new URL('opportunities.json',dir),tmp=new URL('opportunities.json.tmp-'+process.pid,dir);
const body=JSON.stringify(result)+'\n';console.log('OPPORTUNITY_INDEX_BYTES '+Buffer.byteLength(body));fs.writeFileSync(tmp,body,{flag:'wx'});fs.renameSync(tmp,file);
console.log('HORIZON_OPPORTUNITY_STATUS '+JSON.stringify({...result,items:undefined}));
if(result.state==='unavailable')process.exitCode=2;
