import fs from 'node:fs';
import {minuteEndpoints,parseMinutePayload} from '../intraday-source.js';
import {minuteFeedStatus,replayMinuteBars,tapeMetrics} from '../intraday-engine.js';

const symbols=['600036.SS','600519.SS','000001.SZ','002594.SZ','300750.SZ','688981.SS'];
const site='https://460728888-alt.github.io',calendar=JSON.parse(fs.readFileSync('data/calendar.json','utf8'));
async function sample(symbol,provider) {
 const endpoint=minuteEndpoints(symbol),origin=provider==='tencent'?'https://gu.qq.com/':'https://data.eastmoney.com/';
 const response=await fetch(endpoint[provider],{
  headers:{Origin:site,Referer:origin,Accept:'application/json','User-Agent':'Mozilla/5.0 AllenMinuteResearch/1'},
  signal:AbortSignal.timeout(10000),
 });
 const cors=response.headers.get('access-control-allow-origin');
 if(!response.ok)throw Error('http_'+response.status);
 const raw=await response.json(),receipt=Date.now(),result=parseMinutePayload(raw,endpoint,provider,receipt);
 const rows=result.bars.filter(r=>calendar.sessions.includes(r.date));
 const status=minuteFeedStatus({now:receipt,calendar,latest:rows.at(-1)});
 return {...result,bars:rows,cors,feedStatus:status};
}
const tasks=await Promise.all(symbols.map(async symbol=>{
 const outcomes=await Promise.allSettled(['tencent','eastmoney'].map(provider=>sample(symbol,provider)));
 return {symbol,sources:Object.fromEntries(outcomes.map((out,i)=>[['tencent','eastmoney'][i],
  out.status==='fulfilled'?{state:'received',...out.value}:{state:'failed',error:out.reason?.cause?.code||out.reason?.message||'unknown'}]))};
}));
const rows=[];
for(const task of tasks){
 const a=task.sources.tencent,b=task.sources.eastmoney,tx=a.bars??[],em=b.bars??[];
 const byEnd=new Map(em.map(r=>[r.end,r]));
 const common=tx.filter(r=>byEnd.has(r.end));
 const same=common.filter(r=>['open','high','low','close'].every(k=>Math.abs(r[k]-byEnd.get(r.end)[k])<=.005));
 task.crossCheck={common:common.length,allPricesAgree:same.length};
 // Replay has simulated observation times and a single source. Later publication is not backdated as a real signal.
 const selected=tx.length?tx:em;
 const provider=tx.length?'tencent':em.length?'eastmoney':null;
 const tape=replayMinuteBars(task.symbol,selected);
 rows.push({symbol:task.symbol,provider,bars:selected,metrics:tapeMetrics(tape),forecasts:tape.forecasts,events:tape.events});
}
const compact=tasks.map(t=>({symbol:t.symbol,crossCheck:t.crossCheck,sources:Object.fromEntries(Object.entries(t.sources).map(([k,v])=>[k,{
 ...v,...(v.bars?{validBars:v.bars.length}:{}),bars:undefined
}]))}));
const result={sourceCheckedAt:new Date().toISOString(),symbols,compact,rows:rows.map(({symbol,provider,bars,metrics})=>({symbol,provider,rows:bars.length,first:bars[0]?.end,last:bars.at(-1)?.end,metrics})),
 predictionMode:'historical_replay',probabilitiesEnabled:false};
fs.mkdirSync('minute-evidence',{recursive:false});
fs.writeFileSync('minute-evidence/probe.json',JSON.stringify(result,null,2)+'\n');
fs.writeFileSync('minute-evidence/tapes.json',JSON.stringify({result,rows})+'\n');
console.log('MINUTE_SOURCE_PROBE '+JSON.stringify(result));
