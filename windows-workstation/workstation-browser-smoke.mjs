import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from './allen-prototype/allen-prototype-main/node_modules/playwright-core/index.mjs';

const edge = process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({ executablePath: edge, headless: true });
const origin = 'http://127.0.0.1:8765';

try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  assert.equal((await page.goto(origin)).status(), 200);
  await page.locator('#decision[data-state]:not([data-state=loading])').waitFor();
  await page.getByRole('link',{name:'研究台'}).click();
  await page.getByRole('link',{name:'交易依据与观察名单'}).click();
  await page.getByRole('heading',{name:'盘前观察名单'}).waitFor();
  await page.getByText('查看次日开盘回测与到期结果').click();
  await page.locator('#watch-performance').getByText(/按当前股票池回放/).waitFor();
  const phone=await browser.newPage({viewport:{width:390,height:844}});
  const liveView=await (await page.request.get(origin+'/workstation/watch-plan')).json();
  // An isolated DOM fixture exercises a populated watchlist while the live batch is empty or pending.
  const candidate={name:'测试标的',symbol:'600036.SS',breakout:41.1,maxAsk:41.6,invalidation:39.9};
  const plan={origin:liveView.origin,entry:liveView.entry,due:liveView.entry,sealedAt:liveView.origin+'T17:00:00+08:00',picks:[candidate]};
  await phone.route('**/workstation/watch-plan',r=>r.fulfill({json:{...liveView,state:'sealed',plan}}));
  await phone.goto(origin+'/trade-details.html');
  await phone.locator('#watch-rows').getByText('测试标的 · 600036.SS').waitFor();
  await phone.locator('#watch-rows').getByText(/41.10–41.60.*39.90/).waitFor();
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await phone.close();
  await page.getByRole('link', { name: '我的股票池' }).click();
  await page.getByRole('button', { name: '导出个人备份' }).waitFor();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出个人备份' }).click();
  const backup = await download;
  assert.match(backup.suggestedFilename(), /^Allen-backup-.*\.json$/);
  await page.locator('#importBackup').setInputFiles({
    name: backup.suggestedFilename(),
    mimeType: 'application/json',
    buffer: await readFile(await backup.path()),
  });
  await page.getByText('备份已合并，原始条件没有覆盖。').waitFor();
  console.log('Homepage, research library and backup export/import passed.');

  await page.getByRole('link', { name: 'A股星图' }).click();
  await page.waitForURL('**/universe.html');
  assert.match(await page.title(), /星图/);
  assert.equal((await page.request.get(origin + '/data/universe/manifest.json')).ok(), true);
  await page.waitForFunction(()=>Number(document.querySelector('#universeCanvas')?.dataset.visibleNodes)>0);
  assert.equal(await page.locator('.breadth-panel .sample-size').count(),1);
  console.log('A-share universe page and manifest passed.');

  const tablet=await browser.newPage({viewport:{width:820,height:1180},hasTouch:true});
  await tablet.goto(origin+'/local-health.html#model-accuracy');
  const card=tablet.locator('#model-accuracy');
  await card.getByRole('rowheader',{name:'相似盘面 · 按个股分组'}).waitFor();
  await card.getByRole('rowheader',{name:'市场宽度路径 · 固定组合'}).waitFor();
  const earlyTable=card.getByRole('table',{name:'2009–2011 年独立历史复核'});
  assert.equal(await earlyTable.locator('tbody tr').count(),3);
  assert.equal(await card.getByRole('table',{name:'股指期货价差的新增测试期'}).locator('tbody tr').count(),2);
  const rankChallenge=card.getByRole('table',{name:'新增测试期的五日方向命中率'});
  assert.equal(await rankChallenge.locator('tbody tr').count(),4);
  await rankChallenge.getByText(/分组学习排序.*2002/).waitFor();
  await rankChallenge.getByText(/市场方向投票.*2006/).waitFor();
  const recentTable=card.getByRole('table',{name:'近期新增日期 · 两个模型逐股对照'});
  assert.equal(await recentTable.locator('tbody tr').count(),2);
  await recentTable.getByText('2025-11-03 至 2025-12-12').waitFor();
  await card.getByText(/同一天配对一只后来上涨的股票/).waitFor();
  assert.ok(await card.getByRole('table',{name:'新增历史短窗'}).isVisible());
  assert.ok(await tablet.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await tablet.close();
  console.log('Tablet study comparison and independent historical windows passed.');

  await page.goto(origin + '/local-model.html');
  const mobile = await browser.newPage({viewport:{width:390,height:844}});
  mobile.on('pageerror', error => errors.push(error.message));
  await mobile.goto(origin + '/local-model.html');
  const busy = [];
  for (const view of [page,mobile]) view.on('response', r => {
    if (r.url().includes('/workstation/chronos?') && r.status() === 429) busy.push(r.headers()['retry-after']);
  });
  const market = await (await page.request.get(origin + '/data/market.json')).json();
  const eligible = market.stocks.filter(stock => stock.data?.state === 'ok' && stock.source?.closingCheck?.state === 'match');
  assert.ok(eligible.length >= 2,'Two checked stocks are required for the concurrency test');
  const [first,second] = eligible.map(stock => stock.symbol);
  await page.getByRole('textbox', { name: '股票代码' }).fill(first);
  await mobile.getByRole('textbox', { name: '股票代码' }).fill(second);
  await Promise.all([page,mobile].map(view => view.getByRole('button', { name: '运行模型' }).click()));
  await Promise.all([page,mobile].map(view => view.waitForFunction(() => document.querySelectorAll('#result li').length === 3, null, { timeout: 250000 })));
  assert.ok(busy.length > 0 && busy.every(seconds => seconds === '3'));
  for (const [view,symbol] of [[page,first],[mobile,second]]) {
    const label = await view.locator('#status').innerText();
    assert.ok(label.startsWith(symbol + ' · '));
    assert.match(label,/chronos-bolt-tiny/);
    assert.match(await view.locator('#stockRank').innerText(),/个股相对强弱排名.*目标收盘/);
    await view.getByText('各实验模型的方向判断',{exact:true}).click();
    assert.match(await view.locator('#treeStudy').innerText(),/LightGBM 方向模型判断/);
    assert.match(await view.locator('#breadthStudy').innerText(),/实验模型判断(上涨|下跌)/);
    assert.match(await view.locator('#crossStudy').innerText(),/跨市场组合实验判断(上涨|下跌)/);
    assert.match(await view.locator('#crossStudy').innerText(),/再加个股两融后判断(上涨|下跌)/);
    assert.match(await view.locator('#crossStudy').innerText(),/滚动校准判断(上涨|下跌)/);
    for (const label of ['联动分组','指数盘面','双周期在线','时序神经网络','宏观市场状态','收益分布','境内 ETF 强弱','按方向命中选权重','统一市场敞口（研究候选）','财报校准','相似盘面分组','市场宽度路径','股指期货价差','个股相对强弱','指数长期趋势','分组学习排序','市场方向投票']) {
      assert.match(await view.locator('#crossStudy').innerText(),new RegExp(label+'判断(上涨|下跌)'));
    }
    assert.equal(await view.locator('#study').isVisible(),true);
  }
  assert.deepEqual(errors, []);
  console.log('Two simultaneous browser sessions each completed a real offline Chronos forecast after automatic retry.');
} finally {
  await browser.close();
}
