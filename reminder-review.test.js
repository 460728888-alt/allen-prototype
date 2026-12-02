import assert from 'node:assert/strict';
import test from 'node:test';
import {createBuyReminderPanel,resolveReminderEvidence} from './buy-reminder-ui.js';

function savedFeed(checks=[],state='tracking'){
 const symbol='600001.SS',triggerDate='2026-11-24',checkedAt=day=>day+'T07:25:00Z';
 const latest=checks.at(-1)?.date||triggerDate;
 const record={
  id:symbol+'@'+triggerDate,symbol,name:'合成记录',triggerDate,breakout:10,invalidation:8,
  triggerClose:11,triggerVolume:1700,priorAverageVolume:1000,marketGeneratedAt:checkedAt(triggerDate),
  firstSeenAt:triggerDate+'T07:35:00Z',scoreVersion:'horizon-research-1',
  state,heldDays:checks.length,checks:checks.map(({date,close})=>({date,close,marketGeneratedAt:checkedAt(date)})),
  lastCheckedDate:latest,pendingDate:null,confirmationDate:checks.length===3?latest:null,
  confirmedAt:checks.length===3?latest+'T07:35:00Z':null,endReason:state==='expired'?'归档':null
 };
 return {schema:1,version:'daily-buy-reminders-1',state:'partial',dataThrough:'2026-12-02',
  marketGeneratedAt:checkedAt('2026-12-02'),scoreGeneratedAt:'2026-12-02T07:32:00Z',generatedAt:'2026-12-02T07:35:00Z',
  ledger:{version:1,records:[record]},current:[]};
}

test('the original dossier renders only dates and closes actually recorded by that reminder',()=>{
 const checks=[{date:'2026-11-25',close:11.05},{date:'2026-11-26',close:10.15},{date:'2026-11-27',close:10.9}];
 const input={feed:savedFeed(checks,'expired'),assessment:{canJudge:false},now:new Date('2026-12-02T08:30:00Z')};
 const panel=createBuyReminderPanel(),row=input.feed.ledger.records[0];
 const html=panel.dossier(input,row.id,row.symbol);
 assert.equal((html.match(/data-review-check="/g)||[]).length,3);
 for(const check of checks){
  const line=html.split('data-review-check="'+check.date+'"')[1]?.split('</li>')[0];
  assert.ok(line?.includes(check.close.toFixed(2)+' 元'));
 }
 assert.match(html,/此前 20 日均量的 1\.70 倍/);
 assert.match(html,/data-reminder-evidence/);
 assert.equal(resolveReminderEvidence(input).view.history[0].id,row.id);
 assert.doesNotMatch(panel.markup(input),/data-review-lead/);
});

test('zero receipts or a mismatched dossier id cannot invent a follow-up close',()=>{
 const input={feed:savedFeed(),assessment:{canJudge:false},now:new Date('2026-12-02T08:30:00Z')};
 const panel=createBuyReminderPanel(),row=input.feed.ledger.records[0];
 assert.match(panel.dossier(input,row.id,row.symbol),/暂无已留档的守位收盘/);
 assert.doesNotMatch(panel.dossier(input,row.id,row.symbol),/data-review-check=/);
 const missing=panel.dossier(input,row.id,'600002.SS');
 assert.match(missing,/暂时无法核对/);
 assert.match(missing,/data-reminder-evidence/);
 assert.doesNotMatch(missing,/data-review-check=/);
});
