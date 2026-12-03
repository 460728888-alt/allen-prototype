// Requires Playwright and an installed Chromium. All records below are isolated
// synthetic acceptance-test inputs; no user database or external feed is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {startLocalServer} from './local-server.mjs';
import {refreshPersonalFollowup} from './refresh-local.mjs';
import {createPersonalStore} from '../personal-store.js';

const projectDir=fileURLToPath(new URL('..',import.meta.url));
const output=path.join(projectDir,'test-results','local-workstation');
const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'allen-local-browser-'));
const seedStorage={raw:null,getItem(){return this.raw},setItem(key,value){this.raw=value}};
const seed=createPersonalStore({storage:seedStorage});seed.addWatch('000001.SZ');
let browser,app;
const results=[];
try{
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
 app=await startLocalServer({projectDir,dataDir,port:0,env:{}});
 fs.mkdirSync(output,{recursive:true});
 async function open({seedBrowser=false}={}){
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
  if(seedBrowser)await context.addInitScript(raw=>localStorage.setItem('allen.personal.v1',raw),seedStorage.raw);
  const page=await context.newPage(),errors=[],external=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{const url=new URL(request.url());if(/^https?:$/.test(url.protocol)&&url.origin!==app.url)external.push(request.url())});
  await page.goto(app.url,{waitUntil:'networkidle'});
  await page.locator('#searchInput').waitFor();
  await page.locator('#localConnection').waitFor();
  assert.match(await page.locator('#localConnection').innerText(),/电脑记录已连接/);
  return {context,page,errors,external};
 }
 for(const failure of ['http-503','network-timeout']){
  const context=await browser.newContext({viewport:{width:1194,height:834}});
  try{
   await context.addInitScript(raw=>{globalThis.__initialLocalMode=sessionStorage.getItem('allen.local-workstation.v1');localStorage.setItem('allen.personal.v1',raw)},seedStorage.raw);
   const page=await context.newPage(),errors=[],external=[],writes=[];
   page.on('pageerror',error=>errors.push(error.message));
   page.on('request',request=>{
    const url=new URL(request.url());
    if(/^https?:$/.test(url.protocol)&&url.origin!==app.url)external.push(request.url());
    if(url.pathname.startsWith('/api/local/')&&request.method()==='POST')writes.push(request.url());
   });
   await page.route('**/api/local/**',route=>failure==='http-503'?route.fulfill({status:503,json:{error:'Synthetic first-visit API outage'}}):route.abort('timedout'));
   await page.goto(app.url,{waitUntil:'networkidle'});
   await page.locator('#searchInput').waitFor();
   assert.equal(await page.locator('meta[name="allen-storage-mode"]').getAttribute('content'),'local');
   await page.locator('#localConnection').waitFor();
   assert.match(await page.locator('#localConnection').innerText(),/电脑记录连接中断/);
   assert.equal(await page.evaluate(()=>globalThis.__initialLocalMode),null,'The test must start without a remembered local mode');
   assert.equal(await page.evaluate(()=>sessionStorage.getItem('allen.local-workstation.v1')),'local');
   await page.locator('nav [data-page="library"]').click();
   assert.match(await page.locator('#app').innerText(),/本地记录暂不可读/);
   assert.equal(await page.locator('#holdingForm').count(),0,'An unavailable local database must not expose a browser-backed saving form');
   assert.equal(await page.evaluate(()=>localStorage.getItem('allen.personal.v1')),seedStorage.raw);
   assert.deepEqual(writes,[]);assert.deepEqual(app.db.read().data.watchlist,[]);
   await page.unroute('**/api/local/**');
   await page.locator('#localConnection [data-local-sync]').click();
   await page.locator('#holdingForm').waitFor();
   assert.match(await page.locator('#localConnection').innerText(),/电脑记录已连接/);
   assert.equal(await page.evaluate(()=>localStorage.getItem('allen.personal.v1')),seedStorage.raw);
   assert.deepEqual(app.db.read().data.watchlist,[]);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
   results.push({case:'first-local-visit-'+failure+'-never-uses-browser-storage',passed:true});
  }finally{await context.close()}
 }
 const first=await open({seedBrowser:true}),page=first.page;
 assert.deepEqual(app.db.read().data.watchlist,[],'Existing browser data must not be imported on connection');
 const browserBefore=await page.evaluate(()=>localStorage.getItem('allen.personal.v1'));
 await page.locator('nav [data-page="library"]').click();
 await page.locator('#holdingForm [name="symbol"]').fill('600036.SS');
 await page.locator('#holdingForm [name="quantity"]').fill('100');
 await page.locator('#holdingForm [name="cost"]').fill('10');
 await page.locator('#holdingForm button[type="submit"]').click();
 await page.locator('[data-remove-holding="600036.SS"]').waitFor();
 assert.equal(app.db.read().data.portfolio[0].cost,10);
 assert.equal(await page.evaluate(()=>localStorage.getItem('allen.personal.v1')),browserBefore);
 results.push({case:'local-save-no-browser-upload',passed:true});

 await page.locator('#holdingForm [name="symbol"]').fill('000001.SZ');
 await page.locator('#holdingForm [name="quantity"]').fill('321');
 await page.locator('#holdingForm [name="cost"]').fill('21.5');
 await page.locator('#localConnection [data-local-sync]').click();
 await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('已保留尚未提交的输入'));
 assert.equal(await page.locator('#holdingForm [name="quantity"]').inputValue(),'321');
 assert.equal(await page.locator('#holdingForm [name="cost"]').inputValue(),'21.5');
 results.push({case:'manual-sync-preserves-draft',passed:true});

 const second=await open();
 await second.page.locator('nav [data-page="library"]').click();
 await second.page.locator('[data-remove-holding="600036.SS"]').waitFor();
 assert.match(await second.page.locator('.event').filter({has:second.page.locator('[data-remove-holding="600036.SS"]')}).innerText(),/成本 10\.00/);
 assert.equal(await second.page.evaluate(()=>localStorage.getItem('allen.personal.v1')),null);
 results.push({case:'fresh-browser-sees-computer-records',passed:true});

 await page.locator('nav [data-page="local"]').click();
 await page.locator('[data-local-import-browser]').click();
 await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('已有记录已合并到电脑'));
 assert.deepEqual(app.db.read().data.watchlist,['000001.SZ']);
 assert.equal(await page.evaluate(()=>localStorage.getItem('allen.personal.v1')),browserBefore);
 await refreshPersonalFollowup({dataDir,dataFolder:path.join(projectDir,'data')});
 await page.locator('#localConnection [data-local-sync]').click();
 await page.locator('[data-local-symbol="000001.SZ"]').waitFor();
 await page.locator('[data-local-backup]').click();
 await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('电脑记录已创建备份'));
 assert.equal(app.db.backupStatus().latestKind,'manual');
 results.push({case:'explicit-merge-followup-and-backup',passed:true});

 for(const [width,height] of [[1440,1000],[1194,834],[390,844]]){
  await page.setViewportSize({width,height});
  const dimensions=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(dimensions.scroll<=dimensions.width+2,JSON.stringify(dimensions));
  await page.screenshot({path:path.join(output,`workspace-${width}.png`),fullPage:true});
  results.push({case:`workspace-width-${width}`,passed:true});
 }

 await page.route('**/api/local/**',route=>route.abort('connectionrefused'));
 await page.locator('#localConnection [data-local-sync]').click();
 await page.waitForFunction(()=>document.querySelector('#localConnection').textContent.includes('电脑记录连接中断'));
 await page.locator('nav [data-page="library"]').click();
 await page.locator('[data-remove-holding="600036.SS"]').waitFor();
 const downloadPromise=page.waitForEvent('download');await page.locator('#exportBackup').click();
 const download=await downloadPromise;assert.match(download.suggestedFilename(),/^Allen-backup-/);
 await page.locator('#holdingForm [name="symbol"]').fill('600036.SS');
 await page.locator('#holdingForm [name="quantity"]').fill('100');
 await page.locator('#holdingForm [name="cost"]').fill('99');
 await page.locator('#holdingForm button[type="submit"]').click();
 await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('保存失败'));
 assert.equal(app.db.read().data.portfolio[0].cost,10);
 assert.equal(await page.evaluate(()=>localStorage.getItem('allen.personal.v1')),browserBefore);
 assert.equal(await page.locator('#holdingForm [name="cost"]').inputValue(),'99');
 await page.unroute('**/api/local/**');
 await page.locator('#localConnection [data-local-sync]').click();
 await page.waitForFunction(()=>document.querySelector('#localConnection').textContent.includes('电脑记录已连接'));
 results.push({case:'offline-cache-export-no-split-storage',passed:true});
 assert.deepEqual(first.errors,[]);assert.deepEqual(second.errors,[]);
 assert.deepEqual(first.external,[]);assert.deepEqual(second.external,[]);
 results.push({case:'local-mode-has-no-external-browser-feed-requests',passed:true});
 console.log('LOCAL_BROWSER_RESULTS '+JSON.stringify(results));
}finally{
 if(browser)await browser.close();if(app)await app.close();
 if(results.length)fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(results,null,2));
 fs.rmSync(dataDir,{recursive:true,force:true});
}
