import test from 'node:test';
import assert from 'node:assert/strict';
import {describeCandidate,describePeriod} from './decision-summary.js';

const snapshot = {
 stock:{symbol:'600276.SS', price:48.18, dataThrough:'2026-12-01', data:{state:'ok'},
 levels:{state:'ok',dataThrough:'2026-12-01',breakout:51.14,invalidation:45.62}},
 research:{state:'ok',reviewCandidate:true,reason:'先涨后回调',support:['量价依据'],confirmation:'原确认条件',invalidation:'原失效条件'},
 stage:{id:'compression'}
};

test('a short conclusion uses the exact verified thresholds and a triggered signal still waits', () => {
 const now=describeCandidate(snapshot,'short');
 assert.equal(now.action,'先观察，等收盘确认');
 assert.match(now.wait,/51\.14 元.*20 个交易日平均的 1\.5 倍/);
 assert.match(now.stop,/45\.62 元或以下/);
 const triggered=describeCandidate({...snapshot,stage:{id:'trigger'}},'short');
 assert.match(triggered.action,/条件刚触及/);
 assert.match(triggered.wait,/1–3 个交易日.*51\.14/);
 const mismatched={...snapshot,stock:{...snapshot.stock,dataThrough:'2026-11-30'}};
 assert.equal(describeCandidate(mismatched,'short').wait,'原确认条件');
});

test('the 0-point-filter list can show reviewed stocks without promoting them', () => {
 const result=describeCandidate({...snapshot,research:{...snapshot.research,reviewCandidate:false}},'short');
 assert.equal(result.action,'先跳过');
 const bad=describeCandidate({...snapshot,stock:{...snapshot.stock,data:{state:'insufficient'}}},'short');
 assert.equal(bad.action,'暂停判断');
 assert.doesNotMatch(bad.wait+bad.stop,/51\.14|45\.62/);
});

test('medium and long conclusions use their own window facts, not a short price trigger', () => {
 const mid=describeCandidate({...snapshot,stage:{id:'trigger'},research:{...snapshot.research,components:[{id:'trend',value:{ma60:46.25}}]}},'medium');
 assert.equal(mid.action,'继续观察走势');assert.match(mid.stop,/46\.25 元/);assert.doesNotMatch(mid.stop,/45\.62/);
 const later=describeCandidate({...snapshot,research:{...snapshot.research,reportDate:'2026-09-30',
 components:[{id:'revenueGrowth',value:8.5},{id:'profitGrowth',value:-1.84}]}},'long');
 assert.equal(later.action,'继续跟踪财报');assert.match(later.evidence,/2026-09-30.*8\.5%.*-1\.8%/);
});

test('a passed, empty and missing cycle have distinct results', () => {
 const top={id:'short',candidateCount:1,top:{symbol:'600276.SS',name:'恒瑞医药'}};
 assert.equal(describePeriod(top,false).name,'恒瑞医药');
 assert.equal(describePeriod(top,true).name,null);
 assert.equal(describePeriod({...top,candidateCount:0},false).action,'暂无符合条件');
 assert.equal(describePeriod({...top,candidateCount:null},false).action,'暂不判断');
});
