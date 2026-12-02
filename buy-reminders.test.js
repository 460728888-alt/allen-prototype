import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceBuyReminders, buyReminderView, validBuyReminderLedger} from './buy-reminders.js';
import {analyzeVolumeStructure} from './lib/volume-structure.js';
import {buildOpportunityIndex} from './opportunity-index.js';
import {assessData} from './personal-domain.js';

// Synthetic OHLCV; all price levels, stage flags and research scores below use production calculations.
const sessions = [];
for (let time = Date.UTC(2026, 6, 6); sessions.length < 72; time += 86400000) {
  const d = new Date(time);
  if (![0,6].includes(d.getUTCDay())) sessions.push(d.toISOString().slice(0,10));
}
const symbol = '600001.SS', trigger = 60;
const calendar = {source:'test calendar',validFrom:sessions[0],validThrough:sessions.at(-1),sessions};
function context(offset = 0, change = {}) {
  const dates = sessions.slice(change.sessionShift ?? 0);
  const end = trigger + offset, date = dates[end], generatedAt = date + 'T07:15:00.000Z';
  const now = new Date(date + 'T07:20:00.000Z');
  const history = dates.slice(0, end + 1).map((date, i) => {
    const price = i <= 40 ? 9 + i * .075 : i <= 55 ? 11.1 : i < 60 ? 11.2 : 12.2 + (i - 60) * .03;
    const c = i === end && change.close != null ? change.close : price;
    return {date, complete:true, open:c, high:c + .04, low:c - .04, close:c,
      volume:i === trigger ? 135 : i > 55 && i < trigger ? 50 : 100};
  });
  const structure = analyzeVolumeStructure(history), data = {state:'ok', complete:true, dataThrough:date,
    historyStart:sessions[0], priceBasis:'judgment_day_raw', corporateActions:[]};
  const stock = {symbol, name:'测试股票', price:history.at(-1).close, generatedAt, dataThrough:date, data,
    levels:structure.levels, structure, miniHistory:history.slice(-20)};
  const market = {dataThrough:date, generatedAt, stocks:[stock]}, details = {[symbol]:{...stock, history}};
  const status = {state:'ok',dataThrough:date,generatedAt,coverage:{usable:1}};
  const assessment = assessData(status, market, calendar, now);
  const index = buildOpportunityIndex({market,status,calendar,details,asOf:now.toISOString()});
  const news = {state:'ready',observedAt:now.toISOString(),coveredMarkets:['sse','szse'],events:[],issuerChecks:{[symbol]:now.toISOString()}};
  return {market, assessment, calendar, index, details, news, now};
}

function throughDay(offset) {
  let ledger;
  for (let d=0; d<=offset; d++) {
    const batch = context(d);
    if (d) batch.index.items[0].research.periods.short.reviewCandidate = false;
    ledger = advanceBuyReminders(ledger, batch);
  }
  return ledger;
}

test('raw price/volume and a vetted short setup start one record, with no confirmation on the trigger close', () => {
  const batch = context(), stock = batch.market.stocks[0];
  assert.equal(stock.structure.stage, '向上突破待确认');
  assert.equal(batch.index.items[0].research.periods.short.reviewCandidate, true);
  const ledger = advanceBuyReminders(null, batch), record = ledger.records[0];
  assert.equal(record.triggerVolume / record.priorAverageVolume, 1.5);
  assert.equal(record.heldDays, 0);
  assert.equal(record.confirmationDate, null);
  assert.equal(validBuyReminderLedger(ledger), true);
  assert.deepEqual(advanceBuyReminders(ledger,batch), ledger);
  assert.equal(buyReminderView(ledger,batch).tracking.length, 1);
  batch.index.items[0].research.periods.short.reviewCandidate = false;
  assert.equal(advanceBuyReminders(null,batch).records.length, 0);
});

test('rounding to 1.50, missing volume and an unconfirmed structure cannot start a reminder', () => {
  const batch = context(), history = batch.details[symbol].history;
  history.at(-1).volume = 134.99;
  assert.equal(advanceBuyReminders(null, batch).records.length, 0);
  history.at(-1).volume = null;
  assert.throws(() => advanceBuyReminders(null, batch), /原始量价/);
  batch.market.stocks[0].structure.stage = '横盘蓄势';
  assert.equal(advanceBuyReminders(null,batch).records.length, 0);
});

test('frozen original after three consecutive published holds survives rank changes and refreshes; a later cutoff archives it', () => {
  const triggerLedger = throughDay(0), afterTwo = throughDay(2), batch = context(3);
  assert.equal(buyReminderView(afterTwo,context(2)).ready.length, 0);
  assert.equal(afterTwo.records[0].heldDays, 2);
  const ledger = advanceBuyReminders(afterTwo,batch), record = ledger.records[0], first = triggerLedger.records[0];
  for (const k of ['id','triggerDate','breakout','invalidation','triggerClose','firstSeenAt','marketGeneratedAt']) assert.equal(record[k],first[k]);
  assert.equal(record.confirmationDate,sessions[63]);
  assert.deepEqual(record.checks.map(c=>c.date),sessions.slice(61,64));
  assert.equal(validBuyReminderLedger(ledger), true);
  assert.deepEqual(advanceBuyReminders(ledger,batch),ledger);
  const seen = buyReminderView(ledger,{...batch,acknowledged:{[record.id]:true}});
  assert.equal(seen.ready.length, 1);
  assert.equal(seen.ready[0].read, true);
  assert.equal(buyReminderView(ledger,batch).ready[0].read,false);
  const next = advanceBuyReminders(ledger,context(4));
  assert.equal(buyReminderView(next,context(4)).history[0].id,first.id);
  assert.equal(buyReminderView(next,context(4)).ready.length,0);
});

