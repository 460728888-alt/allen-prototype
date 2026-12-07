import {readFile,readdir,rename,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {activeData} from './workstation-health.mjs';
import {minuteEndpoints,parseMinutePayload} from './allen-prototype/allen-prototype-main/intraday-source.js';
import {chinaMinute} from './allen-prototype/allen-prototype-main/intraday-engine.js';
import {normalizeNewsFeed,newsImpact,hasCurrentIssuerCheck,NEWS_FRESHNESS_MS} from './allen-prototype/allen-prototype-main/live-news.js';
import {collectLiveNews} from './allen-prototype/allen-prototype-main/scripts/collect-live-news.mjs';

const root=fileURLToPath(new URL('.',import.meta.url)), folder=join(root,'workstation-private','entry-plans','v2');
const version='next-open-relative-watch-five-v2';
const json=async p=>JSON.parse(await readFile(p,'utf8'));
async function optional(p){try{return await json(p)}catch(e){if(e.code==='ENOENT')return null;throw e}}
const positive=n=>Number.isFinite(n)&&n>0;

export function validatePlan(plan,status,calendar){
  const i=calendar.sessions.indexOf(status.dataThrough);
  if(!plan||i<0||plan.version!==version||plan.rules?.version!==version||plan.batch!==status.generatedAt||
    plan.origin!==status.dataThrough||status.closingCheck?.date!==plan.origin||plan.entry!==calendar.sessions[i+1]||
    plan.due!==calendar.sessions[i+5]||!plan.due||!Array.isArray(plan.picks)||plan.picks.length>5||
    new Set(plan.picks.map(p=>p.symbol)).size!==plan.picks.length)return false;
  const sealed=Date.parse(plan.sealedAt);
  if(!Number.isFinite(sealed)||sealed<Date.parse(plan.origin+'T15:05:00+08:00')||sealed>=Date.parse(plan.entry+'T09:15:00+08:00'))return false;
  return plan.picks.every(p=>/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(p.symbol)&&typeof p.name==='string'&&
    [p.close,p.breakout,p.maxAsk,p.invalidation].every(positive)&&p.maxAsk>p.breakout&&p.breakout>p.invalidation&&
    p.probability>=.52&&p.probability<=1&&p.expectedNet>0);
}

async function context(){
  const dir=await activeData(root);
  const [status,calendar]=await Promise.all(['status','calendar'].map(k=>json(join(dir,k+'.json'))));
  if(!/^\d{4}-\d\d-\d\d$/.test(status.dataThrough))throw Error('Invalid close date');
  const raw=await optional(join(folder,'watch-'+status.dataThrough+'.json'));
  return {dir,status,calendar,plan:validatePlan(raw,status,calendar)?raw:null};
}

export async function watchView(){
  const {status,calendar,plan}=await context();
  const key=createHash('sha256').update(status.generatedAt).digest('hex');
  const report=await optional(join(folder,'audit-'+key+'.json'));
  const challenge=await optional(join(folder,'challenge-2023.json'));
  const next=calendar.sessions[calendar.sessions.indexOf(status.dataThrough)+1];
  const names=await readdir(folder).catch(e=>{if(e.code==='ENOENT')return [];throw e});
  const scored=await Promise.all(names.filter(n=>/^watch-\d{4}-\d\d-\d\d\.scored\.json$/.test(n)).map(n=>json(join(folder,n))));
  const live={plans:scored.length,selected:0,openingScored:0,openingUp:0,alertScored:0,alertUp:0};
  let weightedBenchmark=0,matched=0;
  for(const s of scored){
    live.selected+=s.rows.length;live.openingScored+=s.opening.scored;live.openingUp+=s.opening.up;
    live.alertScored+=s.observedAsk.scored;live.alertUp+=s.observedAsk.up;
    if(s.benchmark?.scored){
      weightedBenchmark+=s.opening.scored*s.benchmark.up/s.benchmark.scored;matched+=s.opening.scored;
    }
  }
  live.benchmarkUp=matched?weightedBenchmark/matched:null;
  const statusName=plan?(Date.now()>=Date.parse(plan.entry+'T15:00:00+08:00')?'ended':'sealed'):
    !next?'calendar_pending':Date.now()>=Date.parse(next+'T09:15:00+08:00')?'window_closed':'pending';
  const publicPlan=plan?{origin:plan.origin,entry:plan.entry,due:plan.due,picks:plan.picks,sealedAt:plan.sealedAt}:null;
  return {state:statusName,origin:status.dataThrough,entry:next,plan:publicPlan,live,challenge:challenge?.version===version?challenge:null,
    research:report?.version===version&&report.batch===status.generatedAt?{from:report.fromDate,through:report.through,total:report.total,byYear:report.byYear}:null};
}

export function volumeRatio(bars){
  const six=bars.slice(-6);
  if(six.length!==6||!six.every((b,i)=>positive(b.volume)&&(!i||b.end-six[i-1].end===60000)))return null;
  return six[5].volume/[...six.slice(0,5)].map(b=>b.volume).sort((a,b)=>a-b)[2];
}

export function checkWatchQuote(plan,p,body,calendar,now,validateQuote){
  const base=validateQuote({...p,confirmationDate:plan.origin},p.close,body,calendar,now);
  if(!base)return null;
  const endpoint=minuteEndpoints(p.symbol);
  const bars=parseMinutePayload(body,endpoint,'tencent',now).bars.filter(b=>b.date===plan.entry);
  const qt=body.data[endpoint.raw].qt[endpoint.raw];
  const opening=Number(qt[5]),low=Number(qt[34]),ask=Number(qt[19]);
  const volume=volumeRatio(bars);
  if(![opening,low,ask].every(positive)||low>Math.min(opening,base.price)||opening>p.maxAsk||low<=p.invalidation||ask<p.breakout||ask>p.maxAsk||
    base.price>p.maxAsk||base.minuteClose>p.maxAsk||volume===null||volume<1.3)return null;
  return {...base,ask,opening,dayLow:low,volumeRatio:volume};
}

async function watchNews(){
  const {plan}=await context();
  if(!plan?.picks.length||chinaMinute(Date.now()).date>plan.entry)return;
  const path=join(folder,'issuer-news.json');
  const result=await collectLiveNews({previous:await optional(path),prioritySymbols:plan.picks.map(p=>p.symbol)});
  const temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,JSON.stringify(result),{flag:'wx'});await rename(temp,path);
}

