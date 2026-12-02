import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutUniverse,selectGraphEdges} from './universe-graph.js';

test('galaxy layout places each security inside its own industry and is stable across ranking changes',()=>{
  const stocks=Array.from({length:200},(_,i)=>({symbol:'test-'+i,sectorId:'sector-'+(i%31)}));
  const sectors=Array.from({length:31},(_,i)=>({id:'sector-'+i,name:'测试行业 '+i}));
  const index=layoutUniverse(stocks,sectors);
  const reverse=layoutUniverse([...stocks].reverse(),[...sectors].reverse());
  assert.equal(index.groups.length,31);
  assert.equal(index.positions.size,stocks.length);
  for(const g of index.groups){
    for(const symbol of g.stocks){
      const p=index.positions.get(symbol);
      assert.equal(p.sectorId,g.id);
      assert.ok(((p.x-g.x)/g.r)**2+((p.y-g.y)/(g.r*.84))**2<=1);
      assert.deepEqual(p,reverse.positions.get(symbol));
    }
    for(const other of index.groups){
      if(g===other)continue;
      assert.ok(Math.hypot(g.x-other.x,g.y-other.y)>=g.r+other.r);
    }
  }
});

test('missing industry stays unclassified, invalid entries cannot create extra stars',()=>{
  const empty=layoutUniverse().bounds;
  assert.ok(Object.values(empty).every(Number.isFinite));
  const result=layoutUniverse([{symbol:'X'},null,{symbol:'X',sectorId:'later'},{}]);
  assert.equal(result.positions.size,1);
  assert.deepEqual(result.groups.map(g=>g.id),['unclassified']);
});

test('visible edges retain relation types, explicit commercial direction, and a hard draw budget',()=>{
  const nodes=new Set(['A','B','C','D']);
  const edges=[
    {from:'A',to:'B',kind:'coMovement',strength:-.83,directed:true},
    {from:'B',to:'A',kind:'coMovement',strength:-.83},
    {from:'A',to:'B',kind:'competition'},
    {source:'B',target:'A',type:'supplyChain',strength:.8,directed:true},
    {source:'A',target:'B',type:'supplyChain',strength:.8,directed:true},
    {from:'A',to:'C',kind:'industry',strength:.8},
    {from:'C',to:'A',kind:'industry',strength:.25},
    {from:'B',to:'C',kind:'concept',strength:1},
    {from:'A',to:'not-visible',kind:'industry'},
    {from:'A',to:'D',kind:'guess'},
    {from:'A',to:'A',kind:'competition'}
  ];
  const drawn=selectGraphEdges(edges,nodes,'A');
  assert.equal(drawn.length,5);
  assert.equal(drawn.find(e=>e.kind==='coMovement').directed,false);
  assert.equal(drawn.find(e=>e.kind==='coMovement').strength,.83);
  assert.equal(drawn.find(e=>e.kind==='industry').strength,null);
  assert.equal(drawn.filter(e=>e.kind==='supplyChain'&&e.directed).length,2);
  assert.equal(selectGraphEdges(edges,nodes,null,2).length,2);
  assert.ok(drawn.every(e=>e.from==='A'||e.to==='A'));
});

test('five thousand synthetic securities need one location each and no stock pair generation',()=>{
  const stocks=Array.from({length:5000},(_,i)=>({symbol:'s'+i,sectorId:'g'+(i%84)}));
  const map=layoutUniverse(stocks);
  assert.equal(map.positions.size,5000);
  assert.equal(map.groups.reduce((n,g)=>n+g.stocks.length,0),5000);
  assert.ok(Object.values(map.bounds).every(Number.isFinite));
});