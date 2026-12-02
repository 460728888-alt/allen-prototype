import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(root, 'test-results', 'home-universe');
const mount = '/allen-prototype/';
const hero = '[data-home-universe]';
const mapCanvas = hero + ' [data-hu-canvas]';
const tests = [];
const marketCode = /^\d{6}\.(SS|SZ)$/;

async function startServer() {
  const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml'};
  const server = createServer(async (req, res) => {
    try {
      if (!['GET','HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (!pathname.startsWith(mount)) { res.writeHead(404).end(); return; }
      const file = path.resolve(root, pathname.slice(mount.length) || 'index.html');
      if (!file.startsWith(root)) { res.writeHead(404).end(); return; }
      const bytes = await readFile(file);
      res.setHeader('content-type', (types[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.writeHead(200).end(req.method === 'HEAD' ? undefined : bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {server, base:'http://127.0.0.1:' + server.address().port + mount};
}

async function source(base, file) {
  const r = await fetch(new URL(file, base), {cache:'no-store', signal:AbortSignal.timeout(30000)});
  assert.ok(r.ok, file + ' returned HTTP ' + r.status);
  return r.json();
}

function counts(rows) {
  const expected = {up:0, down:0, flat:0, missing:0, count:rows.length};
  for (const stock of rows) {
    const close = stock.series?.close?.at(-1), previous = stock.series?.close?.at(-2);
    const valid = Number.isFinite(close) && close>0 && Number.isFinite(previous) && previous>0;
    if (!valid) { expected.missing++; continue; }
    assert.ok(Number.isFinite(stock.changePct) && Math.sign(stock.changePct) === Math.sign(close-previous),
      'published direction disagrees with consecutive closes for '+stock.symbol);
    if (close > previous) expected.up++;
    else if (close < previous) expected.down++;
    else expected.flat++;
  }
  return expected;
}

async function checkScope(page, rows) {
  const symbols = await page.locator(hero + ' [data-hu-stock] option').evaluateAll(options =>
    options.map(option => option.value).filter(Boolean).sort());
  assert.deepEqual(symbols, rows.map(s => s.symbol).sort(), 'stock selector disagrees with audited sample');
  const actual = await page.locator(hero + ' [data-hu-breadth]').evaluate(el =>
    Object.fromEntries(['up','down','flat','missing','count'].map(k => [k, el.getAttribute('data-'+k)])));
  const expected = counts(rows);
  for (const key of Object.keys(expected)) {
    assert.equal(actual[key], String(expected[key]), 'market breadth: ' + key);
  }
  return expected;
}

async function settled(page) {
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-home-universe]');
    const state = host?.dataset.state || host?.querySelector('.home-universe')?.dataset.state;
    const c = host?.querySelector('[data-hu-canvas]');
    return ['ready','stale','unverified'].includes(state) && Number(c?.dataset.visibleNodes) > 0 &&
      Boolean(document.querySelector('#homeDecisions #buyReminders'));
  }, null, {timeout:30000});
}

const stateOf = page => page.locator(hero).evaluate(el => el.dataset.state || el.querySelector('.home-universe')?.dataset.state);
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function visual(page, name) {
  const shot = await page.screenshot({path:path.join(out, name + '.jpg'), type:'jpeg', quality:75, scale:'css', animations:'disabled'});
  if (process.env.HOME_UNIVERSE_VISUAL_PREVIEW !== '1') return;
  const encoded = await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/jpeg;base64,' + data;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = Math.min(780, img.width);
    c.height = Math.round(img.height * c.width / img.width);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.63).split(',')[1];
  }, shot.toString('base64'));
  console.log('HOME_UNIVERSE_PREVIEW_IMAGE ' + name + ' ' + encoded);
}

async function auditPaint(page, viewport) {
  const metrics = await page.locator(mapCanvas).evaluate(canvas => {
    const ctx = canvas.getContext('2d');
    const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const colors = new Set(), pixels = canvas.width * canvas.height;
    const stride = Math.max(1, Math.floor(pixels / 18000));
    for (let i = 0; i < pixels; i += stride) {
      const o = 4*i;
      if (data[o+3]) colors.add((data[o]<<16) + (data[o+1]<<8) + data[o+2]);
    }
    const gd = document.createElement('canvas');
    gd.width=64; gd.height=64;
    const glyphs = gd.getContext('2d', {willReadFrequently:true});
    glyphs.font='40px ' + getComputedStyle(canvas).fontFamily;
    function mask(ch) {
      glyphs.clearRect(0,0,64,64); glyphs.fillText(ch,2,47);
      return glyphs.getImageData(0,0,64,64).data.filter((_, i) => i%4===3);
    }
    const a=mask('星'), b=mask('图');
    const distinctGlyphs=b.reduce((sum,v,i) => sum + Number(Math.abs(v-a[i]) > 25),0);
    const rect=canvas.getBoundingClientRect();
    return {nodes:Number(canvas.dataset.visibleNodes), colors:colors.size, distinctGlyphs,
      width:rect.width, height:rect.height, top:rect.top, visibleHeight:Math.max(0,Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top)),
      documentWidth:document.documentElement.scrollWidth, viewport:innerWidth};
  });
  assert.ok(metrics.nodes > 0 && metrics.colors >= 8, JSON.stringify(metrics));
  assert.ok(metrics.distinctGlyphs > 20, 'Chinese characters rasterize identically. Install fonts-noto-cjk.');
  assert.ok(metrics.documentWidth <= viewport.width+2 && metrics.viewport === viewport.width, JSON.stringify(metrics));
  assert.ok(metrics.width >= 220 && metrics.height >= 160 && metrics.visibleHeight >= 110, 'first-screen graph: ' + JSON.stringify(metrics));
  return metrics;
}

// Test-side observer only. setTransform is the first draw operation on each graph frame.
async function monitorDrawing(context) {
  await context.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype, original = proto.setTransform;
    const samples = new Map();
    window.__homeQaDrawing = samples;
    proto.setTransform = function(...args) {
      const c = this.canvas;
      if (c.matches?.('[data-hu-canvas]')) {
        const sample = samples.get(c) || {draws:0, detachedDraws:0, duplicateFrames:0, timestamp:null};
        const frame = document.timeline.currentTime;
        if (typeof frame === 'number' && frame === sample.timestamp) sample.duplicateFrames++;
        sample.timestamp = frame;
        sample.draws++;
        if (!c.isConnected) sample.detachedDraws++;
        samples.set(c, sample);
      }
      return original.apply(this,args);
    };
  });
}

