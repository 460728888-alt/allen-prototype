import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {assertCandle,inspectCandle} from './chart-browser-assertions.mjs';
import {timeAt} from '../intraday-engine.js';

const root=process.cwd();
const type={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json'};
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1'),pathname=decodeURIComponent(url.pathname);
 const file=path.resolve(root,'.'+pathname);
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!type[path.extname(file)]){res.writeHead(404).end();return}
 res.writeHead(200,{'Content-Type':type[path.extname(file)]+'; charset=utf-8'});fs.createReadStream(file).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch();
const evidence=[];
const stamp=(date,m)=>date.replaceAll('-','')+String(Math.floor(m/60)).padStart(2,'0')+String(m%60).padStart(2,'0');
const testDate='2026-12-01', now=timeAt(testDate,601)+5000;
function mockRows(last,date=testDate){
 return Array.from({length:last-570},(_,i)=>[stamp(date,571+i),10,10.01,10.03,9.98,1000]);
}
async function assertMinutePlot(page, selector, count, {forecast=false}={}){
 const plot=page.locator(selector+' [data-candle-inspector]');
 const values=await plot.evaluate(node=>{
  const points=[...node.querySelectorAll('[data-candle-point]')].map(el=>({
   x:Number(el.dataset.x),volume:Number(el.dataset.volume)
  }));
  const volumes=[...node.querySelectorAll('[data-volume-bar]')].map(el=>({
   center:Number(el.getAttribute('x'))+Number(el.getAttribute('width'))/2,
   height:Number(el.getAttribute('height'))
  }));
  const band=node.querySelector('[data-forecast-band]');
  return {points,volumes,forecastStart:band?Number(band.getAttribute('x')):null};
 });
 assert.equal(values.points.length,count);
 assert.equal(values.volumes.length,count);
 for(const [i,point] of values.points.entries()){
  assert.ok(point.volume>0,'bars only show measured volume');
  assert.ok(Math.abs(values.volumes[i].center-point.x)<0.1,'volume and candles share an x-coordinate');
  assert.ok(values.volumes[i].height>0);
 }
 if(forecast)assert.ok(values.forecastStart>values.points.at(-1).x,'forecast starts after the last observed candle');
 else assert.equal(values.forecastStart,null);
}

