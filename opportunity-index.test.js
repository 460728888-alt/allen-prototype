import test from 'node:test';
import assert from 'node:assert/strict';
import {selectHorizonView,buildOpportunityIndex,HORIZONS,OPPORTUNITY_VERSION} from './opportunity-index.js';
const at='2026-11-30T16:30:00+08:00';
const stock=(symbol,name)=>({symbol,name,price:10,generatedAt:at,dataThrough:'2026-11-30',data:{state:'ok',complete:true,dataThrough:'2026-11-30'}});
const a={canJudge:true,state:'partial',expectedThrough:'2026-11-30',dataThrough:'2026-11-30'};
const market={generatedAt:at,dataThrough:'2026-11-30',stocks:[stock('600002.SS','乙'),stock('600001.SS','甲')]};
const p=(score,h,eligible=true)=>({state:'ok',score,reviewCandidate:eligible,requiredBars:HORIZONS[h].bars,availableBars:260,components:[{id:'synthetic_only',label:'合成排序测试',points:score,max:100}],reason:'合成测试，非真实评分'});
function index(){
 return {schema:1,state:'partial',version:OPPORTUNITY_VERSION,scoreVersion:'horizon-research-1',kind:'unvalidated_research_score',generatedAt:at,marketGeneratedAt:at,priceDataThrough:'2026-11-30',
 probabilitiesEnabled:false,qualified:null,formalStrategyChanged:false,coverage:{poolSize:2,priceUsable:2},
 items:market.stocks.map((s,i)=>({symbol:s.symbol,stage:{id:i?'pullback':'trend',label:'合成阶段'},research:{periods:{short:p(80,'short'),medium:p(i?90:70,'medium'),long:{state:'insufficient',score:null,reviewCandidate:null,requiredBars:251,availableBars:120,reason:'缺251根历史或财报'}}}}))};
}
const view=(i=index(),options={})=>selectHorizonView(i,{market,assessment:a,now:new Date(at),...options});
test('same scores sort by code deterministically; other rows never change a stock score',()=>{
 const i=index(),v=view(i);assert.deepEqual(v.rows.map(x=>x.stock.symbol),['600001.SS','600002.SS']);
 i.items.reverse();assert.deepEqual(view(i).rows.map(x=>x.stock.symbol),v.rows.map(x=>x.stock.symbol));
 assert.equal(view(i).rows[0].research.score,80);
 assert.equal(view(i,{horizon:'medium'}).rows[0].stock.symbol,'600001.SS');
});
test('all data failures close recommendations rather than fabricate no opportunities',()=>{
 const v=view(index(),{assessment:{canJudge:false,state:'failed',title:'无法完成判断'}});
 assert.equal(v.state,'unavailable');assert.equal(v.rows.length,0);assert(v.overview.every(x=>x.candidateCount===null));assert.match(v.message,/无法完成判断/);
});
test('an older batch waits for a verified closing date without reusing last session candidates',()=>{
 const assessment={canJudge:false,state:'stale',dataThrough:'2026-11-30',expectedThrough:'2026-12-01'};
 const v=view(index(),{assessment});
 assert.equal(v.state,'unavailable');
 assert.equal(v.awaitingClose,'2026-12-01');
 assert.deepEqual(v.rows,[]);
 assert(v.overview.every(row=>row.candidateCount===null&&row.top===null));
 assert.match(v.message,/2026-11-30.*2026-12-01/);
 assert.equal(view(index(),{assessment:{...assessment,state:'failed'}}).awaitingClose,undefined);
 assert.equal(view(index(),{assessment:{...assessment,expectedThrough:'2026-02-31'}}).awaitingClose,undefined);
});
test('long missing history or financials pauses only long horizon',()=>{
 assert.equal(view(index(),{horizon:'long'}).state,'insufficient');assert.equal(view().state,'ready');
 assert.equal(view().overview.find(x=>x.id==='long').candidateCount,null);
});
test('unmatched financial batches suppress long rankings without hiding short or medium candidates',()=>{
 const i=index();
 for(const row of i.items)row.research.periods.long={...p(80,'long'),reportDate:'2026-09-30'};
 assert.equal(view(i,{horizon:'long'}).state,'ready');
 const blocked=view(i,{horizon:'long',longDataCurrent:false});
 assert.equal(blocked.state,'insufficient');
 assert.equal(blocked.rows.length,0);
 assert.match(blocked.message,/财报/);
 assert.equal(blocked.overview.find(x=>x.id==='long').candidateCount,null);
 assert.equal(view(i,{longDataCurrent:false}).state,'ready');
 assert.equal(view(i,{horizon:'medium',longDataCurrent:false}).state,'ready');
});
test('changed market snapshot, future scores and malformed fixed denominator cannot rank',()=>{
 assert.equal(view({...index(),marketGeneratedAt:'old'}).state,'unavailable');
 assert.equal(view({...index(),generatedAt:'2026-12-01T10:00:00Z'}).state,'unavailable');
 const i=index();i.items.forEach(x=>{x.research.periods.short.components[0].max=80});
 assert.equal(view(i).state,'unavailable');
});
test('high score, watchlist, stage and text filters distinguish empty selection',()=>{
 assert.equal(view(index(),{minimum:90}).state,'filtered_empty');
 const w=view(index(),{watchOnly:true,watchlist:['600002.SS']});assert.equal(w.rows.length,1);assert.equal(w.rows[0].stock.symbol,'600002.SS');
 assert.equal(view(index(),{query:'不存在'}).state,'filtered_empty');
 assert.equal(view(index(),{stage:'pullback'}).rows[0].stock.symbol,'600001.SS');
});
test('unlimited scores may expose observations but cannot call them research candidates',()=>{
 const i=index();i.items.forEach(x=>x.research.periods.short=p(60,'short',false));
 assert.equal(view(i).state,'empty');const v=view(i,{minimum:0});assert.equal(v.rows.length,2);
 assert(v.rows.every(x=>x.research.reviewCandidate===false));assert.equal(v.overview[0].candidateCount,0);
});
test('failed build exposes null opportunity counts and does not change originals',()=>{
 const m=structuredClone(market),before=JSON.stringify(m);
 const result=buildOpportunityIndex({market:m,status:{state:'failed',coverage:{}},calendar:null,details:{},researchBundles:{},asOf:at});
 assert.equal(result.state,'unavailable');assert.equal(result.coverage.periods.short.candidates,null);
 assert.equal(JSON.stringify(m),before);
});

