import assert from 'node:assert/strict';
import {test} from 'node:test';
import {currentBuyConfirmations} from './allen-prototype/allen-prototype-main/buy-reminder-feed.js';
import {tradePlan} from './allen-prototype/allen-prototype-main/trade-plan.js';
import {chromium} from './allen-prototype/allen-prototype-main/node_modules/playwright-core/index.mjs';

// These dates, prices and rows are confined to process memory and browser request interception.
const dates = ['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-07','2026-12-08'];
const now = Date.parse('2026-12-07T10:15:10+08:00');
const iso = n => new Date(n).toISOString();
function fixture() {
  const close = date => date+'T08:00:00.000Z';
  const [first,,,last] = dates;
  const symbol = '600000.SS', id = symbol+'@'+first;
  const record = {id,symbol,name:'测试甲',scoreVersion:'horizon-research-1',triggerDate:first,
    firstSeenAt:close(first),marketGeneratedAt:close(first),breakout:10,invalidation:9,triggerClose:11,
    triggerVolume:2000,priorAverageVolume:1000,state:'confirmed',lastCheckedDate:last,heldDays:3,
    checks:dates.slice(1,4).map(date => ({date,close:11,marketGeneratedAt:close(date)})),
    confirmationDate:last,confirmedAt:close(last),pendingDate:null,endReason:null};
  const ledger = {version:1,records:[record]}, current = currentBuyConfirmations(ledger,last);
  const daily = {schema:1,version:'daily-buy-reminders-1',state:'partial',ledger,current,dataThrough:last,
    generatedAt:close(last),scoreGeneratedAt:close(last),marketGeneratedAt:close(last)};
  const row = {...current[0],triggerDate:first};
  return {
    calendar:{source:'fixture',validFrom:first,validThrough:dates.at(-1),sessions:dates},
    status:{state:'partial',generatedAt:close(last),dataThrough:last,closingCheck:{date:last,counts:{match:1}}},
    daily,notice:{...daily,version:'buy-review-notices-1',state:'checked',asOf:iso(now-2000),
      newsCheckedAt:iso(now-5000),validUntil:iso(now+600000),ready:[row]},
    monitor:{phase:'intraday',events:[{...row,key:'intraday:'+id,price:10.2,minuteClose:10.1,
      marketGeneratedAt:close(last),scoreGeneratedAt:close(last),quoteAt:iso(now-1000),expires:now+60000}]}};
}

test('a minute quote needs a checked notice, the same daily record, a live session and a current price',() => {
  const data = fixture();
  assert.equal(tradePlan(data,now).state,'live');
  assert.equal(tradePlan(data,now+60000).state,'watch');
  for (const change of [
    d => {d.monitor = null;}, d => {d.monitor.phase = 'closed';}, d => {d.monitor.events[0].price = 9.99;},
    d => {d.monitor.events[0].marketGeneratedAt = iso(now);},
    d => {d.monitor.events[0].breakout = 9.98;}, d => {d.monitor.events[0].quoteAt = iso(now+1);}
  ]) {
    const d = fixture(); change(d); assert.equal(tradePlan(d,now).state,'watch');
  }
  for (const change of [
    d => {d.notice.validUntil = iso(now);}, d => {d.notice.ready[0].invalidation = 8;},
    d => {d.notice.ready.push(d.notice.ready[0]);}, d => {d.status.generatedAt = iso(now);},
    d => {d.calendar.validThrough = dates[3];}, d => {d.notice = null;}
  ]) {
    const d = fixture(); change(d); assert.equal(tradePlan(d,now).state,'unavailable');
  }
  data.notice.ready = [];
  assert.deepEqual(tradePlan(data,now).rows,[]);
  assert.equal(tradePlan(data,now).state,'empty');
  assert.equal(tradePlan(data,now).waitingChecks,true);
});

test('the following session is resolved across the weekend and is never treated as live while closed',() => {
  const d = fixture(), sunday = Date.parse('2026-12-06T16:01:00+08:00');
  Object.assign(d.notice,{asOf:iso(sunday),newsCheckedAt:iso(sunday),validUntil:iso(sunday+600000)});
  const plan = tradePlan(d,sunday);
  assert.equal(plan.state,'watch'); assert.equal(plan.session.next,dates[4]); assert.equal(plan.session.phase,'holiday');
  const cutoff = Date.parse('2026-12-07T14:57:00+08:00');
  Object.assign(d.notice,{asOf:iso(cutoff),newsCheckedAt:iso(cutoff),validUntil:iso(cutoff+300000)});
  assert.equal(tradePlan(d,cutoff).state,'finished');
  assert.deepEqual(tradePlan(d,cutoff).rows,[]);
});

test('normal entry, phone and tablet layouts, stock evidence links and fail-closed rendering in Edge',async () => {
  const browser = await chromium.launch({executablePath:process.env['ProgramFiles(x86)']+'/Microsoft/Edge/Application/msedge.exe',headless:true});
  const origin = 'http://127.0.0.1:8765/';
  try {
    for (const [width,height] of [[1440,900],[390,844],[820,1024],[320,700]]) {
      const page = await browser.newPage({viewport:{width,height}});
      const errors = [];
      page.on('pageerror',error => errors.push(error.message));
      await page.goto(origin);
      await page.locator('#decision:not([data-state=loading])').waitFor();
      assert.ok(await page.getByRole('heading',{name:'AI 模拟盘'}).isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await page.locator('#account-positions').evaluate(e => e.getBoundingClientRect().top < innerHeight));
      assert.deepEqual(errors,[]);
      await page.close();
    }
    const phone = await browser.newPage({viewport:{width:390,height:844}});
    // Do not send the fixture to other clients, notifications, or the archive.
    await phone.clock.install({time:new Date(now)});
    await phone.clock.pauseAt(new Date(now+1000));
    const data = fixture();
    const routes = {'data/calendar.json':'calendar','data/status.json':'status','data/buy-reminders.json':'daily',
      'data/local-buy-review-notices.json':'notice','workstation/entry-alerts':'monitor'};
    for (const [path,key] of Object.entries(routes)) await phone.route(origin+path,route => route.fulfill({json:data[key]}));
    await phone.goto(origin);
    await phone.locator('#decision[data-state=live]').waitFor();
    assert.match(await phone.locator('#stock-list').innerText(),/10\.20 元/);
    assert.match(await phone.locator('#stock-list a').getAttribute('href'),/research\.html\?stock=600000.SS&reminder=600000.SS%402026-12-01#dossier$/);
    await phone.clock.fastForward(62000);
    await phone.locator('#decision[data-state=watch]').waitFor();
    assert.doesNotMatch(await phone.locator('#stock-list').innerText(),/10\.20 元/);
    data.notice.state='unavailable';
    await phone.clock.fastForward(31000);
    await phone.reload();
    await phone.locator('#decision[data-state=unavailable]').waitFor();
    assert.equal(await phone.locator('#picks').isVisible(),false);
    await phone.close();
    const page = await browser.newPage();
    await page.goto(origin+'?stock=600036.SS#dossier');
    await page.waitForURL('**/research.html?stock=600036.SS#dossier');
    await page.getByRole('link',{name:'交易首页'}).click();
    await page.waitForURL(origin);
  } finally {await browser.close();}
});
