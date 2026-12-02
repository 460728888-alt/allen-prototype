import assert from 'node:assert/strict';
import { mkdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'test-results', 'universe');
const mount = '/allen-prototype/';
const modes = ['industry', 'concept', 'supplyChain', 'competition', 'coMovement'];
const read = async relative => JSON.parse(await readFile(path.join(root, relative), 'utf8'));
const round = value => Math.round(value * 10) / 10;
const cases = [];
const timings = [];
const record = (name, value = true) => cases.push({name, value});
const realStock = symbol => /^[0-9]{6}\.(SS|SZ)$/.test(symbol);

async function localServer() {
  const mime = {'.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.json':'application/json'};
  const server = http.createServer(async (req, res) => {
    try {
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
      const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      if (!pathname.startsWith(mount)) { res.writeHead(404).end(); return; }
      const relative = pathname.slice(mount.length) || 'index.html';
      const filename = path.resolve(root, relative);
      if (path.relative(root, filename).startsWith('..' + path.sep) || !(await stat(filename)).isFile()) {
        res.writeHead(404).end(); return;
      }
      const bytes = await readFile(filename);
      res.setHeader('content-type', (mime[path.extname(filename)] || 'application/octet-stream') + '; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.writeHead(200).end(req.method === 'HEAD' ? undefined : bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {server, base:'http://127.0.0.1:' + server.address().port + mount};
}

async function auditSources(snap) {
  const [market, status, researchIndex] = await Promise.all([
    read('data/market.json'), read('data/status.json'), read('data/research-index.json')
  ]);
  assert.equal(snap.marketGeneratedAt, market.generatedAt);
  assert.equal(snap.dataThrough, status.dataThrough);
  const quotes = new Map(market.stocks.map(stock => [stock.symbol, stock]));
  let histories = 0, industryEvidence = 0;
  for (const stock of snap.stocks) {
    const quote = quotes.get(stock.symbol);
    assert.ok(quote, stock.symbol + ' is absent from the source market');
    assert.equal(quote.dataThrough, snap.dataThrough);
    assert.equal(quote.data.state, 'ok');
    assert.ok(Math.abs(quote.price - stock.close) < .01, 'Published close must match source for ' + stock.symbol);
    assert.equal(stock.priceSource.provider, quote.source.provider);
    if (stock.industrySource?.url) {
      const companyPath = researchIndex.symbols[stock.symbol]?.path;
      assert.equal(companyPath, 'data/research/' + stock.symbol + '.json');
      const {company} = await read(companyPath);
      assert.equal(stock.industry, company.industry);
      assert.equal(stock.industrySource.url, company.source.url);
      industryEvidence++;
    }
    const original = await read('data/stocks/' + stock.symbol + '.json');
    const history = new Map(original.history.map(bar => [bar.date, bar]));
    // Reconcile dates throughout each series, including interior gaps.
    for (let i = 0; i < snap.dates.length; i++) {
      const close = stock.series.close[i], volume = stock.series.volume[i];
      if (close == null && volume == null) continue;
      const bar = history.get(snap.dates[i]);
      assert.ok(bar?.complete && !bar.missingSession, stock.symbol + ' missing source bar ' + snap.dates[i]);
      if (close !== null) assert.ok(Math.abs(close - bar.close) < .01, 'Incorrect historical close ' + stock.symbol);
      if (volume !== null) assert.equal(volume, bar.volume, 'Incorrect historical volume ' + stock.symbol);
      histories++;
    }
  }
  assert.ok(histories >= snap.stocks.length && industryEvidence > 0);
  record('stock-source-and-industry-reconciliation', {stocks:snap.stocks.length, histories, industryEvidence});
}

function auditPublished(snap, relations) {
  assert.equal(snap.schema, 1);
  assert.equal(snap.version, 'a-share-universe-1');
  assert.equal(snap.dates.at(-1), snap.dataThrough);
  assert.ok(snap.dates.length > 5 && snap.dates.every((date, i) =>
    /^\d{4}-\d{2}-\d{2}$/.test(date) && (!i || snap.dates[i - 1] < date)));
  assert.equal(snap.coverage.selected, snap.stocks.length);
  assert.ok(snap.coverage.usable >= snap.coverage.selected && snap.coverage.poolSize >= snap.coverage.usable);
  assert.equal(new Set(snap.stocks.map(s => s.symbol)).size, snap.stocks.length);
  assert.ok(snap.stocks.length >= Number(process.env.UNIVERSE_MIN_STOCKS || 2));
  for (const s of snap.stocks) {
    assert.ok(realStock(s.symbol) && s.name && typeof s.priceSource?.provider === 'string');
    for (const key of ['close','volume','amount']) {
      assert.equal(s.series[key].length, snap.dates.length, s.symbol + '/' + key);
      assert.ok(s.series[key].every(x => x === null || (Number.isFinite(x) && x >= 0)));
    }
    for (const key of ['marketCap','amount']) {
      assert.ok(s[key] === null || (Number.isFinite(s[key]) && s[key] > 0), s.symbol + '/' + key);
      if (s[key] !== null) assert.ok(s[key === 'amount' ? 'amountSource' : 'capSource']);
    }
    for (const marker of s.markers) assert.ok(snap.dates.includes(marker.date));
  }
  assert.equal(relations.dataThrough, snap.dataThrough);
  assert.equal(relations.marketGeneratedAt, snap.marketGeneratedAt);
  const symbols = new Set(snap.stocks.map(s => s.symbol));
  for (const kind of modes) assert.ok(Array.isArray(relations[kind]), 'Missing relation store ' + kind);
  for (const group of relations.industry) assert.ok(group.members.every(symbol => symbols.has(symbol)));
  for (const edge of relations.coMovement) {
    assert.ok(symbols.has(edge.from) && symbols.has(edge.to) && edge.from !== edge.to);
    assert.ok(!edge.windowEnd || edge.windowEnd <= snap.dataThrough);
    assert.ok(edge.adjustedCorrelation == null || Math.abs(edge.adjustedCorrelation) <= 1 + 1e-10);
  }
  assert.ok(relations.coMovement.length <= snap.stocks.length * 4, 'Dense all-pairs graph');
  record('real-publication-and-typed-sparse-network', {through:snap.dataThrough, selected:snap.stocks.length,
    usable:snap.coverage.usable, industries:snap.coverage.industries,
    relationCounts:Object.fromEntries(modes.map(kind=>[kind, relations[kind].length]))});
}

const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function showFilters(page) {
  const details = page.locator('#universeFilters');
  if (await details.count() && await details.evaluate(el=>el.tagName==='DETAILS' && !el.open)) {
    await details.locator(':scope > summary').click();
  }
}

async function searchStock(page, stock) {
  const input = page.locator('#universeSearch');
  await input.fill(stock.symbol.slice(0,6));
  const result = page.locator('#universeResults button[data-symbol="' + stock.symbol + '"]');
  await result.click();
  await page.waitForFunction(symbol => document.querySelector('#universe')?.dataset.selected === symbol, stock.symbol);
  await frame(page);
}

async function chineseGlyphs(page) {
  const differs=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=64;canvas.height=64;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.font='44px '+getComputedStyle(document.querySelector('h1')).fontFamily;
    ctx.fillStyle='#fff';
    const pixels=glyph=>{
      ctx.clearRect(0,0,64,64);ctx.fillText(glyph,2,52);
      return ctx.getImageData(0,0,64,64).data.filter((_,i)=>i%4===3);
    };
    const [a,b,c]=['股','星','图'].map(pixels);
    return [b,c].every(mask=>mask.reduce((diff,pixel,i)=>diff+Number(Math.abs(pixel-a[i])>30),0)>20);
  });
  assert.equal(differs,true,'Chinese labels painted as the same missing glyph; install a Simplified Chinese font on the runner before visual acceptance');
}

async function auditCanvas(page) {
  const result = await page.locator('#universeCanvas').evaluate(canvas=>{
    const context = canvas.getContext('2d');
    if (!context) throw Error('Canvas 2D context unavailable');
    const {data} = context.getImageData(0, 0, canvas.width, canvas.height);
    const colors = new Set();
    const length = canvas.width * canvas.height;
    const stride = Math.max(1, Math.floor(length / 20000));
    for (let i = 0; i < length; i += stride) {
      const j = i * 4;
      if (data[j+3]) colors.add((data[j]<<16) + (data[j+1]<<8) + data[j+2]);
    }
    return {pixels:length, colors:colors.size, nodes:Number(canvas.dataset.visibleNodes), level:canvas.dataset.level};
  });
  assert.ok(result.pixels > 10000 && result.colors >= 8, JSON.stringify(result));
  assert.ok(result.nodes > 0, 'No visible data nodes');
  return result;
}

async function pickSector(page) {
  const canvas = page.locator('#universeCanvas'), box = await canvas.boundingBox();
  assert.ok(box);
  // Hit test the same visible canvas as a user. Some regions deliberately contain blank space.
  const point = await canvas.evaluate(el=>{
    const b = el.getBoundingClientRect();
    for (let row=1; row<22; row++) for (let col=1; col<32; col++) {
      const x=b.left+b.width*col/32, y=b.top+b.height*row/22;
      el.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, pointerType:'mouse', clientX:x, clientY:y}));
      if (el.dataset.hoverSector && !el.dataset.hoverSymbol && document.elementFromPoint(x,y)===el) return {x:x-b.left,y:y-b.top,sector:el.dataset.hoverSector};
    }
    return null;
  });
  assert.ok(point?.sector, 'No pickable sector under the pointer');
  await canvas.click({position:{x:point.x,y:point.y}});
  await page.waitForFunction(sector => document.querySelector('#universeCanvas')?.dataset.sector === sector, point.sector);
  return point.sector;
}