test('long financial expiry closes ranking across deadline even when prices stay current for weekend',()=>{
 const i=index(),m=structuredClone(market),price='2026-10-30',stamp='2026-10-30T16:30:00+08:00';
 m.generatedAt=stamp;m.dataThrough=price;for(const s of m.stocks){s.generatedAt=stamp;s.dataThrough=price;s.data.dataThrough=price}
 i.generatedAt=stamp;i.marketGeneratedAt=stamp;i.priceDataThrough=price;
 for(const x of i.items)x.research.periods.long={...p(80,'long'),reportDate:'2026-06-30'};
 const assessment={...a,expectedThrough:price,dataThrough:price};
 assert.equal(selectHorizonView(i,{market:m,assessment,now:new Date(stamp),horizon:'long'}).state,'ready');
 assert.equal(selectHorizonView(i,{market:m,assessment,now:new Date('2026-11-01T04:00:00Z'),horizon:'long'}).state,'insufficient');
 assert.equal(selectHorizonView(i,{market:m,assessment,now:new Date('2026-11-01T04:00:00Z'),horizon:'short'}).state,'ready');
});

test('overview presents the selected stock evidence, confirmation and invalidation from its own period',()=>{
 const i=index();for(const x of i.items)Object.assign(x.research.periods.short,{support:['当期可核对证据'],confirmation:'本周期确认条件',invalidation:'本周期放弃条件'});
 const v=view(i),tile=v.overview.find(x=>x.id==='short');assert.equal(tile.reason,'当期可核对证据');assert.equal(tile.top.confirmation,'本周期确认条件');assert.equal(tile.top.invalidation,'本周期放弃条件');assert.equal(tile.top.symbol,v.rows[0].stock.symbol);
});

test('verified news changes the priority beyond the current page and preserves the scored order',()=>{
 const i=index(),before=JSON.stringify(i);
 const v=view(i,{limit:1,pauseForNews:symbol=>symbol==='600001.SS'});
 assert.deepEqual(v.rows.map(row=>row.stock.symbol),['600001.SS']);
 assert.equal(v.rows[0].research.score,80);
 assert.equal(v.overview[0].top.symbol,'600001.SS');
 assert.equal(v.overview[0].priorityTop.symbol,'600002.SS');
 assert.equal(v.overview[0].candidateCount,2);
 assert.equal(v.lead.stock.symbol,'600002.SS');
 assert.equal(JSON.stringify(i),before);
});

test('all paused candidates remain visible and private filters never pull in a replacement from outside',()=>{
 const all=view(index(),{pauseForNews:()=>true});
 assert.equal(all.state,'ready');
 assert.equal(all.lead,null);
 assert.equal(all.overview[0].priorityTop,null);
 assert.equal(all.totalMatches,2);
 const filtered=view(index(),{watchOnly:true,watchlist:['600001.SS'],pauseForNews:symbol=>symbol==='600001.SS'});
 assert.equal(filtered.lead,null);
 assert.deepEqual(filtered.rows.map(row=>row.stock.symbol),['600001.SS']);
});
