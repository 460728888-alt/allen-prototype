import test from 'node:test';
import assert from 'node:assert/strict';
import {buildUniverseRelations,relationsFromSnapshot,relationsForStock} from './universe-relations.js';

// Synthetic prices only for checking the estimator, never included in the published snapshot.
function fixture(count=40){
  let seed=84613;
  const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296-.5;};
  const dates=[];
  for(let t=Date.parse('2025-01-02T00:00:00Z');dates.length<260;t+=86400000){
    const d=new Date(t);
    if(![0,6].includes(d.getUTCDay()))dates.push(d.toISOString().slice(0,10));
  }
  const stocks=Array.from({length:count},(_,i)=>({symbol:String(600000+i)+'.SS',industryId:'行业'+i%4,series:{close:[]}}));
  let prev=0;
  for(let i=0;i<dates.length;i++){
    const market=noise()*.05, sector=Array.from({length:4},()=>noise()*.035);
    const original=noise()*.05;
    for(const [j,stock] of stocks.entries()){
      const own=j===0?original:j===4?prev*.98+noise()*.001:noise()*.02;
      const r=market+sector[j%4]+own;
      stock.series.close.push((stock.series.close.at(-1)??100)*(1+r));
    }
    prev=original;
  }
  const dataThrough=dates.at(-1),generatedAt=dataThrough+'T08:13:00.000Z';
  return {stocks,dates,dataThrough,generatedAt,marketGeneratedAt:dataThrough+'T07:25:00.000Z'};
}
const snap=fixture();
const database=relationsFromSnapshot(snap);
const sourceEdge=(result,from,to)=>result.coMovement.find(e=>e.from===from&&e.to===to);

test('sparse pair discovery and independent typed stores are stable under input reordering',()=>{
  const reordered=relationsFromSnapshot({...snap,stocks:[...snap.stocks].reverse()});
  assert.deepEqual(reordered,database);
  assert.ok(database.coverage.pairsTested<=3*snap.stocks.length);
  assert.ok(database.coverage.pairsTested<snap.stocks.length*(snap.stocks.length-1)/2);
  assert.equal(database.coverage.adjustedPairs,database.coMovement.length);
  assert.deepEqual([database.concept.length,database.competition.length,database.supplyChain.length],[0,0,0]);
  const peers=relationsForStock(database,snap.stocks[0].symbol,snap.dataThrough).filter(e=>e.kind==='industry');
  assert.equal(peers.length,6);
  assert.ok(peers.every(p=>p.strength===null&&p.to!==p.from));
});

test('common industry/market variation is removed before reporting held-out correlations',()=>{
  const raw=database.coMovement.filter(x=>x.from!=='600000.SS'&&x.to!=='600004.SS');
  const same=raw.filter(x=>Number(x.from.slice(0,6))%4===Number(x.to.slice(0,6))%4);
  const mean=key=>same.reduce((n,x)=>n+Math.abs(x[key]),0)/same.length;
  assert.ok(mean('rawCorrelation')>.60);
  assert.ok(mean('adjustedCorrelation')<.25);
  const edge=sourceEdge(database,'600000.SS','600004.SS');
  assert.ok(edge);
  assert.equal(edge.lag.status,'stable');
  assert.equal(edge.lag.leader,'600000.SS');
  assert.equal(edge.lag.follower,'600004.SS');
  assert.equal(edge.sampleSize,120);
  assert.ok(edge.folds.every(f=>f.n===40&&f.forward>.65&&f.from<=f.through));
  assert.equal(edge.conditional.fromTo.length,3);
  assert.ok(edge.conditional.fromTo.every((r,i)=>r.horizon===[1,3,5][i]&&r.up<=r.n&&
    (r.status==='descriptive'?r.interval.length===2&&r.frequency>=0:r.frequency===null&&r.interval===null)));
});

