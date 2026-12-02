import test from 'node:test';
import assert from 'node:assert/strict';
import {renderHorizonHome,renderScoreDetails} from './horizon-ui.js';
const period={state:'ok',score:80,reviewCandidate:true,components:[{id:'one',label:'合成项',points:80,max:100,value:0,formula:'合成测试公式'}],support:['支持证据'],doubt:['反面证据'],reason:'研究理由',confirmation:'等待确认',invalidation:'触发即复核',requiredBars:61,availableBars:260,windowFrom:'2026-01-01',windowThrough:'2026-11-30'};
const stock={symbol:'600036.SS',name:'合成股票',price:10,dataThrough:'2026-11-30'};
const v={state:'ready',horizon:'short',label:'短期',filters:{minimum:70,stage:'all'},indexMeta:{priceDataThrough:'2026-11-30'},coverage:{priceUsable:1,poolSize:2},overview:[{id:'short',label:'短期',window:'5—10个交易日',scored:1,total:2,candidateCount:1,top:{...stock,score:80,confirmation:'首屏确认条件',invalidation:'首屏放弃条件'}}],rows:[{stock,research:period,stage:{id:'compression',label:'整理待确认'}}],shownCount:1,totalMatches:1,hasMore:false};
test('home renders named candidate, score detail entry, reasons and research boundaries',()=>{
 const h=renderHorizonHome(v);assert.match(h,/合成股票/);assert.match(h,/data-horizon-score="600036.SS"/);assert.match(h,/等待确认/);assert.match(h,/触发即复核/);
 assert.match(h,/研究分用于安排查看顺序/);assert.match(h,/data-lead-outcome>先观察，等收盘确认/);
 assert.match(h,/data-period-result="short"><strong>合成股票/);assert.match(h,/<details id="advancedHorizon" class="horizon-filter-details">/);assert.match(h,/data-horizon-context="short"/);assert.match(h,/data-lead-archive/);assert.match(h,/data-lead-reason>[\s\S]*研究理由/);
 assert.match(h,/data-lead-confirmation>[\s\S]*等待确认/);assert.match(h,/data-lead-invalidation>[\s\S]*触发即复核/);
 assert.match(h,/role="group" aria-label="切换研究周期"/);assert.equal((h.match(/data-horizon-card="600036.SS"/g)||[]).length,1);
});
test('failed state hides old candidate names and scores instead of claiming no opportunities',()=>{
 const h=renderHorizonHome({...v,state:'unavailable'});assert.match(h,/无法完成判断/);assert.ok(!h.includes('合成股票'));assert.ok(!h.includes('horizon-card" data-horizon-card'));
 assert.match(h,/fieldset class="horizon-filters" disabled/);
});
test('data insufficiency, no candidates and filtered emptiness use separate language',()=>{
 for(const [state,text]of [['insufficient','数据不足'],['empty','暂无达到研究条件'],['filtered_empty','当前筛选没有匹配']])assert.ok(renderHorizonHome({...v,state,rows:[]}).includes(text));
});
test('score details preserve missing and zero values and escape all user/source text',()=>{
 const h=renderScoreDetails({stock:{...stock,name:'<img src=x onerror=bad()>'},research:{...period,components:[...period.components,{id:'missing',label:'缺项',points:null,max:10,value:null,formula:'未取得'}]},horizon:'long',label:'长期',indexMeta:{version:'test',generatedAt:'2026-12-01'}});
 assert.ok(!h.includes('<img'));assert.match(h,/&lt;img/);assert.match(h,/缺失，未按0处理/);assert.match(h,/>0<\/td>/);assert.match(h,/多年质量、完整TTM/);
});

test('malformed archived parts do not crash or show an unverified total',()=>{
 for(const components of [[],[null],['bad'],[{points:70,max:99}]]){
  let h;assert.doesNotThrow(()=>{h=renderScoreDetails({stock,research:{state:'ok',score:70,components}})});
  assert.match(h,/研究关注分 <b>待评<\/b>/);
 }
});
