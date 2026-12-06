import test from 'node:test';
import assert from 'node:assert/strict';
import {renderLocalConnection,renderLocalWorkstation} from './local-workstation-ui.js';

const personal={watchlist:[],research:[],portfolio:[]};
function input(){return {personal,marketGeneratedAt:'2026-12-03T08:00:00Z',assessment:{canJudge:true,expectedThrough:'2026-12-03',dataThrough:'2026-12-03'},connection:{mode:'local',connected:true,lastSyncedAt:'2026-12-03T08:01:00Z',status:{backups:{count:1,latestAt:'2026-12-03T08:00:00Z'},refresh:{state:'ok',lastSuccessAt:'2026-12-03T08:00:00Z'}},followup:{summary:{generatedAt:'2026-12-03T08:00:00Z',marketGeneratedAt:'2026-12-03T08:00:00Z',assessment:{expectedThrough:'2026-12-03'},counts:{tracked:1,paused:0,waiting:1,observed:0,transitionsAdded:0},rows:[{symbol:'600036.SS',name:'合成股票',state:'ok',stage:{label:'整理观察'},steps:[{number:1,label:'上涨趋势',state:'met',formula:'合成公式',windowFrom:'2026-10-01',windowThrough:'2026-12-03'}],latestRecord:{recordedAt:'2026-12-03T08:00:00Z',dataThrough:'2026-12-03'},observation:{state:'waiting',entryDate:'2026-12-04',exitDate:'2026-12-10',priceChange:null}}]}}}}}

test('static pages get no local connection controls',()=>{assert.equal(renderLocalConnection({mode:'browser'}),'')});
test('offline storage status clearly blocks saving without claiming a browser fallback',()=>{
 const html=renderLocalConnection({mode:'local',connected:false});assert.match(html,/连接中断/);assert.match(html,/保存暂时停用/);
});
test('workstation shows evidence and scheduled review without invented performance',()=>{
 const html=renderLocalWorkstation(input());assert.match(html,/六步持续跟踪/);assert.match(html,/2026-12-10/);assert.match(html,/不代表预计上涨日期/);
 assert.match(html,/data-step-state="met"/);assert.doesNotMatch(html,/原始价格变化 [0-9]/);assert.match(html,/合并本浏览器已有记录到电脑/);
});
test('outdated or mismatched batches label saved conditions as historical and pause judgement',()=>{
 for(const modify of [value=>{value.assessment.canJudge=false},value=>{value.assessment.expectedThrough='2026-12-04'},value=>{value.marketGeneratedAt='2026-12-03T08:05:00Z'}]){
  const value=input();modify(value);const html=renderLocalWorkstation(value);
  assert.match(html,/暂停当前判断/);assert.match(html,/留档：已满足/);assert.doesNotMatch(html,/data-step-state="met"/);
 }
});
test('observed returns are labelled as raw price changes, with earlier completed studies available',()=>{
 const value=input(),row=value.connection.followup.summary.rows[0];row.lastCompletedObservation={state:'observed',entryDate:'2026-11-25',exitDate:'2026-12-01',priceChange:.034};
 const html=renderLocalWorkstation(value);assert.match(html,/最近一条已完成/);assert.match(html,/原始价格变化 3.40%/);assert.match(html,/未扣费，非真实交易收益/);
});
test('a follow-up based on an older personal revision is marked as a saved scan',()=>{
 const value=input();value.connection.revision=3;value.connection.followup.personalRevision=2;
 const html=renderLocalWorkstation(value);assert.match(html,/个人记录已更新/);assert.match(html,/留档：已满足/);
 assert.doesNotMatch(html,/data-step-state="met"/);
});
test('personal names, errors and evidence strings are escaped',()=>{
 const value=input();value.connection.status.refresh.error='<img src=x onerror=alert(1)>';value.connection.followup.summary.rows[0].name='<script>bad()</script>';
 const html=renderLocalWorkstation(value);assert.doesNotMatch(html,/<script>|<img/);assert.match(html,/&lt;script&gt;/);
});
test('missing metadata is unknown rather than a fabricated successful update',()=>{
 const html=renderLocalWorkstation({personal,connection:{mode:'local',connected:true}});assert.match(html,/尚未运行/);assert.match(html,/尚未产生本地跟踪结果/);assert.doesNotMatch(html,/更新已完成/);
});
