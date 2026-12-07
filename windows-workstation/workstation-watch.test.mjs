import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePlan,volumeRatio,checkWatchQuote} from './workstation-watch.mjs';
import {entryQuote,openDeliveries} from './workstation-entry-alerts.mjs';
const dates=['2026-12-04','2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11'];
const calendar={source:'test',sessions:dates,validFrom:'2026-12-01',validThrough:'2026-12-31'};
const version='next-open-relative-watch-five-v2';
const p={name:'测试标的',symbol:'600036.SS',close:42,breakout:42,maxAsk:42.5,invalidation:41.5,probability:.55,expectedNet:.01};
const plan={version,rules:{version},origin:dates[0],entry:dates[1],due:dates[5],sealedAt:dates[0]+'T18:00:00+08:00',batch:'abc',picks:[p]};
const status={generatedAt:'abc',dataThrough:dates[0],closingCheck:{date:dates[0]}};
test('only eligible on-time immutable cohorts are displayed',()=>{
  assert.ok(validatePlan(plan,status,calendar));
  assert.ok(validatePlan({...plan,picks:[]},status,calendar));
  for(const bad of [{sealedAt:dates[1]+'T09:15:00+08:00'},{picks:[p,p]},{batch:'other'},{due:dates[4]}]){
    assert.equal(validatePlan({...plan,...bad},status,calendar),false);
  }
});
test('stock, bid-side availability, observed sell quote, daily stop, volume continuity and freshness',()=>{
  const now=Date.parse(dates[1]+'T09:36:16+08:00');
  const quote=Object.assign([],{2:'600036',3:'42.16',4:'42',5:'42.05',19:'42.17',20:'10',30:'20261207093612',34:'41.98'});
  const bars=Array.from({length:6},(_,i)=>['2026120709'+(31+i),'42.1','42.12','42.15','42.01',i===5?'20':'10']);
  const run=(q=quote,b=bars,at=now)=>checkWatchQuote(plan,p,{code:0,data:{sh600036:{qt:{sh600036:q},m1:b}}},calendar,at,entryQuote);
  assert.equal(run().ask,42.17);assert.equal(run().volumeRatio,2);
  for(const change of [{5:'43'},{19:'42.51'},{34:'41.50'},{20:'0'}])assert.equal(run(Object.assign([...quote],change)),null);
  assert.equal(run(quote,bars.slice(1)),null);assert.equal(volumeRatio([]),null);
  assert.equal(run(quote,bars.map(b=>[...b.slice(0,5),'10'])),null);
  assert.throws(()=>run(quote,bars,now+100000));
});
test('missed current quotes become separately labelled retrospective notifications and deduplicate',()=>{
  const db=openDeliveries(':memory:');
  try{
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const e={key:'watchlive:600036.SS@2026-12-04',entrySession:day,title:'观察',body:'参考卖一',expires:Date.now()-100};
    db.record(e);
    const rows=db.missedWatch();
    assert.equal(rows.length,1);assert.match(rows[0].title,/已过期/);
    db.mark('chat',e.key);assert.deepEqual(db.pending('chat',rows),[]);
    assert.deepEqual(db.missedWatch(Date.now()+8*60000),[]);
  }finally{db.close()}
});