async function clickMapItem(page, type, choices) {
  const canvas=page.locator(mapCanvas);
  const target=await canvas.evaluate((el,{type,choices})=>{
    const rect=el.getBoundingClientRect();
    const candidates=new Set(choices);
    const step=type==='stock'?4:12;
    for(let y=step/2;y<rect.height;y+=step) for(let x=step/2;x<rect.width;x+=step) {
      const px=rect.left+x, py=rect.top+y;
      if(document.elementFromPoint(px,py)!==el) continue;
      el.dispatchEvent(new PointerEvent('pointermove',{pointerType:'mouse',clientX:px,clientY:py}));
      const id=type==='stock'?el.dataset.hoverSymbol:!el.dataset.hoverSymbol&&el.dataset.hoverSector;
      if(id&&candidates.has(id)) return {id,x,y};
    }
    return null;
  },{type,choices});
  assert.ok(target, 'Canvas has no clickable '+type+' in the visible frame');
  // Probe only discovers geometry; Playwright sends a separate real pointer click at that point.
  await canvas.click({position:{x:target.x,y:target.y}});
  await page.waitForFunction(({type,id})=>{
    const host=document.querySelector('[data-home-universe]');
    return (type==='stock'?host?.dataset.selected:host?.dataset.sector)===id;
  },{type,id:target.id});
  await frames(page);
  return target.id;
}


