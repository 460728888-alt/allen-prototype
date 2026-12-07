import test from 'node:test';
import assert from 'node:assert/strict';
import {dualClose,examine,fee,sizeOrder,valueAccount,closingEvent} from './workstation-paper.mjs';
import {openDeliveries} from './workstation-entry-alerts.mjs';
import {mkdtemp,mkdir,writeFile,readFile,copyFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

const day='2026-12-07',at=t=>Date.parse(day+'T'+t+'+08:00');
const a={id:'fixture',session:day,openedAt:day+'T09:32:01+08:00',cashCents:5000000,perStockCents:1000000,feeBps:10,maxPremiumBps:200,volumeMultiple:1.3};
const p={symbol:'600036.SS',name:'回放标的',previousCloseCents:1000};
const cal={source:'fixture',sessions:['2026-12-04',day],validFrom:'2026-12-01',validThrough:'2026-12-31'};
const q=Object.assign([],{2:'600036',3:'10.12',4:'10.00',5:'10.02',9:'10.11',19:'10.13',20:'1550',30:'20261207093612'});
const bars=Array.from({length:6},(_,i)=>['2026120709'+(31+i),'10.05','10.12','10.15','10.01',i===5?'20':'10']);
const body=(quote=q,b=bars)=>({code:0,data:{sh600036:{qt:{sh600036:quote},m1:b}}});

test('use the observed offer, whole shares in lots, available capital and fees',()=>{
  const x=examine(a,p,body(),cal,at('09:36:14'));
  assert.equal(x.reason,'eligible');assert.equal(x.fill.askCents,1013);assert.equal(x.fill.shares,900);
  assert.equal(x.fill.grossCents,911700);assert.equal(x.fill.feeCents,912);assert.equal(x.fill.displayedDepth,1550);
  assert.equal(sizeOrder(a,p,1000,1000),900);assert.equal(sizeOrder(a,p,1013,199),100);
  assert.equal(sizeOrder(a,{symbol:'688001.SS'},1013,199),0);
  assert.equal(sizeOrder(a,p,100000,1000),0);assert.equal(fee(10101,10),11);
});
test('a missing, old, unconfirmed or expensive quote never executes',()=>{
  for(const change of [{19:'10.21'},{3:'9.99'},{20:'0'},{9:'10.20'},{4:'9.89'},{2:'600000'},{30:'20261207093000'}]){
    assert.ok(!examine(a,p,body(Object.assign([...q],change)),cal,at('09:36:14')).fill);
  }
  assert.ok(!examine(a,p,body(),cal,at('09:40:14')).fill);
  assert.ok(!examine(a,p,body(q,bars.map(b=>[...b.slice(0,5),'10'])),cal,at('09:36:14')).fill);
  assert.ok(!examine({...a,openedAt:day+'T09:36:13+08:00'},p,body(),cal,at('09:36:14')).fill);
});
test('value positions at their verified price and preserve the unknown closing balance when a mark is missing',()=>{
  const f=examine(a,p,body(),cal,at('09:36:14')).fill;
  assert.equal(valueAccount(a,[],{}).equityCents,5000000);
  const pending=valueAccount(a,[f],{});assert.equal(pending.equityCents,null);assert.equal(pending.cashCents,4087388);
  const result=valueAccount(a,[f],{[p.symbol]:{priceCents:1050}});
  assert.equal(result.marketValueCents,945000);assert.equal(result.equityCents,5032388);assert.equal(result.pnlCents,32388);
  assert.equal(closingEvent(a,result,at('14:59:59')),null);assert.equal(closingEvent(a,pending,at('15:01:00')),null);
  const report=closingEvent(a,result,at('15:01:00'));assert.equal(report.key,'paperclose:'+day);
  assert.match(report.body,/总资产 50,323.88 元/);assert.match(report.body,/盈亏 \+323.88 元/);
  assert.throws(()=>valueAccount(a,[f,f],{}));
});
test('closing quote must match two feeds with post-close timestamps for the same stock and date',()=>{
  const close=Object.assign([...q],{3:'10.50',30:'20261207150003'});
  const sina=Object.assign(Array(33).fill('0'),{2:'10',3:'10.50',30:day,31:'15:00:01'});
  const make=(row=sina,code='sh600036')=>'var hq_str_'+code+'="'+row.join(',')+'";';
  assert.equal(dualClose(a,p,body(close),make(),at('15:01:00')).priceCents,1050);
  for(const change of [{3:'10.51'},{30:'2026-12-04'},{31:'14:59:59'}])
    assert.equal(dualClose(a,p,body(close),make(Object.assign([...sina],change)),at('15:01:00')),null);
  assert.equal(dualClose(a,p,body(close),make(sina,'sh600037'),at('15:01:00')),null);
  assert.equal(dualClose(a,p,body(close),make(),at('14:59:59')),null);
});
test('closing notification and optional delay notification deduplicate independently',()=>{
  const db=openDeliveries(':memory:');
  try{
    const now=Date.now(),pending={key:'paperpending:'+day,expires:now+300000},final={key:'paperclose:'+day,expires:now+300000};
    db.mark('chat',pending.key);assert.deepEqual(db.pending('chat',[pending,final]),[final]);
    db.mark('chat',final.key);assert.deepEqual(db.pending('chat',[pending,final]),[]);
  }finally{db.close()}
});

test('a restarted monitor settles an isolated funded account from the right published close and delivers identical figures on retry',async()=>{
  const base=await mkdtemp(join(tmpdir(),'allen-paper-test-'));
  try{
    const module='workstation-paper.mjs',source=new URL('./'+module,import.meta.url);
    await copyFile(source,join(base,module));
    for(const file of ['workstation-health.mjs','workstation-watch.mjs','allen-prototype/allen-prototype-main/intraday-engine.js','allen-prototype/allen-prototype-main/intraday-source.js']){
      const dest=join(base,file);await mkdir(dirname(dest),{recursive:true});
      await writeFile(dest,'export * from '+JSON.stringify(new URL('./'+file,import.meta.url).href));
    }
    await writeFile(join(base,'package.json'),'{"type":"module"}');
    const session='2024-12-06',batch=session+'T08:30:00Z',id='paper-50000-'+session;
    const store=join(base,'workstation-private','paper-sim'),data=join(base,'allen-prototype','allen-prototype-main','data');
    await mkdir(store,{recursive:true});await mkdir(data,{recursive:true});
    const save=(dir,name,doc)=>writeFile(join(dir,name),JSON.stringify(doc));
    const mandate={...a,schema:1,id,session,openedAt:session+'T10:00:00+08:00',holdToClose:true,candidates:[p]};
    await save(store,'session.json',mandate);
    await save(store,'fill-'+session+'-'+p.symbol+'.json',{account:id,session,symbol:p.symbol,name:p.name,
      quoteAt:session+'T10:04:12+08:00',at:session+'T10:04:13+08:00',shares:900,askCents:1013,displayedDepth:1550,grossCents:911700,feeCents:912});
    await save(data,'status.json',{generatedAt:batch,dataThrough:session,closingCheck:{date:session}});
    await save(data,'market.json',{generatedAt:batch,dataThrough:session,stocks:[{symbol:p.symbol,price:10.50,
      dataThrough:session,generatedAt:batch,data:{state:'ok',priceBasis:'judgment_day_raw'},source:{closingCheck:{state:'match',date:session}}}]});
    await save(data,'calendar.json',{sessions:[session]});
    const mod=await import(pathToFileURL(join(base,module)));
    await mod.paperTick();const [report]=await mod.paperChat();
    assert.equal(report.key,'paperclose:'+session);assert.match(report.body,/50,323.88/);
    const receipt=join(store,'close-'+session+'.json'),original=await readFile(receipt);
    await mod.paperTick();assert.deepEqual(await readFile(receipt),original);assert.equal((await mod.paperReport()).state,'closed');
  }finally{if(dirname(base)===tmpdir())await rm(base,{recursive:true,force:true})}
});