try{
 for(const [width,height]of [[1194,834],[390,844],[1440,900]]){
  const touch=width<=1194;
  const page=await browser.newPage({viewport:{width,height},hasTouch:touch});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let responseMode='ok', lastMinute=601, sourceDate=testDate;
  await page.clock.install({time:new Date(now)});
  await page.route('https://proxy.finance.qq.com/**',r=>{
   if(responseMode==='network_failed')return r.abort('failed');
   const param=new URL(r.request().url()).searchParams.get('param');
   const symbol=responseMode==='wrong_code'?'sz000001':param.split(',')[0];
   const rows=responseMode==='empty'?[]:mockRows(responseMode==='regression'?lastMinute-1:lastMinute,sourceDate);
   if(responseMode==='truncated')rows.shift();
   const data={[symbol]:{m1:rows}};
   return r.fulfill({status:200,json:{code:0,data},headers:{'Access-Control-Allow-Origin':'*'}});
  });
  await page.goto(base+'/intraday-replay.html');
  await page.locator('#liveStart').click();
  await page.locator('#liveTime').filter({hasText:/10:01/}).waitFor();await page.locator('#liveConditions').filter({hasText:/上方观察价.*下方复核价/s}).waitFor();
  await assertMinutePlot(page,'#liveChart',31);
  const selected=await inspectCandle(page,'#liveChart',20,{touch});
  assert.equal(selected,testDate+' 09:51');
  const liveFigure=page.locator('#liveChart [data-candle-inspector]');
  assert.equal(await liveFigure.locator('[data-candle-point]').nth(20).getAttribute('data-volume'),'100000');
  const beforePoll=await liveFigure.elementHandle();
  await Promise.all([page.waitForResponse('https://proxy.finance.qq.com/**'),page.clock.runFor(5000)]);
  assert.equal(await beforePoll.evaluate(node=>node.isConnected),true,'identical quote polls preserve the viewport');
  await assertCandle(page,'#liveChart',selected);
  lastMinute=602;
  await page.clock.runFor(62000);
  await page.locator('#liveTime').filter({hasText:/10:02/}).waitFor();
  await assertCandle(page,'#liveChart',selected);
  await assertMinutePlot(page,'#liveChart',32);
  assert.equal(await inspectCandle(page,'#liveChart',0,{axis:true,touch}),testDate+' 09:31');
  responseMode='empty';
  await page.clock.runFor(5000);
  await page.locator('#liveMessage').filter({hasText:/未取得可用/}).waitFor();
  assert.match(await page.locator('#liveTime').innerText(),/10:02/);
  assert.ok(await page.locator('#liveChart svg').count());
  assert.doesNotMatch(await page.locator('#liveConditions').innerText(),/上方观察价|下方复核价/);
  responseMode='regression';
  await page.clock.runFor(5000);
  await page.locator('#liveMessage').filter({hasText:/行情时间倒退/}).waitFor();
  assert.match(await page.locator('#liveTime').innerText(),/10:02/);
  assert.doesNotMatch(await page.locator('#liveConditions').innerText(),/上方观察价|下方复核价/);
  responseMode='ok';
  await page.clock.runFor(5000);
  await page.locator('#liveConditions').filter({hasText:/上方观察价.*下方复核价/s}).waitFor();
  lastMinute=603;responseMode='truncated';
  await page.clock.runFor(60000);
  await page.locator('#liveTime').filter({hasText:/10:03/}).waitFor();
  const gone=page.locator('#liveChart [data-candle-date]');
  assert.equal(await gone.isVisible(),false);
  await assertMinutePlot(page,'#liveChart',32);
  assert.equal(await liveFigure.locator('[data-candle-point]').first().getAttribute('data-date-label'),testDate+' 09:32');
  responseMode='network_failed';
  await page.clock.runFor(5000);
  await page.locator('#liveMessage').filter({hasText:/请求失败/}).waitFor();
  assert.doesNotMatch(await page.locator('#liveConditions').innerText(),/上方观察价|下方复核价/);
  responseMode='wrong_code';
  await Promise.all([page.waitForResponse('https://proxy.finance.qq.com/**'),page.clock.runFor(5000)]);
  await page.locator('#liveMessage').filter({hasText:/请求失败/}).waitFor();

  assert.equal(await inspectCandle(page,'#liveChart',-1,{touch}),testDate+' 10:03');
  responseMode='ok';sourceDate='2026-12-02';
  await page.clock.setSystemTime(new Date(timeAt(sourceDate,lastMinute)+5000));
  await page.clock.runFor(5000);
  await page.locator('#liveTime').filter({hasText:/2026-12-02 10:03/}).waitFor();
  assert.equal(await gone.isVisible(),false);
  await assertMinutePlot(page,'#liveChart',33);
  assert.equal(await liveFigure.locator('[data-candle-point]').first().getAttribute('data-date-label'),sourceDate+' 09:31');

  let releaseCalendar;
  const pendingCalendar=new Promise(resolve=>{releaseCalendar=resolve});
  await page.route('**/data/calendar.json',async route=>{
   await pendingCalendar;
   await route.continue();
  },{times:1});
  await page.locator('#liveStop').click();
  await page.locator('#liveCode').fill('000002');
  responseMode='ok';
  await page.locator('#liveStart').click();
  try{
   await page.locator('#liveMessage').filter({hasText:/正在读取 000002/}).waitFor();
   assert.equal(await page.locator('#liveChart svg').count(),0);
   assert.match(await page.locator('#liveTime').innerText(),/000002.*待取得/);
  }finally{releaseCalendar()}
  await page.locator('#liveTime').filter({hasText:/000002.*10:03/}).waitFor();
  await page.locator('#replayTab').click();await page.locator('#replayStep').waitFor();
  assert.match(await page.locator('h1:visible').innerText(),/盘中判断/);
  for(let i=0;i<27;i++)await page.locator('#replayStep').click();
  assert.match(await page.locator('#replayHistory').innerText(),/生成预判|到期已核验/);
  assert.match(await page.locator('#replayMetrics').innerText(),/当作不变/);
  await assertMinutePlot(page,'#minuteChart',27,{forecast:true});
  const historical=await inspectCandle(page,'#minuteChart',8,{axis:true,touch});
  assert.match(historical,/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  await page.locator('#replayStep').click();await assertCandle(page,'#minuteChart',historical);
  await assertMinutePlot(page,'#minuteChart',28,{forecast:true});
  await page.locator('#replayReset').click();
  assert.match(await page.locator('#replayHistory').innerText(),/暂无判断记录/);
  assert.equal(await page.locator('#minuteChart [data-candle-point]').count(),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.deepEqual(errors,[]);
  await page.screenshot({path:'minute-evidence/minute-replay-'+width+'.png'});
  evidence.push({width,height,liveMockDisconnection:true,liveEmptyFeed:true,liveFeedRegression:true,liveSymbolSwitch:true,actualPublicReplay:true,fullObservedDay:true,dayRollover:true,measuredVolumeAligned:true,forecastSeparated:true,candleAxis:true,selectionSurvivesAndExpires:true,utf8:true,noOverflow:true});
  await page.close();
 }
 const end=timeAt(testDate,690);
 const page=await browser.newPage({viewport:{width:1194,height:834},hasTouch:true});
 await page.clock.install({time:new Date(end-20000)});
 await page.clock.pauseAt(new Date(end-10000));
 let requestCount=0,releaseHeld,requestIsHeld;
 const held=new Promise(resolve=>{releaseHeld=resolve});
 const requested=new Promise(resolve=>{requestIsHeld=resolve});
 await page.route('https://proxy.finance.qq.com/**',async route=>{
  requestCount++;
  if(requestCount===2){requestIsHeld();await held}
  await route.fulfill({status:200,json:{code:0,data:{sh600036:{m1:mockRows(690)}}},
   headers:{'Access-Control-Allow-Origin':'*'}});
 });
 await page.goto(base+'/intraday-replay.html');
 await page.locator('#liveStart').click();
 await page.locator('#liveTime').filter({hasText:/11:29/}).waitFor();
 await page.locator('#liveConditions').filter({hasText:/上方观察价.*下方复核价/s}).waitFor();
 await Promise.all([requested,page.clock.runFor(5000)]);
 await page.clock.runFor(5000);
 try{
  await page.locator('#liveMessage').filter({hasText:/不在连续竞价/}).waitFor();
  assert.match(await page.locator('#liveTime').innerText(),/11:29/);
  assert.doesNotMatch(await page.locator('#liveConditions').innerText(),/上方观察价|下方复核价/);
 }finally{releaseHeld()}
 await page.clock.runFor(10000);
 await page.locator('#liveTime').filter({hasText:/11:30/}).waitFor();
 assert.equal(requestCount,3);
 assert.doesNotMatch(await page.locator('#liveConditions').innerText(),/上方观察价|下方复核价/);
 await page.clock.runFor(10000);
 assert.equal(requestCount,3);
 evidence.push({terminalCandleDisplay:true,terminalConditionsSuppressed:true,inFlightBoundary:true});
 await page.close();

 const delayPage=await browser.newPage({viewport:{width:1194,height:834}});
 const at=timeAt(testDate,601)+5000;
 await delayPage.clock.install({time:new Date(at-10000)});
 await delayPage.clock.pauseAt(new Date(at));
 let delayCalls=0,releaseDelay,delayHeld;
 const pendingDelay=new Promise(resolve=>{releaseDelay=resolve});
 const delayStarted=new Promise(resolve=>{delayHeld=resolve});
 await delayPage.route('https://proxy.finance.qq.com/**',async route=>{
  delayCalls++;
  if(delayCalls===2){delayHeld();await pendingDelay}
  await route.fulfill({status:200,json:{code:0,data:{sh600036:{m1:mockRows(601)}}},
   headers:{'Access-Control-Allow-Origin':'*'}});
 });
 await delayPage.goto(base+'/intraday-replay.html');
 await delayPage.locator('#liveStart').click();
 await delayPage.locator('#liveConditions').filter({hasText:/上方观察价.*下方复核价/s}).waitFor();
 try{
  await Promise.all([delayStarted,delayPage.clock.fastForward(100000)]);
  await delayPage.locator('#liveMessage').filter({hasText:/分钟线可能延迟/}).waitFor();
  assert.doesNotMatch(await delayPage.locator('#liveConditions').innerText(),/上方观察价|下方复核价/);
 }finally{releaseDelay()}
 evidence.push({alreadyStaleBeforeRequest:true});
 await delayPage.close();
}finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
console.log('MINUTE_PAGE_TESTS '+JSON.stringify(evidence));
