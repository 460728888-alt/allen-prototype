import fs from 'node:fs/promises';
import {assertWindow, finiteNumber} from '../lib/data-contract.js';

const read = async file => JSON.parse(await fs.readFile(new URL('../' + file, import.meta.url), 'utf8'));
const [status, market, calendar] = await Promise.all(['status','market','calendar'].map(name=>read('data/'+name+'.json')));
const cutoff = market.dataThrough;
const sessions = calendar.sessions.filter(day => day <= cutoff).slice(-100);
if (!cutoff || status.generatedAt !== market.generatedAt || status.dataThrough !== cutoff || sessions.at(-1) !== cutoff || sessions.length < 60) {
  throw Error('A coherent published market and reviewed calendar are required');
}
const invalid = new Set(status.failures.filter(f => f.message?.includes('日线价格关系异常')).map(f => f.symbol));
const criteria = [
  ['SZ invalid OHLC', s => s.symbol.endsWith('.SZ') && invalid.has(s.symbol)],
  ['SS invalid OHLC', s => s.symbol.endsWith('.SS') && invalid.has(s.symbol)],
  ['SZ usable control', s => s.symbol.endsWith('.SZ') && s.data.state === 'ok'],
  ['SS usable control', s => s.symbol.endsWith('.SS') && s.data.state === 'ok']
];
const samples = criteria.flatMap(([group, select]) => {
  const members = market.stocks.filter(select).sort((a,b) => a.symbol.localeCompare(b.symbol));
  const size = Math.min(6, members.length);
  return Array.from({length:size}, (_,i) => ({
    group, stock: members[Math.floor((i + 0.5) * members.length / size)]
  }));
});

const priceFields = ['open','high','low','close'];
const error = code => Object.assign(Error(code), {code});
const pricesMatch = (a,b) => !!a && !!b && priceFields.every(field =>
  a[field] > 0 && b[field] > 0 && Math.round(a[field]*100) === Math.round(b[field]*100));
function request(provider, symbol) {
  const [code, suffix] = symbol.split('.'), sh = suffix === 'SS', identifier = (sh ? 'sh' : 'sz') + code;
  if (provider === 'Tencent') {
    const url = new URL('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get');
    url.searchParams.set('param', [identifier,'day',sessions[0],cutoff,'150',''].join(','));
    return {url, referer:'https://finance.qq.com/', decode(body) {
      const instrument = body?.data?.[identifier];
      if (body?.code !== 0 || !Array.isArray(instrument?.day)) throw error('missing_instrument_or_unadjusted_day');
      return instrument.day.map(([date, open, close, high, low, volume])=>({date,open,high,low,close,volume}));
    }};
  }
  if (provider === 'Eastmoney') {
    const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
    url.search = new URLSearchParams({secid:(sh?'1.':'0.')+code,klt:'101',fqt:'0',lmt:'150',
      beg:sessions[0].replaceAll('-',''),end:cutoff.replaceAll('-',''),fields1:'f1,f2,f3,f4,f5,f6',
      fields2:'f51,f52,f53,f54,f55,f56',ut:'fa5fd1943c7b386f172d6893dbfba10b'});
    return {url, referer:'https://quote.eastmoney.com/', decode(body) {
      const instrument = body?.data;
      if (body?.rc !== 0 || instrument?.code !== code || instrument?.market !== (sh?1:0) || !Array.isArray(instrument.klines)) {
        throw error('missing_instrument_or_unadjusted_day');
      }
      return instrument.klines.map(row=>row.split(',')).map(([date,open,close,high,low,volume])=>({date,open,high,low,close,volume}));
    }};
  }
  const url = new URL('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData');
  url.search = new URLSearchParams({symbol:identifier,scale:'240',ma:'no',datalen:'120'});
  return {url, referer:'https://finance.sina.com.cn/', decode(body) {
    if (!Array.isArray(body)) throw error('missing_daily_array');
    return body.map(({day:date,open,high,low,close,volume})=>({date,open,high,low,close,volume}));
  }};
}

async function probe(provider, symbol) {
  const {url, referer, decode} = request(provider,symbol);
  try {
    const response = await fetch(url,{headers:{Referer:referer,Accept:'application/json','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(9000)});
    if (!response.ok) throw error('HTTP_'+response.status);
    const rows = new Map();
    for (const raw of decode(await response.json())) {
      if (!sessions.includes(raw.date)) continue;
      if (rows.has(raw.date)) throw error('duplicate_day');
      rows.set(raw.date, {date:raw.date,complete:true,...Object.fromEntries([...priceFields,'volume'].map(field => [field,finiteNumber(raw[field])]))});
    }
    const last = rows.get(cutoff), recent = sessions.slice(-60).map(date=>rows.get(date));
    if (!last) throw error('missing_cutoff');
    const contract = recent.every(Boolean) ? assertWindow(recent,60) : null;
    return {state:contract?'usable':'missing_sessions', coverage:rows.size, identityEchoed:provider!=='Sina',last,rows};
  } catch (e) {
    return {state:e.code||e.cause?.code||e.name, reason:String(e.message).slice(0,100)};
  }
}
function compare(left, right) {
  const dates = sessions.slice(-20).filter(day => left?.get(day) && right?.get(day));
  return {days:dates.length,matching:dates.filter(day=>pricesMatch(left.get(day),right.get(day))).length};
}

const providers = ['Tencent','Eastmoney','Sina'], rows = [];
for (const {group,stock} of samples) {
  const {symbol} = stock, baseline = await read('data/stocks/'+symbol+'.json');
  const results = await Promise.all(providers.map(p=>probe(p,symbol)));
  const by = Object.fromEntries(providers.map((p,i)=>[p,results[i]]));
  const pairs = {};
  for (let i=0;i<providers.length;i++) {
    for(let j=i+1;j<providers.length;j++){
      const left=providers[i],right=providers[j];
      pairs[left+' / '+right]=compare(by[left].rows,by[right].rows);
    }
  }
  const last = baseline.history.find(row=>row.date===cutoff);
  rows.push({group,symbol,published:{state:stock.data.state,last},providers:Object.fromEntries(providers.map(p=>{
    const {rows:raw,...info}=by[p];
    return [p,{...info,matchesPublishedClose:info.last?.close>0&&last?.close>0?Math.round(info.last.close*100)===Math.round(last.close*100):null,
      matchesPublishedOHLC:info.last?pricesMatch(info.last,last):null}];
  })),pairs});
}
const byProvider=Object.fromEntries(providers.map(p=>[p,rows.reduce((totals,row)=>{
  const state=row.providers[p].state;
  totals[state]=(totals[state]||0)+1;
  return totals;
},{})]));
const report={schema:1,kind:'coverage_and_price_agreement_only',sampledDate:cutoff,originalStatus:status.coverage,sampleSize:rows.length,byProvider,rows};
await fs.mkdir('test-logs',{recursive:true});
await fs.writeFile('test-logs/daily-source-probe.json',JSON.stringify(report,null,2)+'\n');
console.log('DAILY_SOURCE_REPORT='+JSON.stringify(report));
