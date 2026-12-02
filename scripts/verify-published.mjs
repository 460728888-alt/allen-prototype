import { validBuyReminderFeed } from '../buy-reminder-feed.js';
import {validMinute} from '../intraday-engine.js';
import {cleanOfficialFiling} from '../official-filing.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
const base='https://460728888-alt.github.io/allen-prototype/';
const files=['index.html','personal-app.js','personal-domain.js','personal-store.js','archive-state.js','stock-fees.js','forward-study-ui.js','study-compare.js','study-panel.js','study-audit.json','training-review.js','training-review.json','long-training-review.js','long-training-review.json','research-domain.js','official-filing.js','research-ui.js','research-review.js','data-health.js','source-integrity-review.js','candidate-price-review.js','horizon-score.js','opportunity-index.js','horizon-ui.js','decision-summary.js','buy-reminders.js','buy-reminder-feed.js','buy-reminder-ui.js','live-news.js','personal.css','home-layout.css','opportunity-map-layout.css','intraday-replay.html','intraday-replay.css','intraday-replay.js','intraday-engine.js','intraday-source.js','chart-inspector.js','chart-inspector.css','stock-chart.js','stock-chart.css','chart-viewport.js','chart-periods.js'];
files.push('universe.html','universe.css','universe-app.js','universe-graph.js','universe-relations.js','universe-layers.js','universe-publication.js','research-visuals.js','home-universe.js','home-universe.css','public-review-link.js','market-scope-ui.js','reminder-review.css','reminder-evidence.js');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const utf8=new TextDecoder('utf-8',{fatal:true});
const root=new URL('..',import.meta.url);
const committedStatus=JSON.parse(fs.readFileSync(new URL('data/status.json',root),'utf8'));
const committedAt=Date.parse(committedStatus.generatedAt);
if(!Number.isFinite(committedAt))throw Error('Committed market status has no valid generation time');
let finalError;
for(let attempt=0;attempt<18;attempt++){
 try{
  for(const file of files){
   const response=await fetch(base+file+'?verify='+Date.now(),{signal:AbortSignal.timeout(15000)});
   if(!response.ok)throw Error(file+' HTTP '+response.status);
   const published=Buffer.from(await response.arrayBuffer()),expected=fs.readFileSync(new URL(file,root));
   if(hash(published)!==hash(expected))throw Error(file+' still differs from published source');
   if(utf8.decode(published).includes('\uFFFD'))throw Error(file+' contains an invalid display character');
  }
  const load=async file=>{const r=await fetch(base+file+'?verify='+Date.now(),{signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error(file+' HTTP '+r.status);return r.json()};
  const universe=await load('data/universe/manifest.json');
  if(universe?.version!=='universe-publication-1'||!['ok','archived'].includes(universe.state))throw Error('Published universe manifest unavailable');
  for(const name of ['snapshot','relations']){
   const target=base+'data/universe/'+name+'.json?v='+universe.assets?.[name]?.sha256;
   const reply=await fetch(target,{signal:AbortSignal.timeout(20000)});
   if(!reply.ok||hash(Buffer.from(await reply.arrayBuffer()))!==universe.assets?.[name]?.sha256)
    throw Error('Published universe '+name+' did not match manifest');
  }
  const status=await load('data/status.json');
  const publishedAt=Date.parse(status.generatedAt);
  if(!Number.isFinite(publishedAt)||publishedAt<committedAt||
   (publishedAt===committedAt&&status.dataThrough!==committedStatus.dataThrough))
   throw Error('Published market status is older than or differs from the checked-out batch ('+committedStatus.generatedAt+')');
  if(universe.state==='ok'&&['ok','partial'].includes(status.state)&&
     (universe.dataThrough!==status.dataThrough || universe.marketGeneratedAt!==status.generatedAt))
   throw Error('Published universe and market are on different batches');
  const market=await load('data/market.json'),calendar=await load('data/calendar.json');
  if(status.schema!==1||!['ok','partial','failed','unavailable'].includes(status.state)||market.schema!==1||!Array.isArray(market.stocks)||!Array.isArray(calendar.sessions))throw Error('Published data format unavailable');
  if(['ok','partial'].includes(status.state)&&(status.generatedAt!==market.generatedAt||status.dataThrough!==market.dataThrough))throw Error('Published market and status versions differ');
  const sample=market.stocks.find(s=>s.data?.state==='ok');
  if(sample){
   if(!/^data\/stocks\/\d{6}\.(SS|SZ)\.json$/.test(sample.detailPath))throw Error('Unsafe detail path');
   const detail=await load(sample.detailPath);
   if(detail.symbol!==sample.symbol||detail.dataThrough!==sample.dataThrough||detail.generatedAt!==sample.generatedAt)throw Error('Published detail and market snapshots differ');
  }
  const opportunities=await load('data/opportunities.json');
  if(opportunities.schema!==1||opportunities.version!=='horizon-opportunities-1'||opportunities.probabilitiesEnabled!==false||opportunities.qualified!==null)throw Error('Published opportunity index unavailable');
  if(['ok','partial'].includes(opportunities.state)&&opportunities.marketGeneratedAt!==market.generatedAt)throw Error('Published score and price versions differ');
  const reminderFeed=await load('data/buy-reminders.json');
  if(!validBuyReminderFeed(reminderFeed))throw Error('Published buy reminder history unavailable or invalid');
  if(['ok','partial'].includes(status.state)&&['ok','partial'].includes(opportunities.state)&&
     (reminderFeed.dataThrough!==status.dataThrough || reminderFeed.marketGeneratedAt!==market.generatedAt ||
      reminderFeed.scoreGeneratedAt!==opportunities.generatedAt))throw Error('Published buy reminders and market/scores are from different batches');
  const reminderCounts={};
  for(const record of reminderFeed.ledger.records)reminderCounts[record.state]=(reminderCounts[record.state]||0)+1;
  const researchStatus=await load('data/research-status.json'),researchIndex=await load('data/research-index.json');
  if(researchStatus.schema!==1||researchIndex.schema!==1||!researchIndex.symbols)throw Error('Published research context unavailable');
  if(['ok','partial'].includes(researchStatus.state)&&!researchStatus.preservedPrevious&&(researchStatus.generatedAt!==researchIndex.generatedAt||researchStatus.priceDataThrough!==researchIndex.priceDataThrough))throw Error('Published research status and index versions differ');
  const researchEntry=Object.entries(researchIndex.symbols)[0];let researchSample=null;
  if(researchEntry){
   const [symbol,entry]=researchEntry;
   if(entry.path!=='data/research/'+symbol+'.json'||!/^\d{6}\.(SS|SZ)$/.test(symbol))throw Error('Unsafe research path');
   const detail=await load(entry.path);if(detail.symbol!==symbol||detail.bundleId!==entry.bundleId)throw Error('Published research bundle version differs');
   researchSample={symbol,bundleId:detail.bundleId,company:detail.company?.state,financial:detail.financial?.state,announcements:detail.announcements?.state};
  }
  const official=researchStatus.coverage?.officialFilings;
  let filing=null;
  if(official?.states?.matched>0){
   const evidence=official.matchedReports?.[0],entry=researchIndex.symbols[evidence?.symbol];
   if(!evidence||!/^\d{6}\.(SS|SZ)$/.test(evidence.symbol)||entry?.path!=='data/research/'+evidence.symbol+'.json')
    throw Error('Published official filing index not verified');
   const publishedBundle=await load(entry.path);
   const report=publishedBundle.financial?.reports?.find(r=>r.reportDate===evidence.reportDate);
   const checked=cleanOfficialFiling(report?.officialFiling,{report,symbol:evidence.symbol,cutoff:Date.parse(publishedBundle.asOf)});
   if(publishedBundle.bundleId!==entry.bundleId||!checked||checked.id!==evidence.id)throw Error('Published official filing evidence mismatch');
   filing={symbol:evidence.symbol,period:evidence.reportDate,url:checked.url};
  }
  const forward=await load('data/forward-study.json');
  if(forward.schema!==1||forward.protocol!=='forward-score-1'||!Array.isArray(forward.batches)||!Array.isArray(forward.outcomes))
   throw Error('Published forward verification registry unavailable');
  const minuteReplay=await load('data/intraday-replay.json');
  if(minuteReplay.schema!==1||minuteReplay.mode!=='historical_replay'||!Array.isArray(minuteReplay.rows)||minuteReplay.rows.length<3
   ||minuteReplay.rows.some(v=>!Array.isArray(v.bars)||v.bars.length<60||v.bars.some(b=>!validMinute(b))))throw Error('Published minute replay invalid');
  console.log('PAGES_LIVE_STATUS='+JSON.stringify({page:base,checkedAt:new Date().toISOString(),sourceCommit:process.env.GITHUB_SHA||null,assets:files,buyReminders:{dataThrough:reminderFeed.dataThrough,records:reminderCounts,priceConfirmed:reminderFeed.current.length},forward:{batches:forward.batches.length,outcomes:forward.outcomes.length},minuteReplay:{stocks:minuteReplay.rows.length,collection:minuteReplay.collection},status:status.state,dataThrough:market.dataThrough,expectedThrough:status.expectedThrough,marketBatchAt:status.generatedAt,coverage:status.coverage,horizons:{state:opportunities.state,coverage:opportunities.coverage},sample:sample?.symbol||null,research:{state:researchStatus.state,counts:researchStatus.storedCounts,sample:researchSample,officialFilings:official?.states||null,filing}}));
  process.exit(0);
 }catch(error){finalError=error;console.log('Waiting for published files, attempt '+(attempt+1)+': '+error.message);if(attempt<17)await new Promise(resolve=>setTimeout(resolve,10000))}
}
throw finalError||Error('Published files not verified');
