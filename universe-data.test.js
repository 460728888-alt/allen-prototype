import { retainAmountHistory } from './scripts/universe-amount-cache.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { alignSeries, chooseSample, industryEvidence, researchMarks, volumeRatio } from './scripts/universe-data.mjs';
import { parseQuote, parseKlines, collectDimensions } from './scripts/universe-sizing.mjs';
const date='2026-12-02',now=new Date(date+'T16:00:00+08:00'),at=now.toISOString(),symbol='600809.SS';
const source={provider:'Yahoo Finance / query1.finance.yahoo.com'};
const stock={symbol,generatedAt:at,dataThrough:date,price:10,source,structure:{stage:'向上突破待确认'},levels:{state:'ok',dataThrough:date,breakout:10}};
const row=(date,close=10)=>({date,complete:true,open:close,high:close+1,low:close-1,close,volume:101,scaleFactor:1});
const dates=['2026-11-27','2026-11-30','2026-12-01',date];
const detail={...stock,data:{priceBasis:'judgment_day_raw',state:'ok',complete:true,corporateActions:[{type:'splits',date:dates[1]}]},
 history:[row(dates[0]),row(dates[1]),row(date)]};
test('star chart preserves gaps and guards split-affected volume and unverified batch history',()=>{
 const s=alignSeries(stock,detail,dates);
 assert.deepEqual(s.close,[10,10,null,10]);
 assert.deepEqual(s.volume,[null,null,null,101]);
 assert.equal(s.rawBars.size,3);
 assert.equal(alignSeries(stock,{...detail,generatedAt:'old'},dates),null);
 assert.equal(alignSeries(stock,{...detail,history:[...detail.history,row(date)]},dates),null);
 assert.equal(alignSeries(stock,{...detail,history:[row(date,11)]},dates),null);
});
test('industry membership is from the exact observed issuer profile, not a sector guessed from a name',()=>{
 const c={state:'ok',symbol,industry:'合成行业',observedAt:at,source:{provider:'东方财富公司资料',url:'https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/CompanySurveyAjax?code=SH600809'}};
 const entry={path:'data/research/'+symbol+'.json',bundleId:'a'};
 const read=(company,atNow=now)=>industryEvidence(stock,entry,{symbol,bundleId:'a',company},atNow);
 assert.equal(read(c).industry,'合成行业');
 assert.equal(read({...c,industry:'--'}),null);
 assert.equal(read({...c,observedAt:'2026-12-03T08:00:00Z'}),null);
 assert.equal(read({...c,source:{...c.source,url:c.source.url.replace('600809','600111')}}),null);
 assert.equal(read(c,new Date('2026-12-10T12:00Z')),null);
});
test('sample balances sectors deterministically and appends no ineligible example stock',()=>{
 const data=Array.from({length:10},(_,i)=>({stock:{symbol:'60000'+i+'.SS'},sector:{industry:i%3===0?'甲':'乙'}}));
 const get=()=>chooseSample(data,[],4).map(s=>s.stock.symbol);
 assert.equal(get().length,4);assert.deepEqual(get(),get());
 assert.equal(get().filter(code=>Number(code.slice(5,6))%3===0).length,2);
 assert.ok(!get().includes('600438.SS'));
});
test('comparison core retains stable issuer peers before filling breadth, without using performance',()=>{
 const rows=Array.from({length:320},(_,i)=>({
   stock:{symbol:String(600100+i)+'.SS',price:100+i},
   sector:{industry:i<160?'比较'+String(Math.floor(i/20)).padStart(2,'0'):'其他'+String(Math.floor((i-160)/2)).padStart(3,'0')}
 }));
 for(const source of [rows,[...rows].reverse()]){
   const selected=chooseSample(source,[],200);
   assert.equal(selected.length,200);
   assert.equal(new Set(selected.map(x=>x.stock.symbol)).size,200);
   const covered=new Set(selected.map(x=>x.sector.industry));
   assert.equal(covered.size,88);
   for(let group=0;group<8;group++){
     for(let i=0;i<8;i++)assert.ok(selected.some(x=>x.stock.symbol===String(600100+group*20+i)+'.SS'));
   }
 }
});
test('marker dates and unrounded volume threshold do not turn individual conditions into a research candidate',()=>{
 const components=['priorTrend','pullback','volumeDry','compression'].map(id=>({id,max:1,points:['volumeDry','compression'].includes(id)?0:1}));
 const data={research:{state:'ok',windowThrough:date,components,reviewCandidate:true},stage:{id:'trigger'}};
 assert.equal(volumeRatio([...Array(20).fill(100),150]),1.5);
 assert.equal(volumeRatio([...Array(19).fill(100),null,150]),null);
 assert.deepEqual(researchMarks(stock,data,1.4999).markers.map(x=>x.id),['priorTrend','pullback']);
 assert.equal(researchMarks(stock,data,1.5).opportunity,true);
 assert.equal(researchMarks(stock,{...data,research:{...data.research,windowThrough:'2026-12-01'}},2).markers.length,0);
 assert.equal(researchMarks(stock,{...data,research:{...data.research,reviewCandidate:false}},2).opportunity,false);
});
function quoteFixture(stamp='20261202150500'){
 const fields=Array(50).fill('');
 Object.assign(fields,{2:'600809',3:'10.00',4:'9.00',5:'9.50',30:stamp,33:'10.50',34:'9.00',35:'10.00/1000/987654',36:'1000',37:'99',45:'45.06'});
 return 'v_sh600809="'+fields.join('~')+'";';
}
test('sizing uses independently typed true amounts and total market cap in yuan only on a completed session',()=>{
 const q=parseQuote(quoteFixture(),date,now).get('sh600809');
 assert.equal(q.amount,987654);assert.equal(q.marketCap,4506000000);
 for(const wrong of ['20261201150500','20261202113000','20261202235959'])assert.equal(parseQuote(quoteFixture(wrong),date,now).size,0);
 assert.equal(parseQuote(quoteFixture()+quoteFixture(),date,now).size,0);
 assert.equal(parseQuote(quoteFixture().replace('~99~','~11~'),date,now).get('sh600809').amount,null);
});
test('historical turnover requires actual provider code, day, raw OHLC and share/lot reconciliation',()=>{
 const raw=new Map([[date,{open:9.5,high:10.5,low:9,close:10,volume:100013}]]);
 const input={rc:0,data:{market:1,code:'600809',klines:[date+',9.50,10,10.50,9,1000,987654']}};
 assert.equal(parseKlines(input,'1.600809',dates,raw).get(date).amount,987654);
 assert.equal(parseKlines(input,'0.000001',dates,raw),null);
 assert.equal(parseKlines({...input,data:{...input.data,klines:[...input.data.klines,...input.data.klines]}},'1.600809',dates,raw),null);
 assert.equal(parseKlines(input,'1.600809',dates,new Map([[date,{...raw.get(date),open:9.51}]])).size,0);
 assert.equal(parseKlines(input,'1.600809',dates,new Map([[date,{...raw.get(date),volume:9999}]])).size,0);
});
test('optional source outage keeps missing dimensions null and index coverage empty',async()=>{
 const q=await collectDimensions([{symbol,rawBars:new Map()}],dates,{fetchImpl:async()=>{throw Error('offline fixture')},clock:()=>now.getTime()});
 assert.equal(q.dims.get(symbol).amount,null);assert.equal(q.dims.get(symbol).marketCap,null);
 assert.deepEqual(q.dims.get(symbol).amounts,[null,null,null,null]);assert.deepEqual(q.indices,[]);
});

