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

async function checkOriginalPrices(card, record) {
  for (const [field, value] of [['breakout',record.breakout],['invalidation',record.invalidation]]) {
    const price = card.locator('[data-review-'+field+']');
    assert.ok(await price.isVisible(), 'Original '+field+' must be visible without expanding a drawer');
    assert.ok((await price.innerText()).includes(value.toFixed(2)), 'Wrong original '+field+' for '+record.id);
  }
}

async function checkRecordedCloses(panel, record) {
  const rows = panel.locator('[data-review-check]');
  const dates = await rows.evaluateAll(items=>items.map(item=>item.getAttribute('data-review-check')));
  assert.deepEqual(dates.slice().sort(), record.checks.map(check=>check.date).sort(),
    'Evidence may only list the stored closes for this exact reminder');
  for (const check of record.checks) {
    const row=rows.nth(dates.indexOf(check.date));
    assert.ok((await row.textContent()).includes(check.close.toFixed(2)), 'Wrong close for '+check.date);
  }
}

async function openWaitingSnapshot(page, record, {touch}) {
  const lead = page.locator('#buyReminders [data-review-lead]');
  assert.equal(await lead.getAttribute('data-review-id'), record.id);
  assert.equal(await lead.getAttribute('data-buy-alert-state'),'tracking');
  await checkOriginalPrices(lead,record);
  const held=lead.locator('[data-review-held]');
  assert.ok(await held.isVisible());
  assert.ok(((await held.innerText()).match(/\d+/g)||[]).includes(String(record.heldDays)), 'Wrong recorded hold count');
  assert.match((await lead.innerText()).replace(/\s/g,''),new RegExp('还需'+(3-record.heldDays)+'个交易日'),
    'Remaining required closes must agree with the saved observation count');
  const button = lead.locator('[data-open-reminder]');
  assert.equal(await button.getAttribute('data-stock'), record.symbol);
  assert.equal(await button.getAttribute('data-open-reminder'), record.id);
  assert.ok(await button.isVisible(), 'The current waiting reminder must open directly from the home decision');
  assert.equal(await page.locator('#buyReminders details[open]').count(),0);
  if (touch) await button.tap();
  else {
    await button.focus();
    await button.press('Enter');
  }
  const archived = page.locator('#dossierBuyReminder');
  await archived.waitFor();
  assert.equal(await archived.getAttribute('data-dossier-buy-reminder'),record.id);
  assert.ok((await archived.innerText()).includes(record.breakout.toFixed(2)));
  assert.ok((await archived.innerText()).includes(record.invalidation.toFixed(2)));
  await checkRecordedCloses(archived, record);
  assert.equal(await page.locator('#rollingDossierDecision').evaluate(element=>element.open),false);
}

