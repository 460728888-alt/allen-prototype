import assert from 'node:assert/strict';
import {advanceBuyReminders} from '../buy-reminders.js';
import {currentBuyConfirmations} from '../buy-reminder-feed.js';
import {buildOpportunityIndex} from '../opportunity-index.js';
import {assessData} from '../personal-domain.js';
import {analyzeVolumeStructure} from '../lib/volume-structure.js';
import {buildVolumeScreenProfile} from '../lib/volume-screen.js';

const symbol = '600036.SS';

function reminderHistory(dates, followingSessions) {
  const triggerIndex = dates.length - 1 - followingSessions;
  return dates.map((date, index) => {
    const offset = index - triggerIndex;
    let close = 100 + index * 0.2;
    if (offset === -20) close = 142;
    if (offset > -20 && offset < 0) close = 134 + (index % 3) * 0.1;
    if (offset >= 0) close = 143.5 + offset * 0.2;
    const volume = offset === 0 ? 2_000 : offset >= -4 && offset < 0 ? 300 : 1_000;
    return {date, open:close, high:close+0.2, low:close-0.2, close, volume, complete:true};
  });
}

export function reminderFeed(fixture, asOf, ledger = {version:1, records:[]}) {
  const dataThrough = fixture.market.dataThrough;
  return {schema:1, version:'daily-buy-reminders-1', state:'ok', generatedAt:asOf,
    marketGeneratedAt:fixture.market.generatedAt, scoreGeneratedAt:asOf, dataThrough, ledger,
    current:currentBuyConfirmations(ledger, dataThrough)};
}

// Simulate separate daily publications before the browser ever opens. Each pass
// sees only bars published on that day. No saved device state or hand-made signal.
export function setUpConfirmedReminder(fixture, dates, calendar, followingSessions = 3) {
  const bars = reminderHistory(dates, followingSessions);
  const template = fixture.list.find(stock => stock.symbol === symbol);
  let ledger = null;
  for (let held = 0; held <= followingSessions; held++) {
    const history = bars.slice(0, bars.length - followingSessions + held);
    const last = history.at(-1), date = last.date;
    const generatedAt = new Date(date+'T16:00:00+08:00').toISOString();
    const now = new Date(date+'T16:30:00+08:00');
    const structure = analyzeVolumeStructure(history);
    const stock = {...template, price:last.close, generatedAt, dataThrough:date,
      data:{...template.data, dataThrough:date, expectedThrough:date, priceBasis:'judgment_day_raw'},
      levels:structure.levels, structure, profile:buildVolumeScreenProfile(history, structure),
      history, miniHistory:history.slice(-20)};
    const market = {...fixture.market, stocks:[stock], dataThrough:date, expectedThrough:date, generatedAt};
    const coverage = {...fixture.status.coverage, targetRequested:1, poolSize:1, requested:1, returned:1, usable:1};
    const status = {...fixture.status, dataThrough:date, expectedThrough:date, generatedAt, attemptedAt:generatedAt, coverage};
    const index = buildOpportunityIndex({market, status, calendar, asOf:now.toISOString(), details:{[symbol]:stock},
      researchBundles:fixture.researchBundles, researchIndex:fixture.researchIndex});
    const short = index.items.find(item => item.symbol === symbol).research.periods.short;
    if (held === 0) {
      assert.equal(short.reviewCandidate,true);
      assert.equal(structure.stage,'向上突破待确认');
    } else assert.equal(short.reviewCandidate,false,'After the trigger the stock leaves the short-term ranking');
    ledger = advanceBuyReminders(ledger, {market, assessment:assessData(status,market,calendar,now), index, calendar, now, details:{[symbol]:stock}});
    if (held === followingSessions) {
      Object.assign(fixture,{market,status,list:[stock]});
      fixture.buyReminders = reminderFeed(fixture,now.toISOString(),ledger);
      assert.equal(fixture.buyReminders.current.length, held === 3 ? 1 : 0,'Only the third follow-up close raises a new notice');
    }
  }
}

