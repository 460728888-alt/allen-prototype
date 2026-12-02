// Public, separate data branch. Watching stocks and saved notes stay in the browser.
export const NEWS_URL='https://raw.githubusercontent.com/460728888-alt/allen-prototype/refs/heads/news-feed/news.json';
const interval=90_000;
export const NEWS_FRESHNESS_MS=22*60_000;
const exchanges={sse:'.SS',szse:'.SZ'};
const day=(stamp)=>new Date(stamp+8*60*60_000).toISOString().slice(0,10);
const isoTime=(value)=>typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) ? Date.parse(value) : NaN;
const empty=()=>({state:'loading',observedAt:null,recentCount:0,coveredMarkets:[],issuerChecks:{},events:[]});
function officialLink(value){
 try{
  const u=new URL(value);
  return u.protocol==='https:' && u.host==='static.cninfo.com.cn' && !u.username && !u.password &&
   !u.search && !u.hash && /^\/finalpage\/\d{4}-\d\d-\d\d\/\d+\.pdf$/i.test(u.pathname);
 }catch{return false}
}
function normalizeItem(item,generated,now){
 const found=isoTime(item?.observedAt);
 if(!item || typeof item.id!=='string' || !/^[\w.:-]{1,100}$/.test(item.id) ||
  typeof item.symbol!=='string' || !/^\d{6}\.(SS|SZ)$/.test(item.symbol) ||
  typeof item.title!=='string' || !item.title.trim() || item.title.length>300 ||
  !/^\d{4}-\d\d-\d\d$/.test(item.sourceDate??'') ||
  !Number.isFinite(Date.parse(item.sourceDate+'T00:00:00Z')) ||
  !Number.isFinite(found) || item.sourceDate>day(found) || item.sourceDate<day(now-3*86_400_000) || found>generated || !officialLink(item.url) ||
  !['risk','review','info'].includes(item.kind)) return null;
 return {id:item.id,symbol:item.symbol,title:item.title,sourceDate:item.sourceDate,observedAt:item.observedAt,url:item.url,kind:item.kind};
}
export function normalizeNewsFeed(feed,now=Date.now()){
 const generated=isoTime(feed?.generatedAt);
 if(feed?.schema!==1 || feed.source!=='巨潮资讯' || !['ok','partial','failed'].includes(feed.state) ||
    !Number.isFinite(generated) || generated>now+5_000 || !Array.isArray(feed.events) || feed.events.length>2_000){
  return {...empty(),state:'unavailable'};
 }
 const coveredMarkets=Object.keys(exchanges).filter((market)=>
  ['ok','partial'].includes(feed.markets?.[market]?.state));
 const uncertain=new Set();
 const items=[];
 for(const raw of feed.events){
  const item=normalizeItem(raw,Math.min(now,generated),now);
  if(item)items.push(item);
  else uncertain.add(raw?.symbol);
 }
 const ids=new Map();
 for(const item of items){
  const key=item.symbol+':'+item.id;
  const previous=ids.get(key);
  if(!previous) ids.set(key,item);
  else if(previous.url!==item.url || previous.title!==item.title || previous.kind!==item.kind){
   uncertain.add(item.symbol);
   ids.set(key,{...previous,kind:'review'});
  }
 }
 const recentCount=ids.size;
 const issuerCounts=new Map();
 for(const item of ids.values()) issuerCounts.set(item.symbol,(issuerCounts.get(item.symbol)||0)+1);
 // A previously verified official risk can disappear from the latest exchange page.
 const history=Array.isArray(feed.firstSeenHistory)?feed.firstSeenHistory:[];
 for(const row of history.slice(0,180)){
  if(row?.kind!=='risk')continue;
  const item=normalizeItem(row,Math.min(now,generated),now);
  if(!item)continue;
  const key=item.symbol+':'+item.id, current=ids.get(key);
  if(current?.kind==='risk'&&current.title===item.title&&current.url===item.url)continue;
  if(current)uncertain.add(item.symbol);
  ids.set(key,{...item,previousOnly:true,wasReview:true});
 }
 const events=[...ids.values()].sort((a,b)=>b.sourceDate.localeCompare(a.sourceDate)||b.observedAt.localeCompare(a.observedAt));
 const stale=now-generated>NEWS_FRESHNESS_MS;
 const failed=feed.state==='failed'||coveredMarkets.length===0;
 const issuerChecks={};
 if(!failed&&!stale&&feed.through===day(generated)&&feed.since===day(generated-86_400_000)){
  for(const [symbol,lookup] of Object.entries(feed.coverage?.priority??{})){
   const own=Object.keys(exchanges).find(key=>symbol.endsWith(exchanges[key]));
   if(!/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(symbol)||!coveredMarkets.includes(own)||uncertain.has(symbol))continue;
   if(lookup?.state==='ok'&&lookup.error===null&&lookup.requestedPages===1&&lookup.receivedPages===1&&
    Number.isInteger(lookup.providerRows)&&lookup.providerRows>=0&&lookup.providerRows<=30&&
    lookup.providerTotal===lookup.providerRows&&lookup.acceptedEvents===lookup.providerRows&&
    (issuerCounts.get(symbol)||0)===lookup.acceptedEvents)issuerChecks[symbol]=feed.generatedAt;
  }
 }
 return {
  state:failed?'unavailable':stale?'stale':feed.state==='partial'||coveredMarkets.length<2||items.length!==feed.events.length?'partial':'ready',
  observedAt:feed.generatedAt,recentCount,coveredMarkets:failed||stale?[]:coveredMarkets,issuerChecks,events
 };
}
export function hasCurrentIssuerCheck(view,symbol,now=Date.now()){
 const stamp=now instanceof Date?now.getTime():now, observed=isoTime(view?.observedAt);
 const own=Object.keys(exchanges).find(key=>typeof symbol==='string'&&symbol.endsWith(exchanges[key]));
 return ['ready','partial'].includes(view?.state)&&Array.isArray(view.coveredMarkets)&&view.coveredMarkets.includes(own)&&
  Number.isFinite(stamp)&&Number.isFinite(observed)&&stamp>=observed&&stamp-observed<=NEWS_FRESHNESS_MS&&
  Object.hasOwn(view.issuerChecks??{},symbol)&&view.issuerChecks[symbol]===view.observedAt;
}
export function newsImpact(view,symbol){
 const items=view.events.filter(item=>item.symbol===symbol && item.kind!=='info');
 const risk=items.find(item=>item.kind==='risk');
 if(!risk && !items.length) return {status:'none',item:null};
 const own=Object.keys(exchanges).find(market=>symbol.endsWith(exchanges[market]));
 const current=['ready','partial'].includes(view.state)&&view.coveredMarkets.includes(own);
 const scope=risk?.title.match(/退市风险警示|其他风险警示|终止上市/)?.[0];
 const contrary=scope && items.find(item=>item!==risk && item.sourceDate>=risk.sourceDate &&
  new RegExp('(?:撤销|撤回|取消).{0,8}'+scope).test(item.title));
 if(risk && current && !contrary && !risk.previousOnly) return {status:'review',item:risk};
 return {status:'watch',item:contrary??risk??items[0],hold:items.some(item=>item.wasReview===true)};
}
export function createLiveNews({render=()=>{},fetchImpl=globalThis.fetch,now=Date.now}={}){
 let feed=null,lastAttempt=-Infinity,failed=false,flight,started=false;
 const known=new Map();
 function view(){
  const stamp=now();
  const normalized=feed?normalizeNewsFeed(feed,stamp):empty();
  const events=normalized.events.map(item=>({...item,wasReview:item.wasReview===true||known.get(item.symbol+':'+item.id)?.wasReview===true}));
  const currentKeys=new Set(events.map(item=>item.symbol+':'+item.id));
  const history=[];
  for(const [key,item] of known){
   if(item.sourceDate<day(stamp-3*86_400_000)){known.delete(key);continue;}
   if(!currentKeys.has(key)) history.push({...item,previousOnly:true});
  }
  return {...normalized,state:failed?'unavailable':normalized.state,
   coveredMarkets:failed?[]:normalized.coveredMarkets,issuerChecks:failed?{}:normalized.issuerChecks,events:[...events,...history]};
 }
 async function refresh(force=false){
  if(flight) return flight;
  const time=now();
  if(time-lastAttempt<(force?15_000:interval))return view();
  lastAttempt=time;
  flight=Promise.resolve().then(async()=>{
   try{
    const localHost=globalThis.location?.hostname;
    const useLocalFeed=globalThis.location?.origin==='http://127.0.0.1:8765' || localHost?.endsWith('.ts.net');
    const feedUrl=useLocalFeed ? './data/local-news.json' : NEWS_URL;
    const response=await fetchImpl(feedUrl+'?v='+Math.floor(time/interval),
     {cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(8000)});
    if(!response.ok) throw Error('news_feed_http');
    const data=await response.json();
    const update=normalizeNewsFeed(data,now());
    if(!update.observedAt || (feed && update.observedAt<feed.generatedAt)) throw Error('news_feed_version');
    feed=data;
    failed=false;
    for(const item of update.events.filter(x=>x.kind!=='info')){
     const key=item.symbol+':'+item.id;
     const decision=item.kind==='risk'?newsImpact(update,item.symbol):null;
     const wasReview=item.wasReview===true || known.get(key)?.wasReview || (decision?.status==='review' && decision.item?.id===item.id);
     known.set(key,{...item,wasReview});
    }
   }catch{failed=true}
   finally{flight=null}
   const updated=view();
   render(updated);
   return updated;
  });
  return flight;
 }
 function start(){
  if(started)return;
  started=true;
  const poll=()=>{if(globalThis.document?.visibilityState!=='hidden') void refresh();};
  globalThis.document?.addEventListener('visibilitychange',poll);
  globalThis.window?.addEventListener('focus',poll);
  globalThis.window?.setInterval(poll,interval);
  poll();
 }
 return {start,refresh,view};
}