async function verifyPublishedReminder(page,feed) {
  const panel=page.locator('#buyReminders'), lead=panel.locator('[data-review-lead]');
  if (!await lead.count()) return null;
  const id=await lead.getAttribute('data-review-id');
  const original=feed?.ledger?.records?.find(row=>row.id===id);
  assert.ok(original, 'Visible reminder must exist in the exact feed fetched by this browser: '+id);
  assert.equal(await lead.getAttribute('data-buy-alert-symbol'),original.symbol);
  assert.match(await lead.getAttribute('data-buy-alert-state'),/^(tracking|current)$/);
  for (const [field,price] of [['breakout',original.breakout],['invalidation',original.invalidation]]) {
    const level=lead.locator('[data-review-'+field+']');
    assert.ok(Number.isFinite(price) && await level.isVisible() && (await level.innerText()).includes(price.toFixed(2)));
  }
  const button=lead.locator('[data-open-reminder]');
  assert.equal(await button.getAttribute('data-open-reminder'),id);
  await button.tap();
  const fixed=page.locator('#dossierBuyReminder');
  await fixed.waitFor();
  assert.equal(await fixed.getAttribute('data-dossier-buy-reminder'),id);
  const checks=await fixed.locator('[data-review-check]').evaluateAll(els=>els.map(el=>({
    date:el.dataset.reviewCheck, text:el.textContent
  })));
  assert.deepEqual(checks.map(c=>c.date).sort(),original.checks.map(c=>c.date).sort());
  for(const row of original.checks) assert.ok(checks.find(c=>c.date===row.date)?.text.includes(row.close.toFixed(2)));
  await page.locator('nav [data-page="home"]').tap();
  await settled(page);
  return {id,symbol:original.symbol,storedChecks:original.checks.length,dataThrough:feed.dataThrough};
}

async function reminders(page) {
  const panel = page.locator('#buyReminders');
  await panel.waitFor();
  assert.ok(['ready','waiting','unavailable'].includes(await panel.locator('[data-buy-verdict-state]').getAttribute('data-buy-verdict-state')));
  const history = panel.locator('[data-buy-drawer="history"]');
  await history.locator('summary').click();
  assert.equal(await history.evaluate(el => el.open), true, 'existing reminder history cannot open');
  await history.locator('summary').click();
}

