import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutUniverse,selectGraphEdges,fitUniverseViewport} from './universe-graph.js';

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

test('only wide mode redistributes whole industries, covering the dashboard without distorting stock orbits',()=>{
  const stocks=Array.from({length:200},(_,i)=>({symbol:'s'+i,sectorId:'industry '+(i%89)}));
  const canonical=layoutUniverse(stocks), original=JSON.stringify(canonical.groups);
  const ordinary=fitUniverseViewport(canonical,708,254);
  assert.equal(ordinary.layout,canonical);
  assert.equal(ordinary.scale,Math.min((708-54)/(canonical.bounds.right-canonical.bounds.left),
    (254-76)/(canonical.bounds.bottom-canonical.bounds.top)));
  for(const [width,height] of [[708,254],[1024,328],[360,244]]){
    const {layout,scale}=fitUniverseViewport(canonical,width,height,true);
    const coordinates=[...layout.positions.values()];
    const extent=(axis)=>(Math.max(...coordinates.map(p=>p[axis]))-Math.min(...coordinates.map(p=>p[axis])))*scale;
    assert.ok(extent('x')>=width*.70&&extent('x')<=width*.86);
    assert.ok(extent('y')<=height-32);
    const byId=new Map(canonical.groups.map(g=>[g.id,g]));
    for(const g of layout.groups){
      const base=byId.get(g.id);
      assert.equal(base.r,g.r);
      for(const symbol of g.stocks){
        const expected=canonical.positions.get(symbol),actual=layout.positions.get(symbol);
        assert.equal(actual.y-g.y,expected.y-base.y);
        assert.ok(Math.abs((actual.x-g.x)-(expected.x-base.x))<1e-8);
      }
    }
  }
  assert.equal(JSON.stringify(canonical.groups),original);
});

test('a width change can return to the original orbit layout without cumulative stretching',()=>{
  const map=layoutUniverse(Array.from({length:200},(_,i)=>({symbol:String(i),sectorId:'g'+i%89})));
  const wide=fitUniverseViewport(map,708,254,true);
  assert.notEqual(wide.layout,map);
  assert.equal(fitUniverseViewport(map,260,480,true).layout,map);
  const repeat=fitUniverseViewport(map,708,254,true);
  assert.deepEqual(repeat.layout.groups,wide.layout.groups);
  const lonely=layoutUniverse([{symbol:'single',sectorId:'one'}]);
  assert.equal(fitUniverseViewport(lonely,1000,220,true).layout,lonely);
});

test('portrait screen rotates sector centres while retaining in-sector offsets and all stock identities',()=>{
  const map=layoutUniverse(Array.from({length:70},(_,i)=>({symbol:'s'+i,sectorId:'g'+i%24})));
  const view=fitUniverseViewport(map,370,450,false,true);
  const groups=new Map(view.layout.groups.map(g=>[g.id,g]));
  for(const g of map.groups){
    const fitted=groups.get(g.id);
    assert.equal(fitted.y,g.x);
    assert.equal(fitted.x,-g.y);
    for(const symbol of g.stocks){
      const a=map.positions.get(symbol),b=view.layout.positions.get(symbol);
      assert.ok(Math.abs((b.x-fitted.x)-(a.x-g.x))<1e-8 && Math.abs((b.y-fitted.y)-(a.y-g.y))<1e-8);
    }
  }
});