async function measureMovement(page) {
  const result = await page.locator('#universeCanvas').evaluate(async el=>{
    const box=el.getBoundingClientRect(), elapsed=[];
    let previous=null;
    for(let i=0;i<30;i++){
      const now=await new Promise(r=>requestAnimationFrame(r));
      if(previous!==null)elapsed.push(now-previous);
      previous=now;
      el.dispatchEvent(new WheelEvent('wheel',{clientX:box.left+box.width*.5,clientY:box.top+box.height*.5,
        bubbles:true,cancelable:true,deltaY:i%2 ? 18 : -18}));
    }
    const sorted=elapsed.sort((a,b)=>a-b);
    return {frames:sorted.length,p50Ms:sorted[Math.floor(sorted.length*.5)],p95Ms:sorted[Math.floor(sorted.length*.95)]};
  });
  return {frames:result.frames,p50Ms:round(result.p50Ms),p95Ms:round(result.p95Ms)};
}

async function geometry(page, width) {
  const layout=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,
    canvas:document.querySelector('#universeCanvas')?.getBoundingClientRect().toJSON()}));
  assert.ok(layout.scroll<=width+2, JSON.stringify(layout));
  assert.ok(layout.canvas?.width>=180 && layout.canvas.height>=170, JSON.stringify(layout));
}