test('an omitted daily publication does not backfill a reminder even when later candles look perfect', () => {
  const partial = advanceBuyReminders(throughDay(0),context(2));
  assert.equal(partial.records[0].heldDays,0);
  assert.equal(partial.records[0].pendingDate,sessions[61]);
  const late = advanceBuyReminders(partial,context(3));
  assert.equal(buyReminderView(late,context(3)).paused.length,1);
  assert.equal(buyReminderView(late,context(3)).ready.length,0);
  assert.equal(advanceBuyReminders(late,context(4)).records[0].state,'expired');
});

test('a later correction, corporate action, missing candle, invalidation and a failed hold have distinct outcomes', () => {
  const before = throughDay(0), orig = before.records[0];
  for (const [price,reason] of [[orig.invalidation,'失效价'],[orig.breakout - .01,'守位中断']]) {
    const batch = context(1,{close:price}), failed = advanceBuyReminders(before,batch);
    assert.equal(failed.records[0].state,'ended');
    assert.match(failed.records[0].endReason,new RegExp(reason));
    assert.deepEqual(before,throughDay(0));
  }
  const action = context(1);
  action.market.stocks[0].data.corporateActions.push({date:sessions[61],type:'dividends'});
  assert.equal(advanceBuyReminders(before,action).records[0].pendingDate,sessions[61]);
  const revised = context(1);
  revised.market.stocks[0].miniHistory.at(-2).close += .02;
  assert.match(advanceBuyReminders(before,revised).records[0].endReason,/修订/);
  const missing = context(1);
  missing.market.stocks[0].miniHistory.at(-1).missingSession = true;
  assert.equal(advanceBuyReminders(before,missing).records[0].pendingDate,sessions[61]);
});

test('stale or absent batch, market quarantine, stale issuer coverage and substantive news suppress ready', () => {
  const ledger = throughDay(3);
  const batch = context(3);
  const blocked = [
    {...batch,assessment:{...batch.assessment,canJudge:false}}, {...batch,index:{...batch.index,marketGeneratedAt:'old'}},
    {...batch,news:null}, {...batch,news:{...batch.news,state:'stale'}}, {...batch,news:{...batch.news,issuerChecks:{}}},
    {...batch,news:{...batch.news,events:[{symbol,kind:'review',title:'关于临时停牌的公告'}]}}
  ];
  for (const item of blocked) {
    const view = buyReminderView(ledger,item);
    assert.equal(view.ready.length,0);
    assert.equal(view.paused.length,1);
  }
  batch.market.stocks[0].priceAudit = {state:'mismatch'};
  assert.equal(buyReminderView(ledger,batch).ready.length,0);
  assert.equal(buyReminderView(null,context(3)).status,'unavailable');
  assert.equal(buyReminderView({version:1,records:[]},context(3)).status,'waiting');
});

test('same-day correction stops original, malformed ledgers fail closed and neither mutates original evidence', () => {
  const original = throughDay(0), batch = context();
  batch.market.stocks[0].levels = {...batch.market.stocks[0].levels,breakout:11.5};
  const revised = advanceBuyReminders(original,batch);
  assert.equal(revised.records.length,1);
  assert.match(revised.records[0].endReason,/修订/);
  assert.equal(original.records[0].state,'tracking');
  const corrupt = {version:1,records:[{...original.records[0],state:'confirmed'}]};
  assert.equal(validBuyReminderLedger(corrupt),false);
  assert.throws(()=>advanceBuyReminders(corrupt,batch),/无法核验/);
  assert.equal(buyReminderView(corrupt,batch).ready.length,0);
});

test('a later setup in the same security has a new id and preserves both the finished record and its original acknowledgment', () => {
  const prior = throughDay(4), original = structuredClone(prior.records[0]);
  const second = context(0,{sessionShift:5}), next = advanceBuyReminders(prior,second);
  assert.equal(next.records.length,2);
  assert.deepEqual(next.records[0],original);
  assert.equal(next.records[1].symbol,original.symbol);
  assert.notEqual(next.records[1].id,original.id);
  const view = buyReminderView(next,{...second,acknowledged:{[original.id]:true}});
  assert.equal(view.tracking[0].read,false);
  assert.equal(view.history[0].read,true);
});

test('a stale calendar, future timestamp and globally failed input cannot create a record', () => {
  const batch = context();
  const preClose = new Date(batch.market.dataThrough + 'T07:04:59.000Z');
  for (const blocked of [{...batch,now:preClose}, {...batch,assessment:{canJudge:false}},
    {...batch,calendar:{...calendar,validThrough:sessions[59]}}]) {
    assert.equal(advanceBuyReminders(null,blocked).records.length,0);
    assert.equal(buyReminderView({version:1,records:[]},blocked).status,'unavailable');
  }
});
