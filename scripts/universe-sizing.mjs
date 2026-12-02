import { positive } from './universe-data.mjs';

export const BENCHMARKS = [
  {ticker:'sh000001', secid:'1.000001', name:'上证指数'},
  {ticker:'sz399001', secid:'0.399001', name:'深证成指'},
  {ticker:'sz399006', secid:'0.399006', name:'创业板指'}
];
const ticker = symbol => (symbol.endsWith('.SS')?'sh':'sz')+symbol.slice(0,6);
const secid = symbol => (symbol.endsWith('.SS')?'1.':'0.')+symbol.slice(0,6);
const num = x => typeof x==='number' ? (Number.isFinite(x)?x:null) :
  typeof x==='string' && /^-?\d+(?:\.\d+)?$/.test(x) && Number.isFinite(Number(x)) ? Number(x):null;
const sameTick=(a,b)=>positive(a)&&positive(b)&&Math.round(a*100)===Math.round(b*100);
const header=ref=>({Referer:ref,'User-Agent':'Mozilla/5.0 AllenPersonalResearch/1'});

function quoteTime(stamp,date,now){
  if(typeof stamp!=='string'||!/^\d{14}$/.test(stamp)||stamp.slice(0,8)!==date.replaceAll('-',''))return null;
  const [hh,mm,ss]=[stamp.slice(8,10),stamp.slice(10,12),stamp.slice(12,14)];
  if(+hh<15||+hh>23||+mm>=60||+ss>=60)return null;
  const iso=date+'T'+hh+':'+mm+':'+ss+'+08:00';
  return Date.parse(iso)<=now.getTime()?iso:null;
}

export function parseQuote(text,date,now){
  const found=new Map(),duplicate=new Set();
  for(const match of text.matchAll(/v_((?:sh|sz)\d{6})="([^"\r\n]*)";/g)){
    const id=match[1],f=match[2].split('~');
    if(found.has(id)){duplicate.add(id);continue}
    const at=quoteTime(f[30],date,now), close=num(f[3]),previous=num(f[4]),open=num(f[5]),high=num(f[33]),low=num(f[34]);
    if(f[2]!==id.slice(2)||!at||![close,previous,open,high,low].every(positive)||
       low>Math.min(close,open)||high<Math.max(close,open))continue;
    const compound=f[35]?.split('/'),amount=num(compound?.[2]),lots=num(f[36]),wan=num(f[37]);
    const traded=positive(amount)&&positive(wan)&&positive(lots)&&sameTick(num(compound?.[0]),close)&&
      num(compound?.[1])===lots && Math.abs(amount-wan*10000)<=10001?amount:null;
    const capYi=num(f[45]),cap=positive(capYi)?capYi*1e8:null;
    found.set(id,{open,high,low,close,previous,changePct:(close/previous-1)*100,amount:traded,marketCap:cap,sourceAt:at,lots});
  }
  for(const id of duplicate)found.delete(id);
  return found;
}

function matched(q,r){
  return q&&r&&['open','high','low','close'].every(k=>sameTick(q[k],r[k]))&&
    positive(q.lots)&&positive(r.volume)&&Math.abs(q.lots*100-r.volume)<=101;
}

export function parseKlines(body,id,dates,rawBars=null){
  const [exchange,code]=id.split('.');
  const data=body?.data;
  if(body?.rc!==0||data?.code!==code||String(data.market)!==exchange||!Array.isArray(data.klines)||data.klines.length>dates.length+8)return null;
  const set=new Set(dates),rows=new Map(),seen=new Set();
  for(const line of data.klines){
    if(typeof line!=='string')return null;
    const f=line.split(','),day=f[0];
    if(!set.has(day)||seen.has(day))return null;
    seen.add(day);
    const [open,close,high,low,lots,amount]=f.slice(1,7).map(num);
    if(![open,close,high,low,lots,amount].every(positive)||low>Math.min(close,open)||high<Math.max(close,open))continue;
    const row={open,close,high,low,lots,amount};
    if(rawBars && !matched(row,rawBars.get(day)))continue;
    rows.set(day,row);
  }
  return rows;
}

function klineUrl(id,from,to){
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
  url.search=new URLSearchParams({secid:id,klt:'101',fqt:'0',beg:from.replaceAll('-',''),end:to.replaceAll('-',''),
    fields1:'f1,f2,f3,f4,f5,f6',fields2:'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'});
  return url.href;
}

async function pool(items,limit,work){
  let index=0;
  async function run(){while(index<items.length){const item=items[index++];await work(item)}}
  await Promise.all(Array.from({length:Math.min(items.length,limit)},run));
}

