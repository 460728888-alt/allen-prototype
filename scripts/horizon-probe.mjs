import fs from 'node:fs';
import {loadMarketCalendar} from '../lib/market-calendar.js';
import {calendarExpectation} from '../lib/data-contract.js';
const expected=calendarExpectation(loadMarketCalendar(),new Date()).expected;
if(!expected)throw Error('Verified calendar missing');
const end=Date.parse(expected+'T00:00:00+08:00')+86400000,start=end-550*86400000;
fs.mkdirSync('test-results/horizon-probe',{recursive:true});const results=[];
for(const symbol of ['600036.SS','000001.SZ'])for(const mode of ['default','explicit']){
 const q=new URLSearchParams({period1:String(Math.floor(start/1000)),period2:String(Math.floor(end/1000)),interval:'1d',events:'div,splits'});
 if(mode==='explicit')q.set('includeAdjustedClose','true');
 for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
  try{
   const r=await fetch('https://'+host+'/v8/finance/chart/'+symbol+'?'+q,{headers:{'User-Agent':'Mozilla/5.0 AllenPersonalResearch/1','Accept':'application/json'},signal:AbortSignal.timeout(15000)});
   const raw=await r.text();fs.writeFileSync('test-results/horizon-probe/'+symbol+'-'+mode+'-'+host+'.json',raw);
   if(!r.ok)throw Error('HTTP '+r.status);const j=JSON.parse(raw).chart?.result?.[0];if(!j)throw Error('empty_chart');
   const ts=j.timestamp||[],quote=j.indicators?.quote?.[0],adj=j.indicators?.adjclose?.[0]?.adjclose;
   results.push({symbol,mode,host,state:'received',expected,bars:ts.length,adjustedLength:adj?.length??null,
    last:ts.slice(-3).map((t,n)=>{const i=ts.length-3+n;return {date:new Date(t*1000+8*3600000).toISOString().slice(0,10),close:quote?.close?.[i]??null,adjusted:adj?.[i]??null}})});
  }catch(e){results.push({symbol,mode,host,state:'failed',reason:String(e.message)})}
 }
}
fs.writeFileSync('test-results/horizon-probe/summary.json',JSON.stringify(results,null,2));
console.log('HORIZON_SOURCE_PROBE '+JSON.stringify(results));
