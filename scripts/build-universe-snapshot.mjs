import {builderDataDirectory} from '../local-paths.js';
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildUniverseEvents } from '../universe-layers.js';
import { VERSION, verifiedBatch, eligibleStock, alignSeries, chooseSample, industryEvidence, volumeRatio, researchMarks, positive } from './universe-data.mjs';
import { retainAmountHistory } from './universe-amount-cache.mjs';
import { collectDimensions } from './universe-sizing.mjs';
import { isCurrentReminderFeed } from '../buy-reminder-feed.js';

const projectData=builderDataDirectory();
const json=async path=>JSON.parse(await readFile(path,'utf8'));
async function optional(path){try{return await json(path)}catch{return null}}

export async function buildUniverseSnapshot({outputDir=join(projectData,'universe'),dataDir=projectData,newsFile=null,now=new Date(),fetchImpl=fetch}={}){
  if(process.env.DATABASE_URL)throw Error('星图只读取公开快照与免费行情');
  const read=name=>json(join(dataDir,name+'.json'));
  const [status,market,calendar,opportunities,researchIndex,researchStatus]=await Promise.all(
    ['status','market','calendar','opportunities','research-index','research-status'].map(read));
  const batch=verifiedBatch({status,market,calendar,opportunities,researchIndex,researchStatus},now);
  const [prior,news,reminders]=await Promise.all([
    optional(join(dataDir,'universe','snapshot.json')),newsFile?optional(newsFile):null,optional(join(dataDir,'buy-reminders.json'))
  ]);
  const candidates=[],classificationMissing=[],detailMissing=[];
  const verified=batch.stocks.filter(s=>eligibleStock(s,batch.assessment,market.generatedAt));
  for(const stock of verified){
    const entry=researchIndex.symbols?.[stock.symbol];
    if(entry?.path!=='data/research/'+stock.symbol+'.json'){classificationMissing.push(stock.symbol);continue}
    const bundle=await optional(join(dataDir,'research',stock.symbol+'.json'));
    const sector=industryEvidence(stock,entry,bundle,now);
    if(!sector){classificationMissing.push(stock.symbol);continue}
    const detail=await optional(join(dataDir,'stocks',stock.symbol+'.json'));
    const series=alignSeries(stock,detail,batch.dates);
    if(!series){detailMissing.push(stock.symbol);continue}
    candidates.push({stock,sector,series,announcements:bundle.announcements?.items??[]});
  }
  const currentReminders=isCurrentReminderFeed(reminders,{status,market,opportunities,assessment:batch.assessment,now})
    ? reminders.ledger.records.filter(r=>['confirmed','tracking'].includes(r.state)&&!r.pendingDate&&r.lastCheckedDate===market.dataThrough).map(r=>r.symbol):[];
  const selected=chooseSample(candidates,currentReminders),dates=batch.dates;
  if(!selected.length)throw Error('没有同时核验行情和行业的真实股票，保留原星图');
  const {dims,indices,metrics}=await collectDimensions(selected.map(r=>({symbol:r.stock.symbol,rawBars:r.series.rawBars})),dates,{fetchImpl});
  const generatedAt=new Date().toISOString();
  const priorBySymbol=new Map((Array.isArray(prior?.stocks)?prior.stocks:[]).map(s=>[s.symbol,s]));
  let retainedAmountRows=0;
  const stocks=selected.map(({stock:s,sector,series})=>{
    const d=dims.get(s.symbol),ratio=volumeRatio(series.volume);
    const {evidence,retained}=retainAmountHistory({stock:s,series,dates,dim:d,prior,priorStock:priorBySymbol.get(s.symbol),marketAt:market.generatedAt,now:new Date(generatedAt)});
    retainedAmountRows+=retained;
    const previous=series.close.at(-2);
    return {symbol:s.symbol,name:s.name,industry:sector.industry,industryId:sector.industry,industrySource:sector.source,
      close:s.price,changePct:positive(previous)?(s.price/previous-1)*100:null,volumeRatio:ratio,
      amount:d.amount,marketCap:d.marketCap,amountSource:d.amountSource,capSource:d.capSource,historyAmountSource:d.historyAmountSource,amountEvidence:evidence,
      priceSource:{provider:s.source.provider,observedAt:s.source.fetchedAt,url:'https://finance.yahoo.com/quote/'+s.symbol+'/history/'},
      ...researchMarks(s,batch.short.get(s.symbol),ratio),series:{close:series.close,volume:series.volume,amount:d.amounts}};
  });
  const retained=prior?.schema===1&&prior.version===VERSION&&prior.dataThrough<=market.dataThrough ? prior.events : null;
  const events=buildUniverseEvents(stocks,[...(researchIndex.eventItems??[]),...selected.flatMap(c=>c.announcements)],news,generatedAt,retained);
  const coverage={poolSize:batch.stocks.length,usable:verified.length,eligible:candidates.length,selected:stocks.length,
    industries:new Set(stocks.map(s=>s.industry)).size,unverifiedIndustry:classificationMissing.length,unverifiedHistory:detailMissing.length,
    withAmount:stocks.filter(s=>positive(s.amount)).length,withMarketCap:stocks.filter(s=>positive(s.marketCap)).length,
    withHistoricalAmount:stocks.filter(s=>s.series.amount.slice(0,-1).some(positive)).length,
    withMarkers:stocks.filter(s=>s.opportunity).length,indices:indices.length,sourceRequests:metrics,retainedAmountRows};
  const snapshot={schema:1,version:VERSION,generatedAt,dataThrough:market.dataThrough,marketGeneratedAt:market.generatedAt,
    scoreGeneratedAt:opportunities.generatedAt,researchGeneratedAt:researchIndex.generatedAt,dates,stocks,indices,events,coverage,
    priceBasis:'judgment_day_adjusted_close',amountUnit:'CNY',marketCapUnit:'CNY',
    sampleMethod:'在当期已核验、已有行业与日线的原站股票池中，优先保留5个公开证据示例和最多3个原站跟踪代码。再由符合条件股票数最多的8个行业各取至多8只，用于同行比较。行业同数按行业名、业内按代码排序。剩余名额按行业轮流抽取，优先尚未覆盖的行业。总数最多200只。',
    limitations:['首版为当前股票池样本，可能偏重较活跃、持续上市及资料齐全的股票。仅在可判断范围内展示。',
      '历史图按当前样本和已取得的行业分类重建。复权价格以最新判断日为基准，供应商可修订历史数据。',
      '历史成交额只保留证券、交易日、原价四价及成交量对上的日线记录。市值只在核验日期展示。',
      '缺少可比的全A股每日成交额分母。成交额占比只以可比样本的有值金额为分母。']};
  await mkdir(outputDir,{recursive:true});
  const filename=join(outputDir,'snapshot.json'),temp=filename+'.tmp-'+process.pid;
  try{
    await writeFile(temp,JSON.stringify(snapshot)+'\n',{flag:'wx'});
    await rename(temp,filename);
  }finally{await rm(temp,{force:true})}
  console.log('UNIVERSE_SNAPSHOT='+JSON.stringify({dataThrough:snapshot.dataThrough,marketGeneratedAt:snapshot.marketGeneratedAt,generatedAt,coverage}));
  return snapshot;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  await buildUniverseSnapshot({outputDir:process.argv[2]||process.env.UNIVERSE_OUTPUT_DIR||join(projectData,'universe'),newsFile:process.env.UNIVERSE_NEWS_FILE});
}