test('missing industry peers gives descriptive raw association only',()=>{
  const few=fixture(8),out=relationsFromSnapshot(few);
  assert.ok(out.coMovement.length>0);
  assert.ok(out.coMovement.every(x=>x.adjustedCorrelation===null&&x.sampleSize===0&&x.strength===null&&
    x.conditional.fromTo.every(r=>r.n===0&&r.frequency===null)&&x.lag.status==='insufficient'));
});

test('later revisions cannot change earlier folds; opportunities spanning fold ends are purged',()=>{
  const period=sourceEdge(database,'600000.SS','600004.SS');
  const altered={...snap,stocks:snap.stocks.map(stock=>({...stock,series:{close:stock.series.close.map((p,i)=>
    i>=snap.dates.length-40?p*(i%2?.85:1.10):p)}}))};
  const result=sourceEdge(relationsFromSnapshot(altered),'600000.SS','600004.SS');
  assert.deepEqual(result.folds.slice(0,2),period.folds.slice(0,2));
  const later=structuredClone(snap);
  later.dates.push('2027-01-04');
  for(const stock of later.stocks)stock.series.close.push(9999999);
  assert.deepEqual(relationsFromSnapshot(later),database);
  // H-session closed positions cannot overlap within any of the three 40-session tests.
  for(const row of period.conditional.fromTo)assert.ok(row.n<=3*Math.floor(39/row.horizon));
});

test('a missing daily close cannot become a zero return or bridge a suspension',()=>{
  const changed=structuredClone(snap);
  changed.stocks[0].series.close[changed.dates.length-6]=null;
  const edge=sourceEdge(relationsFromSnapshot(changed),'600000.SS','600004.SS');
  assert.equal(edge.rawSampleSize,118);
  assert.equal(edge.sampleSize,118);
  assert.equal(edge.folds.at(-1).n,38);
});

test('only evidenced facts enter the source-specific store, available as of their observation time',()=>{
  const known=snap.dates.at(-3),from=snap.stocks[0].symbol,to=snap.stocks[1].symbol;
  const legal={id:'synthetic-contract',from,to,kind:'supplyChain',label:'合成合同页面，仅测试',
    role:'supplier_to_customer',validThrough:'2027-03-31',evidence:{
      source:'合成测试来源',title:'合成测试合同',quote:'供货方与采购方以及相关条款。',locator:'第1页',
      url:'https://static.cninfo.com.cn/finalpage/2025-12-01/1.pdf',publishedAt:snap.dates.at(-9),observedAt:known+'T01:00:00Z'
    }};
  assert.throws(()=>relationsFromSnapshot({...snap,marketGeneratedAt:snap.dataThrough+'T06:55:00Z'}));
  assert.throws(()=>relationsFromSnapshot({...snap,generatedAt:snap.dataThrough+'T07:15:00Z'}));
  const business=relationsFromSnapshot(snap,[
    legal,{...legal,id:'forged',evidence:{...legal.evidence,url:'https://cninfo.com.cn.example.org/file'}},
    {...legal,id:'no-role',role:'assumed'}, {...legal,id:'too-early',evidence:{...legal.evidence,observedAt:'2035-01-01T00:00:00Z'}},
    {...legal,id:'duplicate-conflict'}, {...legal,id:'duplicate-conflict',to:snap.stocks[2].symbol}
  ]);
  assert.equal(business.supplyChain.length,1);
  assert.equal(business.supplyChain[0].validThrough,legal.validThrough);
  assert.equal(business.supplyChain[0].strength,null);
  assert.deepEqual(relationsForStock(business,to,snap.dates.at(-4)),[]);
  assert.deepEqual(relationsForStock(business,to,known),business.supplyChain);
  assert.equal(relationsForStock(business,to,known)[0].from,from);
  assert.deepEqual(relationsForStock(business,to,'2030-01-01'),[]);
  assert.throws(()=>buildUniverseRelations({sessions:['not-a-day'],asOf:snap.generatedAt,dataThrough:snap.dataThrough}));
});
