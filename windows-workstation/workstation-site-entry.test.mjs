import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from './allen-prototype/allen-prototype-main/node_modules/playwright-core/index.mjs';

const edge = process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({executablePath: edge, headless: true});
const publicSite = 'https://460728888-alt.github.io/allen-prototype/';
const local = 'http://127.0.0.1:8765/';
const access = JSON.parse(await readFile(new URL('./workstation-private/tailscale-access.json', import.meta.url), 'utf8'));
const tablet = 'https://' + access.host + '/';
const fmt = n => n === null ? '—' : (n / 100).toLocaleString('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const args = new Set(process.argv.slice(2));
const ctx = await browser.newContext({viewport:{width:810,height:1080}, hasTouch:true});
try {
  const page = await ctx.newPage();
  for (const [url, width] of [[local,390],[tablet,810]]) {
    await page.setViewportSize({width, height: 1000});
    const [reply] = await Promise.all([
      page.waitForResponse(r => r.url() === url + 'workstation/paper-account'),
      page.goto(url, {waitUntil:'domcontentloaded'}),
    ]);
    const s = await reply.json();
    assert.match(reply.headers()['cache-control'], /no-store/);
    assert.ok(s && Array.isArray(s.positions));
    await page.waitForFunction(value => document.querySelector('#account-equity')?.textContent === value, fmt(s.equityCents));
    assert.ok(await page.locator('#account-holdings-label').isVisible());
    assert.equal(await page.locator('#account-cash').textContent(), fmt(s.cashCents));
    assert.equal(await page.locator('#account-positions tbody tr').count(), s.positions.length);
    assert.ok((await page.locator('#account-title').boundingBox()).y < 390);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(!('checks' in s) && s.positions.every(p => !('displayedDepth' in p)));
  }
  await page.route('**/workstation/paper-account', route => route.fulfill({status:503,body:''}));
  await page.getByText('账户明细',{exact:true}).click();
  await page.locator('#account-refresh').click();
  await page.getByText('暂时无法读取账户，请刷新重试').waitFor();
  assert.equal(await page.locator('#account-equity').innerText(),'—');
  await page.unroute('**/workstation/paper-account');
  console.log('Local and tablet HTTPS account pages passed, including failure handling.');

  const pub = await ctx.newPage();
  if (!args.has('--published')) {
    const paths = {'':'public-entry/index.html'};
    for (const name of ['research.html','public-plan.js','market-home.js','market-home.css','paper-quotes.js','paper-demo.json']) paths[name]='public-entry/'+name;
    for (const name of ['paper-account.js','simple-home.css']) paths[name]='allen-prototype/allen-prototype-main/'+name;
    for (const [path,file] of Object.entries(paths)) {
      const type = file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':file.endsWith('.json')?'application/json':'text/css';
      await pub.route(url => url.origin + url.pathname === publicSite + path, async route => {
        const body = await readFile(new URL('./' + file, import.meta.url));
        await route.fulfill({body,contentType:type+'; charset=utf-8'});
      });
    }
  }
  const privateRequests = [];
  pub.on('request', r => { if (r.url().includes('/workstation/') || r.url().includes('.ts.net/')) privateRequests.push(r.url()); });
  await pub.goto(publicSite + '?release=paper-live', {waitUntil:'domcontentloaded'});
  await pub.locator('#decision:not([data-state=loading])').waitFor();
  assert.equal(await pub.locator('main > section').count(),2);
  assert.equal(await pub.locator('#app, #connect-form').count(),0);
  assert.ok(await pub.getByRole('link',{name:'研究台'}).isVisible());
  const feed = args.has('--published')
    ? await (await pub.request.get(publicSite+'paper-demo.json?test='+Date.now())).json()
    : JSON.parse(await readFile(new URL('./public-entry/paper-demo.json', import.meta.url),'utf8'));
  assert.equal(feed.kind, 'allen-paper-demo-v1');
  await pub.locator('#account-holdings-label').waitFor();
  assert.equal(await pub.locator('#account-cash').textContent(),fmt(feed.cashCents));
  if (args.has('--live-quotes') && feed.state==='running' && feed.positions.length) {
    const requests = feed.positions.map(p => {
      const raw = (p.symbol.endsWith('.SS')?'sh':'sz')+p.symbol.slice(0,6);
      return pub.waitForResponse(r=>r.url().startsWith('https://proxy.finance.qq.com/') && r.url().includes(raw),{timeout:45000})
        .then(async r => {
          const q=(await r.json()).data[raw].qt[raw];
          assert.equal(q[2],p.symbol.slice(0,6));
          return {code:q[2],cents:Math.round(Number(q[3])*100),time:q[30].slice(8).match(/../g).join(':'),shares:p.shares};
        });
    });
    const ticks=await Promise.all(requests);
    await pub.waitForFunction(wanted => wanted.every(q => Array.from(document.querySelectorAll('#account-positions tbody tr')).some(row =>
      row.cells[0].textContent.includes(q.code) && row.cells[3].textContent === (q.cents/100).toFixed(2)+q.time)),ticks,{timeout:12000});
    assert.equal(await pub.locator('#account-equity').innerText(),fmt(feed.cashCents+ticks.reduce((sum,q)=>sum+q.cents*q.shares,0)));
    console.log('Verified provider quote time, price and marked equity after an automatic refresh.');
  }
  for (const width of [810,390]) {
    await pub.setViewportSize({width,height:844});
    for (const pos of feed.positions) {
      const row = pub.locator('#account-positions tbody tr').filter({hasText:pos.name});
      assert.equal(await row.locator('td').nth(1).innerText(),String(pos.shares));
      const rect = await row.boundingBox();
      assert.ok(rect && rect.y+rect.height<=844, 'Open the homepage and see each holding without scrolling');
    }
    assert.ok(await pub.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await pub.getByRole('link',{name:'研究台'}).click();
  await pub.waitForURL('**/research.html');
  await pub.locator('#open-desk').click();
  assert.ok(await pub.locator('#connect-desk').evaluate(el => el.open));
  await pub.goto(publicSite + '?stock=600000.SS#dossier', {waitUntil:'domcontentloaded'});
  await pub.waitForURL('**/research.html?stock=600000.SS#dossier');
  assert.equal(await pub.locator('[data-page=dossier]').count(), 1);
  assert.deepEqual(privateRequests, []);
  await pub.goto(publicSite+'?release=trade-home#connect='+encodeURIComponent(tablet),{waitUntil:'domcontentloaded'});
  await pub.locator('#desk-address').waitFor();
  assert.equal(await pub.locator('#desk-address').inputValue(),new URL(tablet).origin);
  await pub.locator('#connect-form button').click();
  await pub.waitForURL(tablet+'#sim-account');
  await pub.locator('#account-title').waitFor();
  await pub.goto(publicSite+'research.html',{waitUntil:'domcontentloaded'});
  await pub.waitForFunction(target => document.querySelector('#open-desk')?.href === target, tablet+'#sim-account');
  console.log('Public market date, first screen, research bookmark and device-only account link passed.');
} finally {
  await browser.close();
}