async function preview(page, name) {
  if(process.env.UNIVERSE_VISUAL_PREVIEW!=='1')return;
  const jpeg=await page.screenshot({type:'jpeg',quality:65,scale:'css'});
  const data=await page.evaluate(async encoded=>{
    const img=new Image();
    img.src='data:image/jpeg;base64,'+encoded;
    await img.decode();
    const canvas=document.createElement('canvas');
    canvas.width=Math.min(720,img.naturalWidth);
    canvas.height=Math.round(img.naturalHeight*canvas.width/img.naturalWidth);
    canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',.72).split(',')[1];
  },jpeg.toString('base64'));
  console.log('UNIVERSE_PREVIEW_IMAGE '+name+' '+data);
}

async function verifyDevice(browser, base, snap, relations, size, full, fileBacked) {
  const [width,height]=size, context=await browser.newContext({viewport:{width,height},hasTouch:width<=1194,
    deviceScaleFactor:full?2:1, locale:'zh-CN', reducedMotion:full?'no-preference':'reduce'});
  const page=await context.newPage(), errors=[];
  page.on('pageerror', e=>errors.push(e.message));
  const started=performance.now(), app=page.locator('#universe'), canvas=page.locator('#universeCanvas');
  try {
    if(fileBacked)await page.clock.setFixedTime(new Date(snap.generatedAt));
    await page.goto(new URL('universe.html',base).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>['ready','stale'].includes(document.querySelector('#universe')?.dataset.state) &&
      Number(document.querySelector('#universeCanvas')?.dataset.visibleNodes)>0,null,{timeout:30000});
    const startupMs=round(performance.now()-started);
    assert.equal(await app.getAttribute('data-date'),snap.dataThrough);
    await geometry(page,width);
    const painted=await auditCanvas(page);
    assert.equal(painted.level,'sectors');
    await page.screenshot({path:path.join(output,`overview-${width}x${height}.png`)});
    if (full) {
      await chineseGlyphs(page);
      record('distinct-rasterized-Chinese-glyphs',true);
      await preview(page,'overview');
      const fullscreen=page.locator('#universeFullscreen');
      await fullscreen.click();
      await page.waitForFunction(()=>document.querySelector('#universeFullscreen').getAttribute('aria-pressed')==='true');
      await fullscreen.click();
      await page.waitForFunction(()=>document.querySelector('#universeFullscreen').getAttribute('aria-pressed')==='false');
      await frame(page);
      const sector=await pickSector(page);
      await page.locator('[data-zoom="home"]').click(); await frame(page);
      record('actual-canvas-sector-hit',sector);
    }
    const match=relations.coMovement.find(edge=>Number.isFinite(edge.adjustedCorrelation));
    const stock=snap.stocks.find(s=>s.symbol===match?.from) || snap.stocks[0];
    const searchAt=performance.now();
    await searchStock(page,stock);
    const searchMs=round(performance.now()-searchAt);
    assert.equal(await canvas.getAttribute('data-selected'),stock.symbol);
    assert.equal(await canvas.getAttribute('data-level'),'stocks');
    assert.ok((await page.locator('#universeInspector').innerText()).includes(stock.name));
    const dossier=page.locator('#universeDossier'), href=await dossier.getAttribute('href');
    assert.equal(new URL(href,base).searchParams.get('stock'),stock.symbol);
    const related=page.locator('#universeRelated [data-related-symbol]').first();
    if(await related.count()) {
      const peer=await related.getAttribute('data-related-symbol');
      await related.click();
      await page.waitForFunction(symbol=>document.querySelector('#universe')?.dataset.selected===symbol,peer);
      await searchStock(page,stock);
      record('actual-related-company-expansion-'+width,peer);
    } else assert.match(await page.locator('#universeRelated').innerText(),/未|无|不足|待|资料|记录|缺/);
    const metrics={width,height,clock:fileBacked?'fixed_at_actual_build':'live',devicePixelRatio:full?2:1,startupMs,searchMs,painted};
    if (full) {
      await page.screenshot({path:path.join(output,'selected-research.png')});
      await preview(page,'selected');
      await canvas.scrollIntoViewIfNeeded();
      const box=await canvas.boundingBox();
      const camera=await canvas.getAttribute('data-center-x');
      await page.mouse.move(box.x+box.width*.51,box.y+box.height*.48);
      await page.mouse.down(); await page.mouse.move(box.x+box.width*.51+55,box.y+box.height*.48+15,{steps:5}); await page.mouse.up();
      await frame(page);
      assert.notEqual(await canvas.getAttribute('data-center-x'),camera,'Dragging failed to change camera center');
      const zoom=await canvas.getAttribute('data-zoom');
      await page.locator('[data-zoom="out"]').click(); await frame(page);
      assert.notEqual(await canvas.getAttribute('data-zoom'),zoom,'Zoom control did not change camera');
      const pinchBefore=Number(await canvas.getAttribute('data-zoom'));
      const cx=box.x+box.width*.5, cy=box.y+box.height*.52;
      const cdp=await context.newCDPSession(page);
      try {
        const points=gap=>[{x:cx-gap,y:cy,id:1},{x:cx+gap,y:cy,id:2}];
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(24)});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(38)});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }finally{await cdp.detach()}
      await frame(page);
      assert.ok(Number(await canvas.getAttribute('data-zoom'))>pinchBefore,'Two-finger spread must zoom in');
      metrics.wheelAnimation=await measureMovement(page);
      await showFilters(page);
      const relationsPanel=page.locator('#universeRelations');
      for(const kind of modes)assert.ok(await relationsPanel.locator('[data-kind="'+kind+'"]').count());
      const contract=relations.supplyChain.find(e=>e.evidence?.url && snap.stocks.some(s=>s.symbol===e.from));
      if(contract){
        const issuer=snap.stocks.find(s=>s.symbol===contract.from);
        await searchStock(page,issuer);
        const evidence=page.locator('#universeRelated details').filter({has:page.locator('a[href="'+contract.evidence.url+'"]')}).first();
        await evidence.locator('summary').click();
        assert.ok((await evidence.innerText()).includes(contract.evidence.publishedAt));
        assert.ok((await evidence.innerText()).includes(contract.evidence.quote));
        record('supplier-contract-evidence-preserves-issued-source-and-date',contract.id);
      }
      const stable=new Set(relations.coMovement.filter(e=>e.status==='consistent'&&Number.isFinite(e.adjustedCorrelation)).flatMap(e=>[e.from,e.to]));
      const uncertain=relations.coMovement.flatMap(e=>[e.from,e.to]).find(s=>!stable.has(s));
      if(uncertain){
        await searchStock(page,snap.stocks.find(s=>s.symbol===uncertain));
        for(const kind of modes.filter(k=>k!=='coMovement')){
          const toggle=relationsPanel.locator('input[data-kind="'+kind+'"]');
          if(await toggle.isEnabled())await toggle.uncheck();
        }
        await frame(page);
        assert.equal(await canvas.getAttribute('data-visible-edges'),'0');
        assert.equal(await page.locator('#universeRelated [data-related-symbol]').count(),0);
        assert.match(await page.locator('#universeInspector').innerText(),/原始相关样本|收益率相关系数/);
        record('insufficient-or-unstable-pairs-stay-auditable-without-implying-an-edge',uncertain);
        for(const kind of modes.filter(k=>k!=='coMovement')){
          const toggle=relationsPanel.locator('input[data-kind="'+kind+'"]');
          if(await toggle.isEnabled())await toggle.check();
        }
      }
      await searchStock(page,stock);
      const sectorSelect=page.locator('#universeSector');
      const chosen=snap.stocks.find(s=>s.industry && s.industry!==stock.industry);
      if(chosen){
        await sectorSelect.selectOption(chosen.industry);
        await frame(page);
        await searchStock(page,stock);
        assert.equal(await canvas.getAttribute('data-selected'),stock.symbol);
      }
      await page.locator('#universeDirection').selectOption('up');
      await frame(page);
      await page.locator('#universeDirection').selectOption('all');
      const sizing=page.locator('#universeSize');
      for(const value of ['amount','marketCap']){
        const option=sizing.locator('option[value="'+value+'"]');
        assert.equal(await option.count(),1);
        if(await option.isEnabled()) await sizing.selectOption(value);
      }
      await page.locator('button[data-mode="rotation"]').click();
      assert.equal(await app.getAttribute('data-mode'),'rotation');
      assert.ok((await page.locator('#universeLayers').innerText()).trim().length>4);
      await page.locator('button[data-mode="events"]').click();
      assert.equal(await app.getAttribute('data-mode'),'events');
      const layer=page.locator('#universeLayers'), eventButtons=layer.locator('[data-event-id]');
      const eventIds=await eventButtons.evaluateAll(buttons=>buttons.map(b=>b.dataset.eventId));
      const known=snap.events.find(e=>eventIds.includes(e.id));
      if(known){
        await eventButtons.nth(eventIds.indexOf(known.id)).click();
        await layer.locator('a[href="'+known.url+'"]').first().waitFor();
        assert.equal(await app.getAttribute('data-selected'),known.symbol);
        assert.ok((await layer.innerText()).includes(known.publishedDate));
        record('event-links-to-real-publisher-and-disclosing-stock',known.id);
      }
      const range=page.locator('#universeDate');
      await range.focus(); await range.press('Home'); await range.press('ArrowRight'); await frame(page);
      const replayDate=await app.getAttribute('data-date');
      assert.ok(snap.dates.includes(replayDate)&&replayDate<snap.dataThrough,'Timeline must use a real old session');
      assert.equal(await app.getAttribute('data-historical'),'true');
      assert.ok(await page.locator('#universeRadar').isDisabled());
      assert.equal(await page.locator('#universeInspector .evidence-label').count(),0);
      const events=await page.locator('[data-event-id][data-observed-date]').evaluateAll(items=>items.map(el=>el.dataset.eventId));
      for(const id of events){
        const source=snap.events.find(e=>e.id===id);
        assert.ok(source && source.publishedDate<=replayDate && Date.parse(source.observedAt)<=Date.parse(replayDate+'T23:59:59.999+08:00'), 'Future or unrecorded event appeared in historical view');
      }
      const speed=page.locator('#universeSpeed'), rates=await speed.locator('option').evaluateAll(options=>options.map(o=>o.value));
      assert.ok(rates.length>=2);
      await speed.selectOption(rates.at(-1));
      await page.locator('#universePlay').click();
      await page.waitForFunction(old=>document.querySelector('#universe').dataset.date!==old,replayDate,{timeout:6000});
      await page.locator('#universePlay').click();
      const pausedDate=await app.getAttribute('data-date');
      await page.waitForTimeout(900);
      assert.equal(await app.getAttribute('data-date'),pausedDate,'Pause must stop date progression');
      await range.focus(); await range.press('End');
      await page.locator('button[data-mode="network"]').click();
      await searchStock(page,stock);
      await dossier.click();
      if((await page.url()).includes('universe.html')){
        const opened=context.pages().find(tab=>tab!==page);
        assert.ok(opened,'Dossier link neither navigated nor opened a tab');
        await opened.locator('#researchArchive').waitFor();
        assert.ok((await opened.locator('#researchArchive').innerText()).includes(stock.symbol));
      }else{
        await page.locator('#researchArchive').waitFor();
        assert.ok((await page.locator('#researchArchive').innerText()).includes(stock.symbol));
      }
      record('filters-timeline-rotation-news-and-original-dossier',stock.symbol);
    }
    assert.deepEqual(errors,[]);
    timings.push(metrics);
    record('device-interactive-star-chart-'+width+'x'+height,true);
  } catch(error) {
    await page.screenshot({path:path.join(output,`failure-${width}x${height}.png`)}).catch(()=>{});
    console.error('UNIVERSE_BROWSER_FAILURE',JSON.stringify({width,height,url:page.url(),errors,
      app:await app.getAttribute('data-state',{timeout:1500}).catch(()=>null),
      visibleText:(await page.locator('body').innerText().catch(()=>'' )).slice(0,1000)}));
    throw error;
  } finally {await context.close()}
}

