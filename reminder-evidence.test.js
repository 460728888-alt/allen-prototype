import test from 'node:test';
import assert from 'node:assert/strict';
import {renderReminderEvidence} from './reminder-evidence.js';
import {BUY_REMINDER_FEED_VERSION,currentBuyConfirmations} from './buy-reminder-feed.js';
import {HORIZONS,OPPORTUNITY_VERSION} from './opportunity-index.js';

const sessions=['2026-11-25','2026-11-26','2026-11-27','2026-11-30','2026-12-01','2026-12-02'];
const day=sessions.at(-1), stamp=date=>date+'T07:20:00.000Z';
const generatedAt=stamp(day), now=new Date('2026-12-02T07:21:00Z');

function record(symbol,start,holds=[],state='tracking',endReason=null) {
  const triggerDate=sessions[start], checks=holds.map(i=>({date:sessions[i],close:12,marketGeneratedAt:stamp(sessions[i])}));
  const confirmationDate=checks.length===3?checks.at(-1).date:null;
  return {id:symbol+'@'+triggerDate,symbol,name:'合成样本',triggerDate,breakout:11,invalidation:10,triggerClose:12,
    triggerVolume:200,priorAverageVolume:100,firstSeenAt:stamp(triggerDate),marketGeneratedAt:stamp(triggerDate),
    scoreVersion:'horizon-research-1',state,lastCheckedDate:day,heldDays:checks.length,checks,pendingDate:null,
    confirmationDate,confirmedAt:confirmationDate?stamp(confirmationDate):null,endReason};
}

function input() {
  const first='600001.SS',second='600002.SS';
  const records=[record(first,0,[1,2,3],'expired','原确认已归档'),
    record(second,1,[],'ended','完整收盘触及原失效价，停止跟踪。'),
    record(first,2,[3,4,5],'confirmed'),record(second,5)];
  const ledger={version:1,records};
  const feed={schema:1,version:BUY_REMINDER_FEED_VERSION,state:'partial',dataThrough:day,
    marketGeneratedAt:generatedAt,scoreGeneratedAt:generatedAt,generatedAt,ledger,current:currentBuyConfirmations(ledger,day)};
  const stocks=[first,second].map(symbol=>({symbol,name:'合成样本',generatedAt,dataThrough:day,price:12,
    data:{state:'ok',complete:true,priceBasis:'judgment_day_raw',historyStart:sessions[0],corporateActions:[]},
    miniHistory:sessions.map(date=>({date,close:12,complete:true,volume:100}))}));
  const periods=Object.fromEntries(Object.entries(HORIZONS).map(([id,h])=>[id,{state:'ok',score:60,reviewCandidate:false,
    reportDate:'2026-09-30',requiredBars:h.bars,availableBars:260,components:[{id:'test',max:100,points:60}]}]));
  return {now,feed,calendar:{source:'合成测试日历',validFrom:sessions[0],validThrough:day,sessions},
    assessment:{canJudge:true,state:'partial',dataThrough:day,expectedThrough:day},
    market:{schema:1,dataThrough:day,generatedAt,stocks},
    status:{schema:1,state:'partial',dataThrough:day,expectedThrough:day,generatedAt},
    index:{schema:1,version:OPPORTUNITY_VERSION,state:'partial',kind:'unvalidated_research_score',scoreVersion:'horizon-research-1',
      priceDataThrough:day,marketGeneratedAt:generatedAt,generatedAt,qualified:null,probabilitiesEnabled:false,formalStrategyChanged:false,
      items:stocks.map(s=>({symbol:s.symbol,research:{periods}}))},
    news:{state:'ready',coveredMarkets:['sse','szse'],events:[],observedAt:now.toISOString(),issuerChecks:{[first]:now.toISOString()}}};
}

function counts(html) {
  return Object.fromEntries([...html.matchAll(/data-reminder-stat="([\w-]+)">(\d+)</g)].map(([,k,n])=>[k,Number(n)]));
}

test('reminder evidence counts immutable opportunity IDs, archived confirmations and active review separately',()=>{
  const data=input(),html=renderReminderEvidence(data);
  assert.match(html,/data-reminder-evidence-state="current"/);
  assert.deepEqual(counts(html),{'registered':4,'ever-confirmed':2,ended:1,expired:1,tracking:1,paused:0,'price-confirmed':1,ready:1});
  assert.match(html,/完整收盘触及原失效价/);
  assert.match(html,/部分行情/);
  assert.doesNotMatch(html,/%/);
  assert.match(html,/data-reminder-home/);
  const paused=counts(renderReminderEvidence({...data,news:null}));
  assert.equal(paused['price-confirmed'],1);
  assert.equal(paused.ready,0);
  assert.equal(paused.paused,1);
});

test('out-of-batch and failed probes retain only dated archive counts',()=>{
  const data=input();
  for(const patch of [{probeError:'network'}, {index:{...data.index,marketGeneratedAt:'2026-12-01T07:20:00Z'}}, {calendar:null}]) {
    const html=renderReminderEvidence({...data,...patch});
    assert.match(html,/data-reminder-evidence-state="archive"/);
    assert.ok(html.includes(day));
    assert.deepEqual(counts(html),{'registered':4,'ever-confirmed':2,ended:1,expired:1});
  }
});

test('missing, future and inconsistent records never turn into zero confirmed results',()=>{
  const data=input();
  for(const feed of [null,{...data.feed,generatedAt:'2026-12-03T07:20:00Z'},
    {...data.feed,current:[]},{...data.feed,dataThrough:'<img onerror=alert(1)>'}]) {
    const html=renderReminderEvidence({...data,feed});
    assert.match(html,/data-reminder-evidence-state="unavailable"/);
    assert.deepEqual(counts(html),{});
    assert.doesNotMatch(html,/<img|NaN/);
  }
  const empty={...data.feed,current:[],ledger:{version:1,records:[]}};
  const html=renderReminderEvidence({...data,feed:empty});
  assert.match(html,/data-reminder-evidence-state="current"/);
  assert.equal(counts(html).registered,0);
  assert.equal(counts(html).ready,0);
});
