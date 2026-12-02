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
  await page.locator('#searchInput').waitFor();
  await page.getByRole('button', { name: '股票池与跟踪' }).click();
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
  console.log('A-share universe page and manifest passed.');

  await page.goto(origin + '/local-model.html');
  await page.getByRole('textbox', { name: '股票代码' }).fill('600036.SS');
  await page.getByRole('button', { name: '运行模型' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#result li').length === 3, null, { timeout: 60000 });
  assert.match(await page.locator('#status').innerText(), /600036\.SS.*chronos-bolt-tiny/);
  assert.deepEqual(errors, []);
  console.log('Chronos page and actual offline inference passed.');
} finally {
  await browser.close();
}