async function scalingFixture(browser,base) {
  const page=await browser.newPage({viewport:{width:1194,height:834},deviceScaleFactor:2,reducedMotion:'reduce'});
  const isolated=new URL('__universe_renderer_fixture__',base).href;
  try {
    await page.route(isolated,route=>route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta charset="UTF-8"><title>合成渲染压力测试</title><canvas style="width:960px;height:640px"></canvas>'}));
    await page.goto(isolated);
    const result=await page.evaluate(async()=>{
      const {createUniverseGraph}=await import('./universe-graph.js');
      const nodes=Array.from({length:5000},(_,i)=>({symbol:'fixture-'+i,name:'Fixture '+i,
        sectorId:'sector-'+(i%65),amount:i+1,changePct:(i%7)-3}));
      const edges=nodes.slice(0,-1).map((n,i)=>({from:n.symbol,to:nodes[i+1].symbol,kind:'coMovement',strength:.5}));
      const canvas=document.querySelector('canvas'), graph=createUniverseGraph(canvas);
      const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      try {
        const start=performance.now();
        graph.update({nodes,edges});
        await paint();
        const overview={milliseconds:performance.now()-start,nodes:Number(canvas.dataset.visibleNodes),edges:Number(canvas.dataset.visibleEdges)};
        const beforeFocus=performance.now();
        graph.focusStock(nodes[1234].symbol);await paint();
        return {synthetic:true,total:nodes.length,sectorCount:65,candidateEdges:edges.length,overview,
          focusMs:performance.now()-beforeFocus,focused:canvas.dataset.selected,focusedEdges:Number(canvas.dataset.visibleEdges)};
      } finally {graph.destroy()}
    });
    assert.ok(result.overview.nodes>0 && result.overview.nodes<result.total/2);
    assert.ok(result.overview.edges<=48 && result.focusedEdges<=48);
    assert.equal(result.focused,'fixture-1234');
    record('synthetic-only-5000-node-renderer-stress',result);
  } finally {await page.close()}
}

async function stalePublication(browser,base,snapshot,calendar){
  const next=calendar.sessions.find(date=>date>snapshot.dataThrough);
  if(!next){record('next-session-test-unavailable-calendar-end',snapshot.dataThrough);return;}
  const context=await browser.newContext(), page=await context.newPage();
  try {
    await page.clock.setFixedTime(new Date(next+'T15:40:00+08:00'));
    await page.goto(new URL('universe.html',base).href);
    await page.waitForFunction(()=>document.querySelector('#universe')?.dataset.state==='stale',null,{timeout:15000});
    assert.equal(await page.locator('#universe').getAttribute('data-date'),snapshot.dataThrough);
    assert.match(await page.locator('#universeStatus').innerText(),/历史|过期|等待|截至/);
    assert.ok(await page.locator('#universeRadar').isDisabled());
    await searchStock(page,snapshot.stocks[0]);
    assert.ok((await page.locator('#universeInspector').innerText()).includes(snapshot.stocks[0].name));
    record('next-close-exposes-stale-archive-without-advancing-price-date',next);
  }finally{await context.close()}
}

async function rejectedPublication(browser,base,tamper){
  const context=await browser.newContext(), page=await context.newPage();
  let intercepted=false;
  await page.route(/\/data\/universe\/snapshot\.json(?:\?|$)/,async route=>{
    intercepted=true;
    if(!tamper){await route.fulfill({status:503,body:'temporarily unavailable'});return;}
    const source=await route.fetch(), data=await source.json();
    data.stocks[0].name='被篡改的名称';
    await route.fulfill({json:data});
  });
  try {
    await page.goto(new URL('universe.html',base).href);
    await page.waitForFunction(()=>document.querySelector('#universe')?.dataset.state==='error',null,{timeout:12000});
    assert.ok(intercepted);
    assert.ok(await page.locator('#universeError').isVisible());
    assert.ok(!(await page.locator('body').innerText()).includes('被篡改的名称'));
    record(tamper?'mismatched-hash-blocked':'missing-data-blocked',true);
  } finally {await context.close()}
}

await mkdir(output,{recursive:true});
let server=null, browser=null;
try {
  let base=process.env.UNIVERSE_BASE_URL;
  if(!base){const local=await localServer();server=local.server;base=local.base}
  base=new URL(base.endsWith('/')?base:base+'/').href;
  const [snap,relations]=await Promise.all(['snapshot','relations'].map(async name=>{
    const response=await fetch(new URL('data/universe/'+name+'.json',base),{cache:'no-store',signal:AbortSignal.timeout(30000)});
    assert.ok(response.ok,name+' HTTP '+response.status);return response.json();
  }));
  auditPublished(snap,relations);
  if(server)await auditSources(snap);
  browser=await chromium.launch(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{});
  for (const [size,full] of [[[1194,834],true],[[1024,768],false],[[1440,900],false],[[390,844],false]]) {
    await verifyDevice(browser,base,snap,relations,size,full,Boolean(server));
  }
  await scalingFixture(browser,base);
  const calendarReply=await fetch(new URL('data/calendar.json',base),{cache:'no-store',signal:AbortSignal.timeout(30000)});
  assert.ok(calendarReply.ok);
  await stalePublication(browser,base,snap,await calendarReply.json());
  await rejectedPublication(browser,base,false);
  await rejectedPublication(browser,base,true);
  console.log('UNIVERSE_BROWSER_RESULTS='+JSON.stringify({base,through:snap.dataThrough,cases,timings,
    measurement:'Headless Chromium in runner, viewport sizes in CSS pixels. First paint includes loading and browser automation. Frame intervals sample 30 wheel gestures.'}));
} finally {
  if(browser)await browser.close();
  if(server)await new Promise(resolve=>server.close(resolve));
}