export function markIssuerChecked(feed, generatedAt, date) {
  const priorDay = new Date(Date.parse(date+'T12:00:00Z')-86_400_000).toISOString().slice(0,10);
  return {...feed, state:'ok', generatedAt, since:priorDay, through:date,
    markets:{sse:{state:'ok'}, szse:{state:'ok'}}, coverage:{priority:{[symbol]:{
      state:'ok', error:null, requestedPages:1, receivedPages:1, providerRows:0, providerTotal:0, acceptedEvents:0
    }}}};
}

export async function assertBuyReminders({open,navigate,geometry,firstScreen,through,instant,calendar,results}) {
  const current = '[data-buy-alert-symbol="'+symbol+'"][data-buy-alert-state="current"]';
  const anyCurrent = '#buyReminders [data-buy-alert-state="current"]';
  for (const [width,height] of [[1194,834],[390,844]]) {
    const sample = await open(width,height,'buy-confirmed');
    try {
      const {page,errors,remote} = sample;
      const panel = page.locator('#buyReminders'), card = panel.locator(current);
      await card.waitFor();
      await firstScreen(page,'#buyReminderVerdict');
      assert.match(await panel.innerText(),/合成样本甲/);
      assert.match(await card.innerText(),/142\.63/);
      assert.match(await panel.innerText(),new RegExp(through));
      const next = calendar.sessions[calendar.sessions.indexOf(through)+1];
      if(next)assert.ok((await panel.innerText()).includes(next),'Next trading day is shown with its full exchange-calendar date');
      // Today this symbol is no longer in the short candidate list.
      assert.equal(await page.locator('[data-horizon-card="'+symbol+'"]').count(),0);
      assert.equal(await card.count(),1);
      await card.locator('[data-stock]').click();
      const dossier = page.locator('#researchArchive');
      const linked = dossier.locator('#dossierBuyReminder[data-dossier-buy-reminder]');
      await linked.waitFor();
      assert.match(await linked.innerText(),/142\.63/);
      assert.match(await linked.innerText(),/确认/);
      assert.equal(await linked.getAttribute('data-dossier-buy-reminder'),sample.f.buyReminders.current[0].id);
      assert.equal(await dossier.locator('#rollingDossierDecision').evaluate(node=>node.open),false);
      await navigate(page,'home');
      await page.locator('#searchInput').fill('600036');
      await page.locator('#searchResults [data-stock="'+symbol+'"]').click();
      await dossier.locator('.dossier-brief').waitFor();
      assert.equal(await linked.count(),0,'Ordinary navigation does not retain another entry point’s alert context');
      assert.equal(await dossier.locator('#rollingDossierDecision').count(),0);
      await navigate(page,'home');
      await page.locator(current+' [data-ack-reminder]').click();
      await page.reload({waitUntil:'networkidle'});
      const acknowledged = page.locator(current);
      await acknowledged.waitFor();
      assert.equal(await acknowledged.count(),1);
      assert.match(await panel.innerText(),/已读|已看/);
      assert.equal(await acknowledged.locator('button[data-ack-reminder]:enabled').count(),0);
      await geometry(page);
      assert.deepEqual(errors,[]);
      assert.deepEqual(remote,[]);
      results.push({case:'confirmed-rule-survives-ranking-and-acknowledged-reload',width,height,passed:true});
    } finally {await sample.context.close()}
  }
  for(const mode of ['buy-tracking','buy-tracking-short-calendar']) {
    const pending = await open(1194,834,mode);
    try {
      const {page} = pending;
      await page.locator('#buyReminderVerdict').filter({hasText:/等/}).waitFor();
      const panelText = await page.locator('#buyReminders').innerText();
      assert.ok(panelText.includes('合成样本甲'));
      assert.equal(await page.locator(anyCurrent).count(),0);
      const confirmDate = calendar.sessions[calendar.sessions.indexOf(through)+3];
      if(mode==='buy-tracking' && confirmDate)assert.ok(panelText.includes('最早 '+confirmDate),panelText);
      else assert.doesNotMatch(panelText,/最早 *[0-9]{4}-[0-9]{2}-[0-9]{2}/);
      assert.deepEqual(pending.errors,[]);
      results.push({case:mode,width:1194,height:834,passed:true});
    } finally {await pending.context.close()}
  }
  const missed = await open(1194,834,'buy-historical');
  try {
    const {page,errors,remote} = missed;
    await page.locator('#buyReminderVerdict').waitFor();
    assert.equal(await page.locator(anyCurrent).count(),0);
    const history = page.locator('#buyReminderHistory');
    await history.locator('summary').click();
    const past = history.locator('[data-buy-alert-symbol="'+symbol+'"][data-buy-alert-state="history"]');
    await past.waitFor();
    assert.match(await past.innerText(),/合成样本甲/);
    assert.match(await past.innerText(),/142\.63/);
    assert.deepEqual(errors,[]);
    assert.deepEqual(remote,[]);
    results.push({case:'tablet-catches-up-to-historical-alert-without-presenting-it-as-current',passed:true});
  } finally {await missed.context.close()}
  const sample = await open(1194,834,'buy-confirmed');
  try {
    const {page,f,errors,remote} = sample;
    await page.locator(current).waitFor();
    // An official issuer check stops being current. The prices and the archived evidence remain.
    f.disclosures = {...f.disclosures, generatedAt:new Date(instant-2*3_600_000).toISOString()};
    await page.reload({waitUntil:'networkidle'});
    await page.locator('#buyReminderVerdict').waitFor();
    assert.equal(await page.locator(anyCurrent).count(),0);
    assert.match(await page.locator('#buyReminders').innerText(),/公告|核查/);
    // Exchange coverage alone must not release a previously confirmed ticker.
    f.disclosures = {...f.disclosures, generatedAt:new Date(instant-5_000).toISOString(), coverage:{}};
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.locator(anyCurrent).count(),0);
    // A company's current official risk disclosure takes priority over an otherwise valid price trigger.
    f.disclosures = markIssuerChecked(f.disclosures,new Date(instant-5_000).toISOString(),through);
    Object.assign(f.disclosures.coverage.priority[symbol],{providerRows:1,providerTotal:1,acceptedEvents:1});
    f.disclosures.events = [{id:'1234567890', symbol, kind:'risk', title:'关于公司股票被实施退市风险警示的公告',
      sourceDate:through, observedAt:f.disclosures.generatedAt,
      url:'https://static.cninfo.com.cn/finalpage/'+through+'/1234567890.PDF'}];
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.locator(anyCurrent).count(),0);
    assert.match(await page.locator('#buyReminders').innerText(),/公告|风险/);
    // A published feed from another score batch cannot be presented as a fresh trigger.
    f.disclosures = markIssuerChecked({...f.disclosures,events:[]},new Date(instant-5_000).toISOString(),through);
    const coherentFeed = f.buyReminders;
    f.buyReminders = {...f.buyReminders, scoreGeneratedAt:new Date(instant-3_000).toISOString()};
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.locator(anyCurrent).count(),0);
    assert.match(await page.locator('#buyReminders').innerText(),/等待|暂停|未核验|未同步|无法|核对/);
    // Once the feed is published for this score batch, returning to the tab must
    // recover without the user pressing refresh or downloading all 1,200 rows.
    f.buyReminders = coherentFeed;
    const marketReads = f.requests['market.json'];
    await page.evaluate(()=>{window.__newsTestOffset=301_000;window.dispatchEvent(new Event('focus'))});
    await page.locator(current).waitFor();
    assert.equal(f.requests['market.json'],marketReads);
    assert.deepEqual(errors,[]);
    assert.deepEqual(remote,[]);
    results.push({case:'stale-issuer-check-or-mismatched-reminder-feed-blocks-current',passed:true});
  } finally {await sample.context.close()}
}
