import {chromium,webkit,devices} from 'playwright';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const base='https://460728888-alt.github.io/allen-prototype/';
const engine=process.env.QA_BROWSER, browserType={chromium,webkit}[engine];
assert.ok(browserType);
const out='test-results/public-review-'+engine;await fs.mkdir(out,{recursive:true});
const sha=process.env.QA_DEPLOYED_SHA;
assert.match(sha,/^[0-9a-f]{40}$/);
const files=['index.html','personal-app.js','home-layout.css','buy-reminder-ui.js','reminder-review.css','market-scope-ui.js','reminder-evidence.js','public-review-link.js','home-universe.js'];
function digest(buffer){return createHash('sha256').update(buffer).digest('hex')}
const publishedFiles=await Promise.all(files.map(async file=>{
  const response=await fetch(new URL(file+'?accept='+sha+'-'+process.env.GITHUB_RUN_ID,base),{cache:'no-store',signal:AbortSignal.timeout(20000)});
  assert.equal(response.status,200,file+' not public');
  const actual=digest(Buffer.from(await response.arrayBuffer())),expected=digest(await fs.readFile(file));
  assert.equal(actual,expected,'Public byte mismatch against approved '+sha+' for '+file);
  return file;
}));
const browser=await browserType.launch();
const report={base,release:sha,browser:engine,engineVersion:browser.version(),publishedFiles,devices:[],clock:'live, no mocks or intercepted responses'};
const homepageReady=page=>page.waitForFunction(()=>{
  const hero=document.querySelector('#homeUniverse');
  return ['ready','stale','unverified'].includes(hero?.dataset.state) &&
    Number(hero.querySelector('canvas')?.dataset.visibleNodes)>0 && document.querySelector('#buyReminderVerdict');
},null,{timeout:35000});
async function openDossier(page,original) {
  const panel=page.locator('#dossierBuyReminder');
  await panel.locator('[data-review-invalidation]').waitFor();
  assert.equal(await panel.getAttribute('data-dossier-buy-reminder'),original.id);
  const target=new URL(page.url());
  assert.equal(target.searchParams.get('reminder'),original.id);
  assert.equal(target.searchParams.get('stock'),original.symbol);
  assert.equal(target.hash,'#dossier');
  for(const key of ['breakout','invalidation'])
    assert.ok((await panel.locator('[data-review-'+key+']').innerText()).includes(original[key].toFixed(2)),key);
  const rows=await panel.locator('[data-review-check]').evaluateAll(els=>els.map(e=>({date:e.dataset.reviewCheck,text:e.textContent})));
  assert.deepEqual(rows.map(r=>r.date).sort(),original.checks.map(r=>r.date).sort());
  for(const r of original.checks)assert.ok(rows.find(i=>i.date===r.date)?.text.includes(r.close.toFixed(2)));
  return panel;
}
async function evidence(page,feed){
  const area=page.locator('#reminderEvidence');await area.waitFor();
  await area.locator('[data-reminder-stat="registered"]').waitFor();
  assert.equal(Number(await area.locator('[data-reminder-stat="registered"]').innerText()),feed.ledger.records.length);
  assert.equal(Number(await area.locator('[data-reminder-stat="ever-confirmed"]').innerText()),feed.ledger.records.filter(row=>row.confirmationDate!==null).length);
  assert.equal(new URL(page.url()).hash,'#reminderEvidence');
  return area;
}
try{
  for(const [name,viewport] of [['iPad',{width:1194,height:834}],['phone',{width:390,height:844}]]){
    const context=await browser.newContext({...devices[name==='iPad'?'iPad Pro 11 landscape':'iPhone 13'],viewport,locale:'zh-CN',hasTouch:true,deviceScaleFactor:1,reducedMotion:'reduce'});
    try{
      const page=await context.newPage(),errors=[];
      page.on('pageerror',err=>errors.push(err.message));
      const feedReply=page.waitForResponse(r=>new URL(r.url()).pathname===new URL('data/buy-reminders.json',base).pathname);
      const response=await page.goto(base,{waitUntil:'domcontentloaded'});
      assert.equal(response.status(),200);
      const feed=await (await feedReply).json();
      await homepageReady(page);
      const hero=page.locator('#homeUniverse'),canvas=hero.locator('canvas');
      const rawManifest=await page.request.get(new URL('data/universe/manifest.json',base).href);
      assert.equal(rawManifest.status(),200);const manifest=await rawManifest.json();
      const quoteStatus=await (await page.request.get(new URL('data/status.json',base).href)).json();
      const tip=await page.locator('#buyReminderVerdict').innerText();
      const state=await hero.getAttribute('data-state');
      const lead=page.locator('#buyReminders [data-review-lead]');
      const announced=await lead.count()===1;
      const selectedId=announced?await lead.getAttribute('data-review-id'):null;
      const original=selectedId?feed.ledger.records.find(row=>row.id===selectedId):feed.ledger.records.at(-1);
      assert.ok(original?.id && Number.isFinite(original.breakout) && Number.isFinite(original.invalidation),'No actual published record for archive-path check');
      assert.equal(await hero.getAttribute('data-through'),manifest.dataThrough);
      if(state==='ready'){
        assert.equal(quoteStatus.expectedThrough,manifest.dataThrough);
        assert.equal(quoteStatus.dataThrough,manifest.dataThrough);
        assert.equal(quoteStatus.generatedAt,manifest.marketGeneratedAt);
      }
      const nodeCount=Number(await canvas.getAttribute('data-visible-nodes'));assert.ok(nodeCount>0);
      let visibleFields=null;
      if(announced){
        assert.equal(await lead.getAttribute('data-buy-alert-symbol'),original.symbol);
        visibleFields=await lead.evaluate(el=>Object.fromEntries(['breakout','invalidation','original'].map(k=>{
          const rect=el.querySelector(k==='original'?'[data-open-reminder]':'[data-review-'+k+']').getBoundingClientRect();
          return [k,rect.top>=0&&rect.bottom<=innerHeight+1&&rect.width>0&&rect.height>0];
        })));
        for(const [field,seen] of Object.entries(visibleFields))assert.ok(seen,'first-screen '+field+' hidden on '+name);
      }
      await page.screenshot({path:out+'/'+name+'-home.jpg',type:'jpeg',quality:73});
      if(announced)await lead.locator('[data-open-reminder]').tap();
      else {
        const archive=new URL(base);archive.searchParams.set('stock',original.symbol);archive.searchParams.set('reminder',original.id);archive.hash='dossier';
        await page.goto(archive.href,{waitUntil:'domcontentloaded'});
      }
      let fixed=await openDossier(page,original);
      const savedUrl=page.url();
      await page.reload({waitUntil:'domcontentloaded'});fixed=await openDossier(page,original);
      await fixed.locator('[data-reminder-evidence]').tap();
      let proof=await evidence(page,feed);
      const evidenceState=await proof.getAttribute('data-reminder-evidence-state');
      await page.screenshot({path:out+'/'+name+'-validation.jpg',type:'jpeg',quality:73});
      await page.goBack();fixed=await openDossier(page,original);assert.equal(page.url(),savedUrl);
      if(announced){
        await page.goBack();await homepageReady(page);
        assert.equal(await page.locator('#buyReminders [data-review-lead]').getAttribute('data-review-id'),original.id);
        await page.locator('#buyReminders [data-review-lead] [data-open-reminder]').tap();
        fixed=await openDossier(page,original);
      }
      await fixed.locator('[data-reminder-evidence]').tap();proof=await evidence(page,feed);
      await proof.locator('[data-reminder-home]').tap();await homepageReady(page);
      assert.equal(new URL(page.url()).hash,'#buyReminders');
      assert.deepEqual(errors,[]);
      const one={name,viewport,state,through:manifest.dataThrough,expected:quoteStatus.expectedThrough,
        marketStatus:quoteStatus.state,nodes:nodeCount,verdict:tip,announced,visualFirstScreen:visibleFields,
        original:{id:original.id,breakout:original.breakout,invalidation:original.invalidation,held:original.heldDays,checks:original.checks.length},
        archiveUrl:savedUrl,evidenceState,registered:feed.ledger.records.length,errorCount:errors.length};
      report.devices.push(one);console.log('ONLINE_REVIEW_DEVICE='+JSON.stringify(one));
    }finally{await context.close()}
  }
}finally{await fs.writeFile(out+'/public-review.json',JSON.stringify(report,null,2));await browser.close();}
