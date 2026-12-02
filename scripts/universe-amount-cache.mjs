import {createHash} from 'node:crypto';
import {positive} from './universe-data.mjs';

const version='raw-ohlcv-month-v1';
function partitions(dates){
  const months=new Map();
  for(const date of dates){
    const month=date.slice(0,7);
    if(!months.has(month))months.set(month,[]);
    months.get(month).push(date);
  }
  return months;
}

// The original provider's raw OHLC at exchange tick precision and exact share volume
// must match across an entire previous month before reusing a historic reported amount.
function fingerprint(symbol,provider,dates,bars){
  const hash=createHash('sha256');
  hash.update(JSON.stringify([symbol,provider,'CNY',dates.length])+'\n');
  for(const date of dates){
    const b=bars.get(date);
    const quote=b?[...['open','high','low','close'].map(k=>Math.round(b[k]*100)),b.volume]:null;
    hash.update(JSON.stringify([date,quote])+'\n');
  }
  return hash.digest('hex');
}
function genuine(source,symbol,date,before){
  if(typeof source?.url!=='string'||!Number.isFinite(Date.parse(source.observedAt))||
     Date.parse(source.observedAt)>before||Date.parse(source.observedAt)<Date.parse(date+'T15:00:00+08:00'))return false;
  let url;
  try{url=new URL(source.url)}catch{return false}
  if(url.protocol!=='https:'||url.port||url.username||url.password)return false;
  if(source.provider==='东方财富不复权日线成交额'){
    return url.hostname==='push2his.eastmoney.com'&&url.pathname==='/api/qt/stock/kline/get'&&url.searchParams.get('fqt')==='0'&&
      url.searchParams.get('secid')===(symbol.endsWith('.SS')?'1.':'0.')+symbol.slice(0,6)&&
      url.searchParams.get('beg')<=date.replaceAll('-','')&&url.searchParams.get('end')>=date.replaceAll('-','');
  }
  return source.provider==='腾讯当日实成交额（人民币元）'&&url.hostname==='qt.gtimg.cn'&&url.pathname==='/'&&
    url.search==='?q='+(symbol.endsWith('.SS')?'sh':'sz')+symbol.slice(0,6);
}
function previousSource(stock,day,previousThrough){
  if(stock.amountEvidence?.version===version){
    const spans=stock.amountEvidence.spans;
    if(!Array.isArray(spans))return null;
    const matches=spans.filter(s=>s.from<=day&&s.through>=day);
    return matches.length===1?stock.amountEvidence.sources?.[matches[0].source]:null;
  }
  return day===previousThrough?stock.amountSource:stock.historyAmountSource;
}

export function retainAmountHistory({stock,series,dates,dim,prior,priorStock,marketAt,now}){
  const months=partitions(dates),stockSource=stock.source.provider;
  const rawMonths=Object.fromEntries([...months].map(([key,days])=>[key,fingerprint(stock.symbol,stockSource,days,series.rawBars)]));
  const sources=dim.amounts.map((n,i)=>positive(n)?(i===dates.length-1?dim.amountSource:dim.historyAmountSource):null);
  const old=priorStock,prevTime=Date.parse(prior?.generatedAt),sameBatch=prior?.marketGeneratedAt===marketAt&&prior?.dataThrough===dates.at(-1);
  let retained=0;
  if(dim.historyUnavailable && old?.symbol===stock.symbol && old.priceSource?.provider===stockSource &&
     prior?.schema===1 && prior.version==='a-share-universe-1' && Number.isFinite(prevTime) && prevTime<=now.getTime() &&
     Array.isArray(prior.dates)&&prior.dates.at(-1)===prior.dataThrough&&prior.dataThrough<=dates.at(-1)&&
     Array.isArray(old.series?.amount)&&old.series.amount.length===prior.dates.length){
    const dateSet=new Set(dates),verifiedMonths=new Set();
    if(old.amountEvidence?.version===version){
      for(const [month,days] of partitions(prior.dates)){
        if(days.every(day=>dateSet.has(day))&&old.amountEvidence.rawMonths?.[month]===fingerprint(stock.symbol,stockSource,days,series.rawBars))
          verifiedMonths.add(month);
      }
    }
    const index=new Map(prior.dates.map((day,i)=>[day,i]));
    for(let i=0;i<dates.length;i++){
      const date=dates[i],j=index.get(date);
      if(positive(dim.amounts[i])||j===undefined||!positive(old.series.amount[j])||!series.rawBars.has(date))continue;
      if(i===dates.length-1&&(!sameBatch||!dim.quoteUnavailable))continue;
      const legacySame=sameBatch&&!old.amountEvidence&&positive(series.volume[i])&&
        old.series.volume?.[j]===series.volume[i]&&old.series.close?.[j]===series.close[i];
      if(!legacySame&&!verifiedMonths.has(date.slice(0,7)))continue;
      const src=previousSource(old,date,prior.dataThrough);
      if(!genuine(src,stock.symbol,date,prevTime))continue;
      sources[i]=src;dim.amounts[i]=old.series.amount[j];retained++;
      if(i===dates.length-1){dim.amount=dim.amounts[i];dim.amountSource=src}
    }
  }
  // Each disjoint span retains its real observation timestamp and provider URL.
  const spans=[],catalog=[];
  let active=null;
  for(let i=0;i<dates.length;i++){
    const src=sources[i];
    if(!src){active=null;continue}
    let key=catalog.findIndex(v=>v.provider===src.provider&&v.observedAt===src.observedAt&&v.url===src.url);
    if(key===-1){key=catalog.length;catalog.push(src)}
    if(active&&active.source===key){active.through=dates[i];continue}
    active={from:dates[i],through:dates[i],source:key};
    spans.push(active);
  }
  if(!dim.historyAmountSource)dim.historyAmountSource=catalog[spans.find(s=>s.from<dates.at(-1))?.source]??null;
  return {evidence:{version,rawMonths,sources:catalog,spans},retained};
}
