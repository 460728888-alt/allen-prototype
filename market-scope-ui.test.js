import test from 'node:test';
import assert from 'node:assert/strict';
import {renderMarketScope} from './market-scope-ui.js';

const day='2026-03-16';
const coverage={targetRequested:100,poolSize:80,requested:75,returned:70,usable:50,failed:5,
  insufficient:17,stale:3,notRequested:5};
const status={state:'partial',dataThrough:day,coverage};
const assessment={canJudge:true,state:'partial',dataThrough:day,coverage};
const value=(html,key)=>html.match(new RegExp('data-scope-count="'+key+'">([^<]+)<'))?.[1];

test('market scope separates the stock pool, requested stocks, responses and usable daily histories',()=>{
  const {summary,details}=renderMarketScope(assessment,status);
  assert.match(summary,/data-mode="current"/);
  assert.match(summary,/width:62.5%/);
  assert.equal(value(summary,'usable'),'50');
  assert.equal(value(summary,'poolSize'),'80');
  for(const key of ['targetRequested','requested','returned','failed','insufficient','stale','notRequested'])
    assert.equal(value(details,key),String(coverage[key]));
  assert.match(summary,/data-scope-issue="failed">请求失败 5 只/);
  assert.match(details,/星图另列其入图样本数/);
});

test('missing counters stay unknown, real zero stays zero, disconnected status never reports defaults',()=>{
  const sparse={poolSize:20,usable:10,failed:0};
  const {summary,details}=renderMarketScope({...assessment,coverage:sparse},{...status,coverage:sparse});
  assert.equal(value(details,'failed'),'0');
  assert.equal(value(details,'notRequested'),'未核验');
  assert.equal(value(details,'returned'),'未核验');
  assert.match(summary,/width:50%/);
  const unknown=renderMarketScope({...assessment,coverage:{usable:0,poolSize:0}}, {state:'unavailable'});
  assert.equal(value(unknown.summary,'poolSize'),'未核验');
  assert.equal(value(unknown.summary,'usable'),'未核验');
  assert.doesNotMatch(unknown.summary,/width:/);
});

test('failed attempts and stale snapshots are clearly labeled, with no current coverage rail',()=>{
  const fail=renderMarketScope({state:'failed',canJudge:false},{state:'failed',coverage:{poolSize:5,requested:5,usable:0,returned:0,failed:5}});
  assert.match(fail.summary,/data-mode="attempt"/);
  assert.equal(value(fail.summary,'usable'),'0');
  assert.match(fail.details,/无法完成当前研究判断/);
  const old=renderMarketScope({...assessment,canJudge:false,state:'stale'},status);
  assert.match(old.summary,/上次快照可判断/);
  assert.doesNotMatch(old.summary,/width:/);
});

test('conflicting counts and mismatched releases hide the headline rate',()=>{
  for(const patch of [{usable:71},{returned:90},{notRequested:8},{failed:-1},{usable:'50'}]){
    const broken={...coverage,...patch};
    const v=renderMarketScope({...assessment,coverage:broken},{...status,coverage:broken});
    assert.match(v.summary,/data-mode="inconsistent"/);
    assert.doesNotMatch(v.summary,/width:/);
    assert.equal(value(v.summary,'usable'),'未核验');
    assert.match(v.details,/计数不一致/);
  }
  for(const a of [{...assessment,batchMismatch:true},{...assessment,dataThrough:'2026-03-13'}]){
    const v=renderMarketScope(a,status);
    assert.equal(value(v.summary,'usable'),'未核验');
    assert.equal(value(v.details,'requested'),'未核验');
    assert.equal(v.batchAlert,null);
  }
});

test('source checks and overlapping reported reasons do not change coverage denominators',()=>{
  const warning={code:'repeated_open_batch',exchange:'SZ',date:day,oldDate:'2026-03-12',sampleCount:40,matchCount:35,paused:2};
  const issues=[{symbol:'000001.SZ',message:'成交缺失；同源开盘重复'},{symbol:'000001.SZ',message:'另一核验'}];
  const check=patch=>renderMarketScope(assessment,{...status,failures:issues,sourceFailures:[{...warning,...patch}]});
  const v=check({});
  assert.match(v.batchAlert,/40 只对照样本中有 35 只/);
  assert.match(v.batchAlert,/新增暂停判断 2 只/);
  assert.equal(value(v.details,'failed'),'5');
  for(const patch of [{sampleCount:null},{matchCount:41},{oldDate:day},{date:'2026-03-17'}])
    assert.equal(check(patch).batchAlert,null);
  assert.doesNotMatch(check({paused:null}).batchAlert,/新增暂停判断 0/);
});