export async function watchEvents(phase,validateQuote){
  const here=chinaMinute(Date.now());
  const beforeOpen=phase==='closed'&&here.minute>=540&&here.minute<555;
  if(!beforeOpen&&!['intraday','close_review'].includes(phase))return {events:[],state:'closed'};
  const {plan,calendar}=await context();
  if(!plan)return {events:[],state:'not_sealed'};
  const now=Date.now(),today=chinaMinute(now).date;
  if((phase==='close_review'&&today===plan.origin)||(beforeOpen&&today===plan.entry)){
    const expires=Date.parse(plan.entry+'T09:15:00+08:00');
    return {state:'watchlist',events:plan.picks.length?[{key:'watchlist:'+plan.origin,title:'下一交易日观察名单 · '+plan.picks.length+' 只',
      body:plan.entry+' 观察 '+plan.picks.map(p=>p.name+' '+p.symbol).join('、')+'。盘中核验价格、量能与公告后另行提醒。',
      confirmationDate:plan.origin,expires}]:[]};
  }
  if(phase!=='intraday'||today!==plan.entry||!plan.picks.length)return {events:[],state:'no_active_watch'};
  const news=normalizeNewsFeed(await optional(join(folder,'issuer-news.json')),now);
  const candidates=plan.picks.filter(p=>hasCurrentIssuerCheck(news,p.symbol,now)&&newsImpact(news,p.symbol).status==='none');
  const results=await Promise.allSettled(candidates.map(async p=>{
    const res=await fetch(minuteEndpoints(p.symbol).tencent,{signal:AbortSignal.timeout(5000),cache:'no-store'});
    if(!res.ok)throw Error('Quote unavailable');
    const body=await res.json(),at=Date.now();
    const q=checkWatchQuote(plan,p,body,calendar,at,validateQuote);
    if(!q)return null;
    return {...q,key:'watchlive:'+p.symbol+'@'+plan.origin,title:'观察股盘中条件触发 · '+p.name+' '+p.symbol,
      body:'研究观察。参考卖一 '+q.ask+' 元，完整分钟成交量为前五分钟中位数的 '+q.volumeRatio.toFixed(2)+' 倍。观察价 '+p.breakout+
        ' 至 '+p.maxAsk+' 元，失效价 '+p.invalidation+' 元。行情时间 '+new Date(q.quoteAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'。',
      symbol:p.symbol,entrySession:plan.entry,confirmationDate:plan.origin,marketGeneratedAt:plan.batch,planSealedAt:plan.sealedAt,
      breakout:p.breakout,invalidation:p.invalidation,maxAsk:p.maxAsk,expires:Math.min(q.expires,Date.parse(news.observedAt)+NEWS_FRESHNESS_MS)};
  }));
  const checked=results.filter(r=>r.status==='fulfilled');
  return {state:candidates.length===0?'issuer_check_required':checked.length!==candidates.length?'partial_quotes':'checked',
    candidates:plan.picks.length,issuerChecked:candidates.length,events:checked.map(r=>r.value).filter(e=>e&&Date.now()<e.expires)};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv[2]==='--news')await watchNews();
  else if(process.argv[2]==='--status')console.log(JSON.stringify(await watchView()));
  else throw Error('Unknown watch command');
}