test('retain actual reported turnovers on transport failure; preserve date-specific provenance and reject corrections',()=>{
 const first='2026-11-30',last='2026-12-01',next='2026-12-02',d1=[first,last],d2=[first,last,next];
 const raw={open:10,high:11,low:9,close:10,volume:1999},mk=days=>({rawBars:new Map(days.map(d=>[d,{...raw}])),close:days.map(()=>10),volume:days.map(()=>1999)});
 const prevAt='2026-12-01T10:00:00Z',nowAt=new Date('2026-12-02T10:30:00Z');
 const src={provider:'东方财富不复权日线成交额',observedAt:prevAt,url:'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.600809&klt=101&fqt=0&beg=20261130&end=20261201'};
 const filled={amounts:[19999,20001],amount:20001,amountSource:src,historyAmountSource:src,historyUnavailable:false};
 const issuer={symbol,source};
 const a=retainAmountHistory({stock:issuer,series:mk(d1),dates:d1,dim:filled,marketAt:prevAt,now:new Date(prevAt)});
 const prior={schema:1,version:'a-share-universe-1',dataThrough:last,dates:d1,generatedAt:prevAt,marketGeneratedAt:prevAt};
 const previous={symbol,priceSource:source,historyAmountSource:src,amountSource:src,amountEvidence:a.evidence,series:{close:[10,10],volume:[1999,1999],amount:[19999,20001]}};
 const blank=(length=3)=>({amounts:Array(length).fill(null),amount:null,amountSource:null,historyAmountSource:null,historyUnavailable:true,quoteUnavailable:true});
 const run=(dim,series=mk(d2),old=previous,config={})=>retainAmountHistory({stock:issuer,series,dates:d2,dim,prior,priorStock:old,marketAt:nowAt.toISOString(),now:nowAt,...config});
 const complete=blank(),b=run(complete);
 assert.deepEqual(complete.amounts,[19999,20001,null]);
 assert.equal(complete.amount,null);assert.equal(b.retained,2);assert.equal(b.evidence.sources.length,1);
 assert.deepEqual(b.evidence.sources[0],src);
 const revised=mk(d2);revised.rawBars.get(last).open=9.9;
 const partial=blank();assert.equal(run(partial,revised).retained,1);
 assert.deepEqual(partial.amounts,[19999,null,null]);
 const rejected=blank();rejected.historyUnavailable=false;assert.equal(run(rejected).retained,0);
 const oldFormat={...previous,amountEvidence:null};
 assert.equal(run(blank(),mk(d2),oldFormat).retained,0);
 const same=blank(2);run(same,mk(d1),oldFormat,{dates:d1,marketAt:prevAt});assert.deepEqual(same.amounts,[19999,20001]);
 const invalidSource={...oldFormat,amountSource:{...src,url:src.url.replace('600809','600111')}};
 const other=blank(2);run(other,mk(d1),invalidSource,{dates:d1,marketAt:prevAt});assert.deepEqual(other.amounts,[19999,null]);
 const conflict=blank(2);conflict.quoteUnavailable=false;
 run(conflict,mk(d1),oldFormat,{dates:d1,marketAt:prevAt});assert.deepEqual(conflict.amounts,[19999,null]);
});