async function device(browser, base, snap, relations, local, viewport, name) {
  const context = await browser.newContext({viewport, hasTouch:true, deviceScaleFactor:name==='home-ipad'?2:1, locale:'zh-CN', reducedMotion:'reduce'});
  await monitorDrawing(context);
  const page = await context.newPage(), errors=[];
  page.on('pageerror', e => errors.push(e.message));
  try {
    if (local) await page.clock.setFixedTime(new Date(snap.generatedAt));
    const begin = Date.now();
    const reminderResponse=page.waitForResponse(response=>
      new URL(response.url()).pathname===new URL('data/buy-reminders.json',base).pathname
    ).then(response=>response.ok()?response.json():null).catch(()=>null);
    await page.goto(base,{waitUntil:'domcontentloaded'});
    await settled(page);
    const startMs = Date.now() - begin, status = await stateOf(page);
    assert.ok((await page.locator(hero).innerText()).includes(snap.dataThrough), 'snapshot date missing from home');
    const metrics = await auditPaint(page, viewport);
    metrics.reviewFirstScreen = await page.locator('#buyReminders [data-review-lead]').evaluateAll(leads=>{
      const card=leads[0];
      if(!card)return null;
      const visible=selector=>{
        const box=card.querySelector(selector)?.getBoundingClientRect();
        return Boolean(box && box.width>0 && box.height>0 && box.top>=0 && box.bottom<=innerHeight+1);
      };
      return {breakout:visible('[data-review-breakout]'),invalidation:visible('[data-review-invalidation]'),
        originalDossier:visible('[data-open-reminder]')};
    });
    await visual(page, name);
    const numbers = await checkScope(page, snap.stocks);
    const example=page.locator(hero+' [data-hu-pair]');
    if (await example.count()) {
      assert.equal(status,'ready','recent-evidence shortcut should be gated on verified current data');
      const id=await example.getAttribute('data-pair-id');
      const relation=relations.supplyChain.find(edge=>edge.id===id);
      assert.ok(relation?.evidence?.url && relation.from && relation.to && relation.from!==relation.to);
      const issuer=await example.getAttribute('data-hu-pair');
      assert.ok([relation.from,relation.to].includes(issuer));
      await example.click();
      const proof=page.locator(hero+' [data-hu-proof]');
      const cite=new URL(await proof.getAttribute('href'),base);
      assert.equal(cite.href,new URL(relation.evidence.url).href);
      assert.equal(cite.protocol,'https:');
      assert.ok(relation.evidence.publishedAt && (await proof.innerText()).includes(relation.evidence.publishedAt.slice(0,10)));
      await page.waitForFunction(symbol=>{
        const c=document.querySelector('[data-hu-canvas]');
        return c?.dataset.selected===symbol && Number(c.dataset.visibleEdges)>0;
      },issuer);
      const peer=snap.stocks.find(s=>s.symbol===(relation.from===issuer?relation.to:relation.from));
      assert.ok((await page.locator(hero+' [data-hu-summary]').innerText()).includes(peer.name));
      await page.locator(hero+' [data-hu-reset]').click();
      await frames(page);
    }
    const sector = page.locator(hero + ' [data-hu-sector]');
    const stockSelect = page.locator(hero + ' [data-hu-stock]');
    for (const control of [sector,stockSelect]) {
      assert.ok(await control.evaluate(el => Boolean(el.labels?.length || el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby')?.trim())),
        'native selector needs accessible name');
    }

    const groups = new Map();
    for (const s of snap.stocks) {
      const key = s.industry || 'unclassified';
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(s);
    }
    const sectorIds = await sector.locator('option').evaluateAll(options => options.map(o=>o.value).filter(Boolean).sort());
    assert.deepEqual(sectorIds,[...groups.keys()].sort(), 'selectable sectors must match published classifications');
    const clickedSector=await clickMapItem(page,'sector',[...groups.keys()]);
    const clickedGroup=groups.get(clickedSector);
    await checkScope(page,clickedGroup);
    const picked=await clickMapItem(page,'stock',clickedGroup.map(s=>s.symbol));
    const pickedSummary=await page.locator(hero+' [data-hu-summary]').innerText();
    assert.ok(pickedSummary.includes(picked) && pickedSummary.includes(clickedGroup.find(s=>s.symbol===picked).name));
    await page.locator(hero+' [data-hu-reset]').click();
    await frames(page);
    const [sectorId,group] = [...groups].sort((a,b)=>b[1].length-a[1].length)[0];
    const stock = group.find(s => marketCode.test(s.symbol));
    assert.ok(stock);
    await sector.selectOption(sectorId);
    await frames(page);
    await checkScope(page,group);
    await stockSelect.selectOption(stock.symbol);
    await page.waitForFunction(symbol => document.querySelector('[data-hu-canvas]')?.dataset.selected===symbol, stock.symbol);
    const selectedText = await page.locator(hero).innerText();
    assert.ok(selectedText.includes(stock.name) && selectedText.includes(stock.symbol.split('.')[0]));
    const detail = page.locator(hero+' [data-hu-dossier]');
    const open = page.locator(hero+' [data-hu-open]');
    const fullLink = new URL(await open.getAttribute('href'),base);
    assert.equal(fullLink.pathname,new URL('universe.html',base).pathname);
    assert.equal(fullLink.searchParams.get('stock'),stock.symbol);
    assert.ok((await detail.innerText()).trim(),'dossier has no label');
    const zoom = page.locator(hero+' [data-hu-zoom="out"]');
    const before = Number(await page.locator(mapCanvas).getAttribute('data-zoom'));
    await zoom.click();
    await page.waitForFunction(prev => Number(document.querySelector('[data-hu-canvas]')?.dataset.zoom)<prev,before);
    await page.locator(hero+' [data-hu-reset]').click();
    await page.waitForFunction(()=>document.querySelector('[data-hu-canvas]')?.dataset.level==='sectors');
    await checkScope(page,snap.stocks);
    await reminders(page);
    const recordedReminder=await verifyPublishedReminder(page,await reminderResponse);
    const stockSearch=page.locator('#searchInput');
    await stockSearch.fill(stock.symbol.split('.')[0]);
    assert.ok((await page.locator('#searchResults').innerText()).includes(stock.name), 'original stock search lost');
    await stockSearch.fill('');

    const nav = page.locator('nav [data-page="library"]');
    for (let i=0;i<2;i++) {
      await nav.click();
      await page.waitForFunction(()=>!document.querySelector('[data-home-universe]'));
      assert.equal(await page.locator(mapCanvas).count(),0);
      await page.evaluate(()=>window.dispatchEvent(new Event('resize')));
      await frames(page);
      await page.locator('nav [data-page="home"]').click();
      await settled(page);
      assert.equal(await page.locator(mapCanvas).count(),1);
    }
    const drawn = await page.evaluate(() => [...window.__homeQaDrawing].map(([canvas,stats]) =>
      ({live:canvas.isConnected, draws:stats.draws, detached:stats.detachedDraws, duplicate:stats.duplicateFrames})));
    assert.ok(drawn.length>=3 && drawn.filter(d=>d.live).length===1 && drawn.every(d=>d.draws>0 && d.detached===0 && d.duplicate===0),
      'renderer lifecycle: '+JSON.stringify(drawn));
    await stockSelect.selectOption(stock.symbol);
    await frames(page);
    await detail.click();
    await page.locator('#researchArchive').waitFor();
    assert.ok((await page.locator('#researchArchive').innerText()).includes(stock.symbol),'opened wrong dossier');
    assert.equal(await page.locator(mapCanvas).count(),0);
    await page.locator('nav [data-page="home"]').click();
    await settled(page);
    await stockSelect.selectOption(stock.symbol);
    await page.locator(hero+' [data-hu-open]').click();
    await page.waitForFunction(symbol=>document.querySelector('#universe')?.dataset.selected===symbol,stock.symbol);
    assert.ok((await page.locator('#universeInspector').innerText()).includes(stock.name));
    assert.deepEqual(errors,[]);
    tests.push({test:name,viewport,status,recordedReminder,stock:stock.symbol,clickedSector,clickedStock:picked,source:snap.dataThrough,scope:numbers,industries:groups.size,paint:metrics,startMs,detachedCanvas:drawn.length-1});
  } finally { await context.close(); }
}

async function fallback(browser, base, snap, calendar, kind) {
  const context=await browser.newContext({viewport:{width:1024,height:768},reducedMotion:'reduce',locale:'zh-CN'});
  const page=await context.newPage(), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try {
    let calls=0;
    const stale=kind==='stale', unavailable=kind==='status-unavailable';
    if (stale) {
      const next=calendar.sessions.find(session=>session>snap.dataThrough);
      assert.ok(next, 'need a published next session to exercise stale fallback');
      await page.clock.setFixedTime(new Date(next+'T15:40:00+08:00'));
    } else {
      await page.clock.setFixedTime(new Date(snap.generatedAt));
      const pattern=unavailable?/\/data\/status\.json(?:\?|$)/:kind==='missing-manifest'?/\/data\/universe\/manifest\.json(?:\?|$)/:/\/data\/universe\/snapshot\.json(?:\?|$)/;
      await page.route(pattern,async route=>{
        calls++;
        if(kind==='corrupt-snapshot') {
          const real=await route.fetch();
          const data=await real.json();
          data.stocks[0].name='被篡改的股票';
          await route.fulfill({json:data});
        } else {
          await route.fulfill({status:kind==='missing-manifest'?404:503,body:'unavailable'});
        }
      });
    }
    await page.goto(base,{waitUntil:'domcontentloaded'});
    const expected=stale?'stale':unavailable?'unverified':'error';
    await page.waitForFunction(state=>{
      const host=document.querySelector('[data-home-universe]');
      return (host?.dataset.state||host?.querySelector('.home-universe')?.dataset.state)===state;
    },expected,{timeout:30000});
    const message = await page.locator(hero).innerText();
    if (stale || unavailable) {
      assert.ok(message.includes(snap.dataThrough));
      assert.match(message,/历史|截至|已存|已保存|待核验|未核验/);
      assert.ok(await page.locator(hero+' [data-hu-warning]').isVisible());
      await checkScope(page,snap.stocks);
      const marked=snap.stocks.find(stock=>stock.markers?.length) || snap.stocks[0];
      await page.locator(hero+' [data-hu-stock]').selectOption(marked.symbol);
      await frames(page);
      assert.doesNotMatch(await page.locator(hero+' [data-hu-summary]').innerText(),/当前符合量价观察条件/);
    } else {
      assert.match(message,/无法|未能|暂不可用|暂不可读|失败|未通过|不符|稍后|未加载/);
      assert.doesNotMatch(message,/暂无机会|没有机会|被篡改的股票/);
      assert.equal(await page.locator(hero+' [data-hu-stock] option[value]:not([value=""])').count(),0);
      assert.equal(await page.locator(hero+' [data-hu-breadth][data-count]').count(),0);
      assert.ok(!(await page.locator(mapCanvas).evaluateAll(els=>els.some(c=>Number(c.dataset.visibleNodes)>0))));
    }
    if (!stale) assert.ok(calls>0);
    await reminders(page);
    assert.deepEqual(errors,[]);
    tests.push({test:kind,state:expected,intercepted:calls});
  } finally {await context.close();}
}

async function pendingNavigation(browser,base,snap) {
  const context=await browser.newContext({viewport:{width:1024,height:768}});
  await monitorDrawing(context);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const pattern=/\/data\/universe\/snapshot\.json(?:\?|$)/;
  try {
    await page.clock.setFixedTime(new Date(snap.generatedAt));
    await page.route(pattern,async route=>{await gate;await route.continue().catch(()=>{});});
    const pending=page.waitForRequest(pattern,{timeout:25000});
    await page.goto(base,{waitUntil:'domcontentloaded'});
    await pending;
    await page.locator('nav [data-page="library"]').click();
    await page.waitForFunction(()=>!document.querySelector('[data-home-universe]'));
    const finished=page.waitForResponse(pattern,{timeout:15000}).catch(()=>null);
    release();
    // An abort on unmount is valid. In either case the exited component must never draw.
    await Promise.race([finished, page.waitForEvent('requestfailed',{predicate:r=>pattern.test(r.url()),timeout:1700}).catch(()=>null)]);
    await frames(page);
    assert.equal(await page.locator(mapCanvas).count(),0);
    const detached=await page.evaluate(()=>[...window.__homeQaDrawing.values()].some(s=>s.detachedDraws));
    assert.equal(detached,false);
    await page.locator('nav [data-page="home"]').click();
    await settled(page);
    assert.equal(await page.locator(mapCanvas).count(),1);
    assert.deepEqual(errors,[]);
    tests.push({test:'leave-home-during-delayed-asset-and-return',passed:true});
  } finally {release();await context.close();}
}

await mkdir(out,{recursive:true});
let browser, server;
try {
  let base = process.env.HOME_UNIVERSE_BASE_URL;
  if (!base) {
    const local=await startServer();
    base=local.base;server=local.server;
  }
  base=new URL(base.endsWith('/')?base:base+'/').href;
  const [snapshot,manifest,calendar,relations]=await Promise.all(['data/universe/snapshot.json','data/universe/manifest.json','data/calendar.json','data/universe/relations.json'].map(file=>source(base,file)));
  assert.equal(snapshot.version,'a-share-universe-1');
  assert.equal(snapshot.generatedAt,manifest.generatedAt);
  assert.equal(snapshot.dataThrough,manifest.dataThrough);
  assert.ok(snapshot.stocks.length>0 && snapshot.stocks.every(s=>marketCode.test(s.symbol)));
  assert.equal(new Set(snapshot.stocks.map(s=>s.symbol)).size,snapshot.stocks.length);
  assert.equal(snapshot.stocks.length,snapshot.coverage.selected);
  browser=await chromium.launch(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{});
  for (const [name,viewport] of [['home-ipad',{width:1194,height:834}],['home-phone',{width:390,height:844}]]) {
    await device(browser,base,snapshot,relations,Boolean(server),viewport,name);
  }
  for(const kind of ['stale','status-unavailable','missing-manifest','data-unavailable','corrupt-snapshot']) {
    await fallback(browser,base,snapshot,calendar,kind);
  }
  await pendingNavigation(browser,base,snapshot);
  const report={dataThrough:snapshot.dataThrough,generatedAt:snapshot.generatedAt,assetSha256:manifest.assets.snapshot.sha256,
    base,tests,measurement:'Chromium browser viewports and touch input emulation; local normal path fixed to the real snapshot time, public normal path uses wall clock. Failure injection only in isolated browser contexts.'};
  await writeFile(path.join(out,'results.json'),JSON.stringify(report,null,2));
  console.log('HOME_UNIVERSE_RESULTS='+JSON.stringify(report));
} finally {
  if(browser) await browser.close();
  if(server) await new Promise(resolve=>server.close(resolve));
}
