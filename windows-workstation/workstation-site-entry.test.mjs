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
      page.goto(width === 810 ? url + '#sim-account' : url, {waitUntil:'domcontentloaded'}),
    ]);
    const s = await reply.json();
    assert.match(reply.headers()['cache-control'], /no-store/);
    assert.ok(s && Array.isArray(s.positions));
    await page.waitForFunction(value => document.querySelector('#account-equity')?.textContent === value, fmt(s.equityCents));
    if (width === 390) await page.locator('#account-holdings-label').click();
    assert.ok(await page.locator('#account-details').evaluate(el => el.open));
    assert.equal(await page.locator('#account-cash').innerText(), fmt(s.cashCents));
    assert.equal(await page.locator('#account-positions tbody tr').count(), s.positions.length);
    assert.ok((await page.locator('#account-title').boundingBox()).y < 200);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(!('checks' in s) && s.positions.every(p => !('displayedDepth' in p)));
  }
  await page.route('**/workstation/paper-account', route => route.fulfill({status:503,body:''}));
  await page.locator('#account-refresh').click();
  await page.getByText('暂时无法读取账户，请刷新重试').waitFor();
  assert.equal(await page.locator('#account-equity').innerText(),'—');
  await page.unroute('**/workstation/paper-account');
  console.log('Local and tablet HTTPS account pages passed, including failure handling.');

  const pub = await ctx.newPage();
  if (!args.has('--published')) {
    for (const [path, file, type] of [['','index.html','text/html'],['market-home.js','market-home.js','application/javascript'],['market-home.css','market-home.css','text/css']]) {
      await pub.route(url => url.origin + url.pathname === publicSite + path, async route => {
        const body = await readFile(new URL('./public-entry/' + file, import.meta.url));
        await route.fulfill({body,contentType:type+'; charset=utf-8'});
      });
    }
  }
  const privateRequests = [];
  pub.on('request', r => { if (r.url().includes('/workstation/') || r.url().includes('.ts.net/')) privateRequests.push(r.url()); });
  await pub.goto(publicSite + '?release=trade-home', {waitUntil:'domcontentloaded'});
  await pub.getByRole('heading',{name:'今日交易计划', exact:true}).waitFor({timeout:10000});
  await pub.waitForFunction(() => /^\d{4}-\d{2}-\d{2}$/.test(document.querySelector('#public-date').textContent));
  assert.ok((await pub.locator('#market-home-title').boundingBox()).y < 290);
  assert.ok(await pub.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await pub.locator('#open-desk').click();
  assert.ok(await pub.locator('#connect-desk').evaluate(el => el.open));
  await pub.goto(publicSite + '?stock=600000.SS#dossier', {waitUntil:'domcontentloaded'});
  await pub.locator('#market-home').waitFor({state:'hidden'});
  assert.equal(await pub.locator('[data-page=dossier]').count(), 1);
  assert.deepEqual(privateRequests, []);
  await pub.goto(publicSite+'?release=trade-home#connect='+encodeURIComponent(tablet),{waitUntil:'domcontentloaded'});
  await pub.locator('#desk-address').waitFor();
  assert.equal(await pub.locator('#desk-address').inputValue(),new URL(tablet).origin);
  await pub.locator('#connect-form button').click();
  await pub.waitForURL(tablet+'#sim-account');
  await pub.locator('#account-title').waitFor();
  await pub.goto(publicSite+'?release=trade-home',{waitUntil:'domcontentloaded'});
  await pub.waitForFunction(target => document.querySelector('#open-desk')?.href === target, tablet+'#sim-account');
  console.log('Public market date, first screen, research bookmark and device-only account link passed.');
} finally {
  await browser.close();
}
