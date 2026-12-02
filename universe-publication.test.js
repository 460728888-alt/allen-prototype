import test from 'node:test';
import assert from 'node:assert/strict';
import {validUniverseManifest,universeFreshness} from './universe-publication.js';
import {coverageStrip,structurePriceDiagram,stageDistributionBar} from './research-visuals.js';
const at='2026-12-02T08:00:00Z', date='2026-12-02';
const asset={sha256:'f'.repeat(64),bytes:45};
const m={schema:1,version:'universe-publication-1',state:'ok',dataThrough:date,generatedAt:at,marketGeneratedAt:at,scoreGeneratedAt:at,researchGeneratedAt:at,assets:{snapshot:asset,relations:asset}};
const status={state:'partial',generatedAt:at,dataThrough:date,expectedThrough:date};
const calendar={validFrom:date,validThrough:'2026-12-04',source:'测试',sessions:[date,'2026-12-03','2026-12-04']};
test('dated network can be current, distinctly historical, or unverified',()=>{
  assert.equal(universeFreshness(m,status,calendar,new Date(at)).state,'current');
  assert.equal(universeFreshness(m,status,calendar,new Date('2026-12-03T08:00:00Z')).state,'stale');
  for(const s of [null,{...status,state:'failed'},{...status,generatedAt:'2026-12-02T09:00:00Z'}])
    assert.equal(universeFreshness(m,s,calendar,new Date(at)).state,'unverified');
  assert.equal(universeFreshness({...m,state:'archived'},status,calendar,new Date(at)).state,'unverified');
  assert.equal(validUniverseManifest({...m,assets:{}}),false);
});
test('visual marks require known coverage and consistent price levels',()=>{
  assert.equal(coverageStrip({poolSize:200,usable:null}),'');
  assert.equal(coverageStrip({poolSize:1,usable:2}),'');
  assert.match(coverageStrip({poolSize:20,usable:5}),/width:25%/);
  assert.equal(structurePriceDiagram(null,10,9),'');
  assert.equal(structurePriceDiagram(10,9,10),'');
  assert.match(structurePriceDiagram(10,10,9),/成交量与后续守位/);
  assert.match(structurePriceDiagram(9,10,9),/触及失效/);
});

test('stage bars show actual sample composition only for a known non-empty set',()=>{
  assert.equal(stageDistributionBar(0,null),'');
  assert.equal(stageDistributionBar(0,0),'');
  assert.equal(stageDistributionBar(4,3),'');
  assert.match(stageDistributionBar(0,3),/width:0%/);
  assert.match(stageDistributionBar(1,4),/本阶段 1 只，共 4 条结构线索/);
  assert.match(stageDistributionBar(1,4),/width:25%/);
});