// Slow or malformed optional sources leave gaps; no impact on the existing quote collector.
export async function collectDimensions(stocks,dates,{fetchImpl=fetch,clock=Date.now,budgetMs=80000}={}){
  const through=dates.at(-1),deadline=clock()+budgetMs;
  const metrics={quotesRequested:0,quoteFailures:0,historiesRequested:0,historyFailures:0,historyBudgetSkipped:0};
  const source=(provider,url,observedAt)=>({provider,url,observedAt});
  const get=async (url,referer)=>{
    const remaining=deadline-clock();
    if(remaining<=0)throw Error('采集时限已到');
    const r=await fetchImpl(url,{headers:header(referer),signal:AbortSignal.timeout(Math.max(1,Math.min(6000,remaining)))});
    if(!r.ok)throw Error('HTTP '+r.status);
    return r;
  };
  const quoteList=[...BENCHMARKS.map(x=>x.ticker),...stocks.map(x=>ticker(x.symbol))],chunks=[];
  for(let i=0;i<quoteList.length;i+=40)chunks.push(quoteList.slice(i,i+40));
  const quotes=new Map(),failedQuotes=new Set(),indices=[];
  const dims=new Map(stocks.map(s=>[s.symbol,{amounts:dates.map(()=>null),amount:null,marketCap:null,
    amountSource:null,capSource:null,historyAmountSource:null}]));
  await pool(chunks,3,async ids=>{
    try{
      metrics.quotesRequested++;
      const r=await get('https://qt.gtimg.cn/q='+ids.join(','),'https://finance.qq.com/');
      const rows=parseQuote(new TextDecoder('gb18030').decode(await r.arrayBuffer()),through,new Date(clock()));
      for(const id of ids)if(rows.has(id))quotes.set(id,rows.get(id));
    }catch{metrics.quoteFailures++;for(const id of ids)failedQuotes.add(id)}
  });
  const targets=[
    ...BENCHMARKS.map(b=>({...b,symbol:null,rawBars:null})),
    ...stocks.map(row=>({symbol:row.symbol,ticker:ticker(row.symbol),secid:secid(row.symbol),rawBars:row.rawBars}))
  ];
  await pool(targets,6,async target=>{
    const url=klineUrl(target.secid,dates[0],through),q=quotes.get(target.ticker);
    let history=null,captured=null,historyUnavailable=false;
    if(clock()>=deadline){metrics.historyBudgetSkipped++;historyUnavailable=true;}
    else try{
      metrics.historiesRequested++;
      const r=await get(url,'https://quote.eastmoney.com/');
      history=parseKlines(await r.json(),target.secid,dates,target.rawBars);
      if(!history)metrics.historyFailures++;
      captured=new Date(clock()).toISOString();
    }catch{metrics.historyFailures++;historyUnavailable=true}
    const qt='https://qt.gtimg.cn/q='+target.ticker;
    if(!target.symbol){
      const last=history?.get(through),prev=history?.get(dates.at(-2));
      if(!q&&!last)return;
      if(q&&last&&!sameTick(q.close,last.close))return;
      const provider=q?'腾讯指数行情':'东方财富指数日线';
      indices.push({symbol:target.ticker,name:target.name,close:q?.close??last.close,
        changePct:q?.changePct??(positive(prev?.close)?(last.close/prev.close-1)*100:null),
        observedAt:q?.sourceAt??captured,source:provider,url:q?qt:url,dataThrough:through,
        series:{close:dates.map(d=>history?.get(d)?.close??null)}});
      return;
    }
    const result=dims.get(target.symbol);
    result.historyUnavailable=historyUnavailable;
    result.quoteUnavailable=failedQuotes.has(target.ticker);
    if(history?.size){
      result.amounts=dates.map(d=>history.get(d)?.amount??null);
      result.historyAmountSource=source('东方财富不复权日线成交额',url,captured);
      if(positive(result.amounts.at(-1))){result.amount=result.amounts.at(-1);result.amountSource=result.historyAmountSource}
    }
    if(!matched(q,target.rawBars.get(through)))return;
    if(positive(q.marketCap)){
      result.marketCap=q.marketCap;
      result.capSource=source('腾讯行情总市值（亿元换算人民币元）',qt,q.sourceAt);
    }
    if(positive(q.amount)){
      if(positive(result.amount)&&Math.abs(result.amount-q.amount)>Math.max(1,result.amount*0.00001)){
        result.amount=null;result.amountSource=null;result.amounts[result.amounts.length-1]=null;
      }else if(!positive(result.amount)){
        result.amount=q.amount;result.amountSource=source('腾讯当日实成交额（人民币元）',qt,q.sourceAt);
        result.amounts[result.amounts.length-1]=q.amount;
      }
    }
  });
  indices.sort((a,b)=>BENCHMARKS.findIndex(x=>x.ticker===a.symbol)-BENCHMARKS.findIndex(x=>x.ticker===b.symbol));
  return {dims,indices,metrics};
}
