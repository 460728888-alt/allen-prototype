import test from 'node:test';
import assert from 'node:assert/strict';
import {renderForwardScoreStudy} from './forward-study-ui.js';

test('forward review separates an empty registry from a failed read',()=>{
 assert.match(renderForwardScoreStudy(null),/本次未取得前瞻记录/);
 assert.match(renderForwardScoreStudy({schema:1,protocol:'forward-score-1',batches:[],outcomes:[]}),/等下一次有效的收盘数据/);
});

test('missing outcomes and unmatched controls never become zero returns',()=>{
 const ledger={schema:1,protocol:'forward-score-1',batches:[{date:'2026-12-01',periods:[
  {horizon:'short',selected:[{symbol:'600036.SS'}],controls:[{symbol:'600519.SS'}]}]}],outcomes:[
  {date:'2026-12-01',horizon:'short',symbol:'600036.SS',state:'scored',netReturn:.01},
  {date:'2026-12-01',horizon:'short',symbol:'600519.SS',state:'unverified_limits',netReturn:null}
 ]};
 assert.match(renderForwardScoreStudy(ledger),/到期无法核验 1/);
 assert.doesNotMatch(renderForwardScoreStudy(ledger),/候选平均/);
 ledger.outcomes[1]={...ledger.outcomes[1],state:'scored',netReturn:-.01};
 assert.match(renderForwardScoreStudy(ledger),/候选平均 1.00%，同日对照 -1.00%/);
});