async function checkMarketScope({open,results}) {
  const sample = await open(1194,834,'partial');
  const {page,f}=sample;
  const banner = page.locator('#homeDecisions .home-data-banner');
  const scope = banner.locator('[data-market-scope]');
  const counter = key => banner.locator('[data-scope-count="'+key+'"]').first();
  const numberOf = async key => (await counter(key).textContent()).trim().match(/\d+/)?.[0];
  try {
    assert.equal(await scope.getAttribute('data-mode'),'current');
    assert.equal(await numberOf('usable'),String(f.status.coverage.usable));
    assert.equal(await numberOf('poolSize'),String(f.status.coverage.poolSize));
    const details=banner.locator('details').filter({has:page.locator('[data-scope-count="requested"]')});
    await details.locator('summary').press('Enter');
    assert.equal(await details.evaluate(el=>el.open),true);
    for(const key of ['requested','returned','failed','insufficient','stale','notRequested','targetRequested']) {
      assert.ok(await counter(key).isVisible(),key+' not readable in expanded audit');
      assert.equal(await numberOf(key),String(f.status.coverage[key]),key);
    }
    assert.ok((await details.innerText()).includes(f.status.failures[0].message));
    // Keep an otherwise readable batch, but omit a source count. A missing
    // cause cannot be displayed as a measured zero, even when its peers exist.
    delete f.status.coverage.insufficient;
    await page.reload({waitUntil:'networkidle'});
    await details.locator('summary').click();
    assert.match(await counter('insufficient').innerText(),/未核验|未知|待核/);
    assert.equal(await numberOf('insufficient'),undefined);
    // A counter from another publication is not attributable to this pool.
    f.status.generatedAt = new Date(Date.parse(f.market.generatedAt)-60_000).toISOString();
    await page.reload({waitUntil:'networkidle'});
    assert.notEqual(await scope.getAttribute('data-mode'),'current');
    assert.equal(await page.locator('#buyReminders [data-review-lead]').count(),0);
    assert.match(await banner.innerText(),/版本不一致|同批|同一批|未核验/);
    assert.deepEqual(sample.errors,[]);
    results.push({case:'homepage-coverage-counts-missing-value-and-changed-batch',passed:true});
  } finally {await sample.context.close()}
  for (const mode of ['failed','stale']) {
    const blocked=await open(390,844,mode);
    try {
      const shown=blocked.page.locator('#homeDecisions .home-data-banner');
      assert.notEqual(await shown.locator('[data-market-scope]').getAttribute('data-mode'),'current');
      assert.match(await shown.innerText(),mode==='failed'?/无法完成判断/:/等待收盘|过期|旧快照/);
      assert.equal(await blocked.page.locator('#buyReminders [data-review-lead]').count(),0);
      assert.deepEqual(blocked.errors,[]);
      results.push({case:'homepage-coverage-'+mode+'-does-not-create-a-review',passed:true});
    } finally {await blocked.context.close()}
  }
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
      const original=sample.f.buyReminders.ledger.records.find(row=>row.id===sample.f.buyReminders.current[0].id);
      assert.equal(await panel.locator('[data-review-lead]').getAttribute('data-review-id'),original.id);
      await checkOriginalPrices(panel.locator('[data-review-lead]'),original);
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
      await checkRecordedCloses(linked,original);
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
      await openWaitingSnapshot(page,pending.f.buyReminders.ledger.records[0],{touch:false});
      assert.deepEqual(pending.errors,[]);
      results.push({case:mode,width:1194,height:834,passed:true});
    } finally {await pending.context.close()}
  }
  const twoCloses = await open(390,844,'buy-tracking');
  try {
    const {page,f}=twoCloses;
    const history=calendar.sessions.filter(date=>date<=through).slice(-260);
    setUpConfirmedReminder(f,history,calendar,2);
    const original=f.buyReminders.ledger.records[0];
    assert.equal(original.heldDays,2);
    assert.equal(original.confirmationDate,null);
    // The rolling analysis now quotes different levels. The homepage and
    // dossier must still refer to the immutable original opportunity.
    const quote=f.list.find(item=>item.symbol===original.symbol);
    quote.levels={...quote.levels,breakout:original.breakout+10,invalidation:original.invalidation+1};
    await page.reload({waitUntil:'networkidle'});
    await openWaitingSnapshot(page,original,{touch:true});
    const dossierUrl=new URL(page.url());
    assert.equal(dossierUrl.searchParams.get('stock'),original.symbol);
    assert.equal(dossierUrl.searchParams.get('reminder'),original.id);
    assert.equal(dossierUrl.hash,'#dossier');
    await page.reload({waitUntil:'networkidle'});
    const fixed=page.locator('#dossierBuyReminder');
    await fixed.waitFor();
    assert.equal(await fixed.getAttribute('data-dossier-buy-reminder'),original.id);
    assert.ok((await fixed.innerText()).includes(original.invalidation.toFixed(2)));
    await checkRecordedCloses(fixed,original);
    await page.locator('[data-reminder-evidence]').tap();
    await page.locator('#reminderEvidence').waitFor();
    assert.equal(new URL(page.url()).hash,'#reminderEvidence');
    const evidence=page.locator('#reminderEvidence');
    assert.equal(await evidence.getAttribute('data-reminder-evidence-state'),'current');
    assert.ok((await evidence.locator('[data-reminder-stat="registered"]').innerText()).includes('1'));
    assert.ok((await evidence.locator('[data-reminder-stat="ever-confirmed"]').innerText()).includes('0'));
    assert.ok(await page.locator('[data-reminder-home]').isVisible());
    await page.goBack();
    await fixed.waitFor();
    assert.equal(page.url(),dossierUrl.href);
    assert.equal(await fixed.getAttribute('data-dossier-buy-reminder'),original.id);
    await checkRecordedCloses(fixed,original);
    await page.goBack();
    const backAtHome=page.locator('#buyReminders [data-review-lead]');
    await backAtHome.waitFor();
    assert.equal(await backAtHome.getAttribute('data-review-id'),original.id);
    assert.deepEqual(twoCloses.errors,[]);
    results.push({case:'phone-waiting-opens-original-with-only-two-recorded-closes',passed:true});
  } finally {await twoCloses.context.close()}
  await checkMarketScope({open,results});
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
