import {assertBuyReminders,markIssuerChecked,reminderFeed,setUpConfirmedReminder} from './buy-reminder-browser-assertions.mjs';
import {buildOpportunityIndex} from '../opportunity-index.js';
import {NEWS_URL} from '../live-news.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {assertCandle,inspectCandle} from './chart-browser-assertions.mjs';
import {assertStockChartGestures} from './chart-viewport-browser-assertions.mjs';
import {dailySourceReview} from '../source-integrity-review.js';
import {analyzeVolumeStructure} from '../lib/volume-structure.js';
import {buildVolumeScreenProfile} from '../lib/volume-screen.js';
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url))),prefix='/allen-prototype/',output=path.join(root,'test-results');
fs.mkdirSync(path.join(output,'screens'),{recursive:true});
const frozenStudy=JSON.parse(fs.readFileSync(path.join(root,'data/history-study.json'),'utf8'));
const calendar=JSON.parse(fs.readFileSync(path.join(root,'data/calendar.json'),'utf8')),published=JSON.parse(fs.readFileSync(path.join(root,'data/market.json'),'utf8'));
const completed=calendar.sessions.filter(d=>Date.parse(d+'T15:05:00+08:00')<=Date.now()),through=published.expectedThrough||completed.at(-1);
assert.ok(through&&calendar.sessions.includes(through),'Reviewed current calendar required');
const instant=Date.parse(through+'T16:30:00+08:00'),dates=calendar.sessions.filter(d=>d<=through).slice(-260),generatedAt=new Date(instant-1800000).toISOString();
assert.equal(dates.length,260);
function stock(symbol,name,flat=false){
 const history=dates.map((date,i)=>{const close=flat?100:symbol==='000001.SZ'?100+i*.2:i<240?100+i*.2:133;return {date,open:close,high:close+.2,low:close-.2,close,volume:symbol==='600036.SS'&&i>=255?500:1000,complete:true}});
 const structure=analyzeVolumeStructure(history),profile=buildVolumeScreenProfile(history,structure);
 return {symbol,generatedAt,code:symbol.slice(0,6),name,price:history.at(-1).close,changePct:0,currency:'CNY',exchange:symbol.endsWith('.SS')?'SHH':'SHZ',dataThrough:through,data:{state:'ok',dataThrough:through,complete:true,lastBarComplete:true,historyStart:dates[0],corporateActions:[],reasons:[]},levels:structure.levels,structure,profile,history,miniHistory:history.slice(-20),detailPath:'data/stocks/'+symbol+'.json',source:{provider:'synthetic-browser-test',attempts:[{host:'synthetic-primary',requested:true,checkedAt:generatedAt,state:'insufficient',dataThrough:through,reasons:['合成日线价格关系异常']},{host:'synthetic-secondary',requested:true,checkedAt:generatedAt,state:'ok',dataThrough:through,reasons:[]}],usedSecondary:true,independentConfirmation:false},company:{name},financial:{state:'unavailable'},news:{state:'unavailable',items:[]}};
}

function companyFixture(symbol,name,version=1){
 const observedAt=new Date(instant-1800000+version*1000).toISOString(),id='AN202611041234567890';
 const filingId=String(1200000000+version),noticeDate=dates.at(-2);
 const officialFiling={provider:'巨潮资讯',symbol,reportDate:'2026-09-30',publishedDay:noticeDate,observedAt,id:filingId,
  title:'合成样本2026年第三季度报告',url:'https://static.cninfo.com.cn/finalpage/'+noticeDate+'/'+filingId+'.PDF',
  edition:'plain_report_title',matchBasis:'issuer_period_disclosure_day',bodyChecked:false,numericMatchChecked:false};
 return {schema:1,symbol,bundleId:'synthetic-'+symbol+'-'+version,fetchedAt:observedAt,asOf:observedAt,
  company:{state:'ok',symbol,name,fullName:name+'股份有限公司',industry:'合成行业',introduction:'合成公司介绍，非实际公司资料',fetchedAt:observedAt,observedAt,source:{provider:'synthetic-research-test',fetchedAt:observedAt}},
  financial:{state:'ok',reports:[{symbol,officialFiling,officialFilingState:'matched',reportDate:'2026-09-30',noticeDate,updateDate:dates.at(-2),observedAt,currency:null,amountUnit:'source_yuan',periodBasis:'year_to_date',percentageUnit:'percent',metrics:{revenue:123456789,netProfit:symbol==='600036.SS'&&version===1?-120:456,revenueGrowth:0,profitGrowth:-12.5,roe:3,grossMargin:null,eps:.12,bps:2,operatingCashPerShare:-.2},source:{provider:'synthetic-research-test',fetchedAt:observedAt,url:'https://data.eastmoney.com/bbsj/202609/yjbb.html'}}]},
  announcements:{state:'partial',items:[{id,symbol,title:'合成公告版本'+version+' <img src=x onerror=bad()>',noticeDate:dates.at(-2),observedAt,url:'https://data.eastmoney.com/notices/detail/'+symbol.slice(0,6)+'/'+id+'.html',category:'合成测试',bodyRead:false,readState:'index_only'}],scope:{from:dates.at(-5),through,complete:false}}
 };
}

function fixture(mode='active'){
 const list=[stock('600036.SS','合成样本甲',mode==='empty'),stock('000001.SZ','合成样本乙',mode==='empty')],coverage={targetRequested:2,poolSize:2,requested:2,returned:2,usable:2,failed:0,stale:0,insufficient:0,observations:mode==='empty'?0:2,qualified:null,poolSource:'synthetic-test-only',fallback:false,notRequested:0};
 const status={schema:1,state:'ok',attemptedAt:generatedAt,generatedAt,dataThrough:through,expectedThrough:through,coverage,failures:[],sourceFailures:[],message:'合成浏览器验收数据，不是实盘行情'};
 if(mode==='failed'){status.state='failed';Object.assign(coverage,{returned:0,usable:0,failed:2});status.failures=[{symbol:'SYNTHETIC',code:'timeout',message:'合成请求全部失败'}]}
 if(mode==='partial'){status.state='partial';Object.assign(coverage,{returned:1,usable:1,failed:1,observations:1});status.failures=[{symbol:'SYNTHETIC',code:'timeout',message:'合成请求超时'}];list.pop()}
 if(mode==='news-change'){
  const alternate=stock('600036.SS','合成样本乙');
  list[1]={...alternate,symbol:'000001.SZ',code:'000001',exchange:'SHZ',detailPath:'data/stocks/000001.SZ.json'};
 }
 if(mode==='quality'){
  status.state='partial';Object.assign(coverage,{targetRequested:32,poolSize:32,requested:32,returned:2,usable:1,failed:30,insufficient:1,observations:1});
  const conflict=list[0].history.at(-1);conflict.open=conflict.low-1;
  Object.assign(list[0].data,{state:'insufficient',complete:false,reasons:['合成日线价格关系异常']});Object.assign(list[0].source.attempts[1],{state:'insufficient',reasons:['合成备用日线仍异常']});
  status.failures=[{symbol:list[0].symbol,state:'insufficient',code:'invalid_ohlc',message:'合成日线价格关系异常'},...Array.from({length:30},(_,i)=>({symbol:String(600100+i)+'.SS',state:'request_failed',code:'timeout',message:'合成请求超时 <img src=x onerror=alert(1)>'}))];
  status.acquisition={httpRequests:64,secondaryRequests:32,recovered:0,skippedRetries:0};
 }
 if(mode==='stale'){const previous=dates.at(-2);status.dataThrough=previous;coverage.stale=2;coverage.usable=0;for(const item of list){item.dataThrough=previous;item.data.dataThrough=previous;item.data.state='stale';item.history.pop();item.price=item.history.at(-1).close}}
 const researchBundles=Object.fromEntries(list.map(item=>[item.symbol,companyFixture(item.symbol,item.name)]));
 const researchIndex={schema:1,generatedAt,priceDataThrough:through,symbols:Object.fromEntries(Object.entries(researchBundles).map(([symbol,b])=>[symbol,{path:'data/research/'+symbol+'.json',bundleId:b.bundleId}])),eventItems:Object.values(researchBundles).flatMap(b=>b.announcements.items)};
 const researchStatus={schema:1,state:mode==='research-failed'?'failed':'partial',generatedAt,priceDataThrough:through,preservedPrevious:mode==='research-failed',message:'合成研究资料状态，不是实盘信息'};
 if(mode==='market-batch-mismatch')status.generatedAt=new Date(Date.parse(generatedAt)-60000).toISOString();
 if(mode==='research-batch-mismatch')researchStatus.generatedAt=new Date(Date.parse(generatedAt)-60000).toISOString();
 return {status,market:{schema:1,dataKind:'synthetic',generatedAt,dataThrough:status.dataThrough,expectedThrough:through,stocks:list},list,researchBundles,researchIndex,researchStatus,delayResearch:null,delayPrice:null};
}
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{try{
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return}
 const url=new URL(req.url,'http://localhost');if(!url.pathname.startsWith(prefix)){res.writeHead(404).end();return}
 const relative=decodeURIComponent(url.pathname.slice(prefix.length))||'index.html',file=path.resolve(root,relative),outside=path.relative(root,file);
 if(outside==='..'||outside.startsWith('..'+path.sep)||path.isAbsolute(outside)){res.writeHead(403).end();return}
 const content=fs.readFileSync(file);res.writeHead(200,{'Content-Type':(mime[path.extname(file)]||'application/octet-stream')+'; charset=utf-8','Cache-Control':'no-store'});res.end(req.method==='HEAD'?undefined:content);
}catch{res.writeHead(404).end()}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})}),results=[];
async function open(width,height,mode='active'){
 const context=await browser.newContext({viewport:{width,height},acceptDownloads:true,hasTouch:width<=1194});
 await context.addInitScript(({instant})=>{const NativeDate=Date;globalThis.Date=class extends NativeDate{constructor(...args){super(...(args.length?args:[instant]))}static now(){return instant+(globalThis.__newsTestOffset||0)}}},{instant});
 const page=await context.newPage(),errors=[],remote=[];page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{const url=new URL(request.url());if(!url.href.startsWith(NEWS_URL+'?')&&(url.origin!==base||url.pathname.startsWith(prefix+'api/')))remote.push(request.url())});
 if(mode==='training-missing')await page.route('**/training-review.json*',route=>route.fulfill({status:503,json:{error:'synthetic-training-review-outage'}}));
 if(mode==='long-training-missing')await page.route('**/long-training-review.json*',route=>route.fulfill({status:503,json:{error:'synthetic-long-review-outage'}}));
 const f=fixture(mode);
 const reminderDays={'buy-confirmed':3,'buy-historical':4,'buy-tracking':0,'buy-tracking-short-calendar':0};
 if(Object.hasOwn(reminderDays,mode))setUpConfirmedReminder(f,dates,calendar,reminderDays[mode]);
 f.requests={};
 f.disclosures={schema:1,source:'巨潮资讯',state:'partial',generatedAt:new Date(instant-5_000).toISOString(),
  markets:{sse:{state:'partial'},szse:{state:'partial'}},events:[]};
 if(Object.hasOwn(reminderDays,mode))f.disclosures=markIssuerChecked(f.disclosures,f.disclosures.generatedAt,through);
 await page.route(url=>url.href.startsWith(NEWS_URL+'?'),route=>f.disclosures?
  route.fulfill({json:f.disclosures,headers:{'access-control-allow-origin':'*'}}):
  route.fulfill({status:503,headers:{'access-control-allow-origin':'*'}}));
 await page.route('**/data/**',async route=>{
  const pathname=new URL(route.request().url()).pathname,key=pathname.slice(pathname.indexOf('/data/')+6);
  f.requests[key]=(f.requests[key]||0)+1;
  if(key==='calendar.json'&&mode==='buy-tracking-short-calendar')return route.fulfill({json:{...calendar,validThrough:through,sessions:calendar.sessions.filter(date=>date<=through)}});
  if(key==='buy-reminders.json')return route.fulfill({json:f.buyReminders||reminderFeed(f,new Date(instant).toISOString())});
  if(key==='history-study.json'&&mode==='study-missing')return route.fulfill({status:503,json:{error:'synthetic-study-outage'}});
  if(key==='opportunities.json'){
   if(mode==='opportunities-missing')return route.fulfill({status:503,json:{error:'synthetic-opportunity-index-outage'}});
   const index=buildOpportunityIndex({market:f.market,status:f.status,calendar,details:Object.fromEntries(f.list.map(s=>[s.symbol,s])),researchBundles:f.researchBundles,researchIndex:f.researchIndex,asOf:new Date(instant).toISOString()});
   if(mode==='opportunities-stale'&&!f.recoveredOpportunityIndex)index.marketGeneratedAt='old-version';
   if(mode==='independent-price-check')index.dailyPriceCheck={schema:1,source:'Tencent',
    marketGeneratedAt:f.market.generatedAt,priceDataThrough:through,checkedAt:new Date(instant).toISOString(),
    rows:{'000001.SZ':{state:'mismatch',fields:['open'],date:through},
          '600036.SS':{state:'match',fields:[],date:through}}};
   return route.fulfill({json:index});
  }
  if(key==='status.json')return route.fulfill({json:f.status});if(key==='market.json')return route.fulfill({json:f.market});
  if(key==='research-index.json')return route.fulfill({json:f.researchIndex});if(key==='research-status.json')return route.fulfill({json:f.researchStatus});
  if(key.startsWith('research/')){const symbol=key.slice(9,-5);if(f.delayResearch===symbol)await new Promise(resolve=>setTimeout(resolve,1600));const b=f.researchBundles[symbol];return b?route.fulfill({json:b}):route.fulfill({status:404,json:{error:'missing research'}})}
  if(key.startsWith('stocks/')){if(f.delayPrice===key.slice(7,-5))await new Promise(resolve=>setTimeout(resolve,1600));const item=f.list.find(s=>s.symbol===key.slice(7,-5));return item?route.fulfill({json:item}):route.fulfill({status:404,json:{error:'missing'}})}
  return route.continue();
 });
 await page.goto(base+prefix,{waitUntil:'networkidle'});await page.locator('#searchInput').waitFor();
 return {context,page,errors,remote,f};
}
async function navigate(page,id){await page.locator('nav [data-page="'+id+'"]').click()}
async function geometry(page){const size=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert.ok(size.scroll<=size.width+2,JSON.stringify(size))}
async function firstScreen(page, selector){
 const box=await page.locator(selector).first().boundingBox(), viewport=page.viewportSize();
 assert.ok(box&&box.y>=0&&box.y+box.height<=viewport.height+1,selector+' '+JSON.stringify(box));
}
async function screenshot(page,name){await page.screenshot({path:path.join(output,'screens',name+'.jpg'),type:'jpeg',quality:76,fullPage:true})}
async function previewFold(page,name){
 if(process.env.LAYOUT_PREVIEW!=='1')return;
 await page.evaluate(()=>window.scrollTo(0,0));
 const file=path.join(output,'screens',name+'-first-fold.jpg');
 const jpeg=await page.screenshot({path:file,type:'jpeg',quality:68,fullPage:false});
 const chunks=jpeg.toString('base64').match(/.{1,6000}/g)||[];
 for(let i=0;i<chunks.length;i++)console.log('LAYOUT_JPEG '+name+' '+i+'/'+chunks.length+' '+chunks[i]);
}
async function choose(page){if(!await page.locator('[data-stock="600036.SS"]').count())await page.locator('#searchInput').fill('600036');await page.locator('[data-stock="600036.SS"]').first().click();await page.locator('#researchArchive').waitFor();await page.locator('#companyResearch[data-research-version]').waitFor()}
try{
 for(const [width,height]of [[1194,834],[390,844],[1440,900]])for(const mode of ['active','failed','partial','empty','stale']){
  const sample=await open(width,height,mode),{context,page,errors,remote}=sample;
  try{
   if(width===1194){
    assert.equal(await page.evaluate(()=>scrollY),0);
    for(const selector of ['#buyReminderVerdict','.data-banner-coverage','#searchInput','[data-horizon="short"]','[data-horizon="medium"]','[data-horizon="long"]']){
     await firstScreen(page,selector);
    }
    if(mode==='active')await page.locator('[data-lead-archive]').waitFor();
    if(mode==='failed')await page.locator('.horizon-empty').waitFor();
   }
   assert.equal(await page.locator('#buyReminders [data-buy-alert-state="current"]').count(),0,'An ordinary ranked candidate is not a confirmed reminder');
   const text=await page.locator('#app').innerText();
   if(mode==='failed'){
    assert.match(text,/无法完成判断/);assert.ok(!/暂无符合.*结构观察/.test(text));
    assert.deepEqual(await page.locator('[data-period-result] strong').allInnerTexts(),['暂不判断','暂不判断','暂不判断']);
   }
   if(mode==='stale'){
    const banner=page.locator('.data-banner');
    assert.match(await banner.innerText(),/等待收盘行情/);
    assert.match(await banner.innerText(),new RegExp('数据截止 '+dates.at(-2)));
    assert.match(await banner.innerText(),new RegExp('等待日期 '+through));
    assert.deepEqual(await page.locator('[data-period-result] strong').allTextContents(),Array(3).fill('等待收盘行情'));
    assert.equal(await page.locator('[data-lead-outcome]').count(),0);
   }
   if(mode==='empty')assert.match(text,/暂无.*研究条件|没有.*候选|数据不足/);
   if(mode==='partial'){assert.match(text,/部分|失败|覆盖/);await page.locator('summary').filter({hasText:/失败原因/}).first().click();assert.match(await page.locator('#app').innerText(),/合成请求超时/)}
   await geometry(page);await screenshot(page,'home-'+mode+'-'+width);
   if(mode==='failed'&&width===1194){
    await navigate(page,'map');
    const stages=await page.locator('.opportunity-map-stage-links').innerText();
    assert.equal((stages.match(/未核验/g)||[]).length,5);
    await geometry(page);
   }
   if(mode==='active'){
    const periodResults=await page.locator('[data-period-result] strong').allInnerTexts();
    assert.equal(periodResults.length,3);
    assert.ok(periodResults.every(name=>/^合成样本[甲乙]$/.test(name)),JSON.stringify(periodResults));
    assert.equal(await page.locator('#advancedHorizon').getAttribute('open'),null);
    assert.match(await page.locator('[data-lead-outcome]').innerText(),/先观察/);
    assert.match(await page.locator('[data-lead-confirmation]').innerText(),/收盘达到.*元.*成交量/);
    assert.match(await page.locator('[data-lead-invalidation]').innerText(),/元或以下.*放下/);
    if(width===390)await previewFold(page,'home-phone');
    assert.equal(await page.locator('.horizon-period').count(),3);
    const middle=page.locator('[data-horizon="medium"]');
    if(width===390)await middle.tap();
    else {
     await middle.focus();await page.keyboard.press('Enter');
     assert.equal(await page.evaluate(()=>document.activeElement?.dataset.horizon),'medium');
    }
    assert.equal(await page.locator('.horizon-period-switch[aria-pressed="true"]').count(),1);
    assert.equal(await middle.getAttribute('aria-pressed'),'true');
    assert.match(await page.locator('#horizonAnnouncement').textContent(),/中期显示/);
    if(width===1194){
     await page.locator('[data-lead-archive]').click();
     const result=page.locator('.dossier-brief');
     await result.waitFor();
     assert.match(await result.innerText(),/中期结论[\s\S]*继续观察走势[\s\S]*60 日均价/);
     assert.match(await page.locator('.dossier-levels h2').innerText(),/短线结构价位/);
     await navigate(page,'home');
    }
    for(const period of ['short','medium','long']){
     await page.locator('[data-horizon="'+period+'"]').click();assert.equal(await page.locator('[data-horizon="'+period+'"]').getAttribute('aria-pressed'),'true');
     const scoreButton=page.locator('[data-horizon-score]').first();
     await scoreButton.click();await page.getByRole('dialog',{name:'研究证据'}).waitFor({state:'visible'});
     assert.match(await page.locator('#evidenceDialog').innerText(),/固定满分|计算依据/);assert.match(await page.locator('#evidenceDialog').innerText(),/不是上涨概率/);await page.keyboard.press('Escape');
     assert.equal(await scoreButton.evaluate(el=>document.activeElement===el),true);
     await geometry(page);await screenshot(page,'horizon-'+period+'-'+width);
    }
    await page.locator('#advancedHorizon summary').click();
    await page.evaluate(()=>{
     const node=document.getElementById('horizonQuery');
     node.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
     node.value='招';node.dispatchEvent(new InputEvent('input',{bubbles:true,data:'招',isComposing:true,inputType:'insertCompositionText'}));
     if(document.getElementById('horizonQuery')!==node)throw Error('Chinese composition input was replaced');
     node.value='招商';node.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'招商'}));
    });assert.equal(await page.locator('#horizonQuery').inputValue(),'招商');await page.locator('[data-horizon-reset]').click();
    await page.locator('#horizonQuery').fill('不存在');assert.match(await page.locator('#horizonResults').innerText(),/当前筛选没有匹配/);
    await page.locator('[data-horizon-reset]').click();assert.equal(await page.locator('[data-horizon="long"]').getAttribute('aria-pressed'),'true');
    await page.locator('#horizonWatch').check();assert.match(await page.locator('#horizonResults').innerText(),/当前筛选没有匹配/);
    await page.locator('[data-horizon-reset]').click();await page.locator('[data-horizon="short"]').click();
    await navigate(page,'map');await geometry(page);
    assert.equal(await page.locator('.opportunity-map-stage-links a').count(),5);
    assert.equal(await page.locator('.opportunity-lane').count(),5);
    assert.equal(await page.locator('#opportunity-map-events .event-radar').count(),1);
    if(width===1194)await previewFold(page,'map-ipad');
    await screenshot(page,'map-'+width);await navigate(page,'home');await choose(page);await page.locator('svg.price-chart').waitFor();
    assert.match(await page.locator('.dossier-brief').innerText(),/确认[\s\S]*失效/);
    assert.match(await page.locator('.dossier-brief').innerText(),/收盘价.*元/s);
    assert.ok(await page.locator('[data-dossier-outcome]').count());
    assert.equal(await page.locator('.dossier-cutoff time').innerText(),through);
    const chartColumn=await page.locator('.dossier-chart-column').boundingBox(),priceColumn=await page.locator('.dossier-level-column').boundingBox();
    if(width<=1250)assert.ok(priceColumn.y>=chartColumn.y+chartColumn.height-1);
    else assert.ok(priceColumn.x>chartColumn.x+chartColumn.width);
    if(width===1194)await previewFold(page,'dossier-ipad');
    const touch=width<=1194;
    assert.equal(await inspectCandle(page,'#researchArchive',-1,{touch}),through);
    assert.equal(await inspectCandle(page,'#researchArchive',0,{axis:true,touch}),dates.at(-60));
    await page.locator('svg.price-chart').focus();
    await page.keyboard.press('ArrowRight');await assertCandle(page,'#researchArchive',dates.at(-59));
    const chart=page.locator('#researchArchive [data-stock-chart]');
    assert.ok(await chart.locator('[data-candle-tick]').count()>=4);
    assert.equal(await chart.locator('[data-volume-bar]').count(),60);
    assert.equal(await chart.locator('[data-candle-price]').getAttribute('visibility'),'visible');
    await page.locator('#researchArchive svg [data-marker="breakout"] .stock-marker-dot').click();
    await page.locator('#evidenceDialog').filter({hasText:/支持证据/}).waitFor({state:'visible'});
    await page.keyboard.press('Escape');await assertCandle(page,'#researchArchive',dates.at(-59));
    await assertStockChartGestures(page,'#researchArchive',{touch});
    if(width===1194){
     const dailyCount=await chart.locator('[data-candle-point]').count();
     for(const [period,kind] of [['weekly','week'],['monthly','month']]){
      await page.locator('[data-daily-period="'+period+'"]').tap();
      assert.equal(await chart.getAttribute('data-chart-period'),kind);
      assert.ok(await chart.locator('[data-candle-point]').count()<dailyCount);
      assert.equal(await chart.locator('[data-candle-point]').last().getAttribute('data-key'),through);
      const text=await inspectCandle(page,'#researchArchive',-1,{axis:true,touch});
      assert.match(text,/\d{4}-\d{2}-\d{2}/);
     }
     await page.locator('[data-daily-period="daily"]').tap();
     await page.locator('[data-expand-chart]').tap();
     const dialog=page.locator('#stockChartFocus');
     await dialog.waitFor({state:'visible'});
     assert.equal(await dialog.locator('[data-stock-chart]').count(),1);
     const colors=await dialog.locator('#stockChartFocusTitle').evaluate(el=>({title:getComputedStyle(el).color,panel:getComputedStyle(el.parentElement).backgroundColor}));
     assert.equal(colors.panel,'rgba(0, 0, 0, 0)');
     assert.equal(colors.title,'rgb(23, 59, 93)');
     await inspectCandle(page,'#stockChartFocus',0,{axis:true,touch});
     await screenshot(page,'stock-chart-expanded-ipad');
     await page.locator('[data-close-chart]').tap();
     await dialog.waitFor({state:'hidden'});
     await assertCandle(page,'#researchArchive',dates.at(-60));
     await geometry(page);
    }
    await page.locator('.source-audit summary').click();assert.match(await page.locator('.source-audit').innerText(),/synthetic-primary/);assert.match(await page.locator('.source-audit').innerText(),/不是第二份独立证实/);
    for(const marker of ['pullback','compression','breakout']){await page.locator('button[data-marker="'+marker+'"]').click();const d=page.locator('#evidenceDialog');await d.waitFor({state:'visible'});const text=await d.innerText();assert.match(text,/支持证据/);assert.match(text,/疑点/);assert.match(text,/日期|截止/);assert.match(text,/计算|公式/);await page.keyboard.press('Escape')}
    const originalStage=await page.locator('#researchArchive .archive-grid > section > article:first-child > .pill').innerText();
    await page.locator('[data-save-research]').click();await page.locator('#notice').filter({hasText:/已保存/}).waitFor();
    assert.equal(await page.locator('#researchArchive .archive-grid > section > article:first-child > .pill').innerText(),originalStage);
    const before=await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')));assert.equal(before.research.length,1);assert.equal(before.research[0].original.research.symbol,'600036.SS');assert.equal(before.research[0].original.history.length,260);assert.equal(before.research[0].original.horizonResearch.version,'horizon-research-1');
    await page.locator('#noteText').fill('合成：后来追加的笔记');await page.locator('[data-save-note]').click();await page.locator('#notice').filter({hasText:/已追加/}).waitFor();
    const after=await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')));assert.deepEqual(after.research[0].original,before.research[0].original);assert.ok(!await page.locator('#app').innerText().then(t=>t.includes('合成：后来追加的笔记')));
    await page.locator('[data-time="later"]').click();assert.match(await page.locator('#app').innerText(),/合成：后来追加的笔记/);
    await page.locator('[data-save-research]').click();await page.locator('#notice').filter({hasText:/已保存/}).waitFor();const twice=await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')));assert.equal(twice.research.length,2);assert.notEqual(twice.research[0].id,twice.research[1].id);
    await geometry(page);await screenshot(page,'research-'+width);await page.reload({waitUntil:'networkidle'});await page.locator('#searchInput').waitFor();await navigate(page,'library');
    const restored=await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')));assert.deepEqual(restored.research.map(r=>r.id),twice.research.map(r=>r.id));
    const downloading=page.waitForEvent('download');await page.locator('#exportBackup').click();const dl=await downloading,exportFile=path.join(output,'synthetic-backup-'+width+'.json');await dl.saveAs(exportFile);assert.equal(JSON.parse(fs.readFileSync(exportFile,'utf8')).research.length,2);
    await page.locator('#importBackup').setInputFiles(exportFile);await page.locator('#notice').filter({hasText:/已合并/}).waitFor();assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')).research.length),2);
    const changed=sample.f.list.find(s=>s.symbol==='600036.SS'),rolling={...changed.levels,stop:changed.price+5,invalidation:changed.price+5};
    changed.levels=rolling;changed.structure={...changed.structure,stage:'结构失效',levels:rolling};changed.profile={...changed.profile,levels:rolling};
    const newer=companyFixture('600036.SS',changed.name,2);sample.f.researchBundles['600036.SS']=newer;sample.f.researchIndex.symbols['600036.SS'].bundleId=newer.bundleId;sample.f.researchIndex.eventItems=newer.announcements.items;
    await navigate(page,'home');await page.locator('[data-refresh]').first().click();await page.locator('#notice').filter({hasText:/已读取/}).waitFor();
    await page.locator('.home-followup > details').first().locator('summary').click();
    assert.equal(await page.locator('.review-item').count(),2);assert.match(await page.locator('.review-panel').innerText(),/待设置/);
    const reviewed=await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')));assert.deepEqual(reviewed.research.map(r=>r.original),twice.research.map(r=>r.original));assert.ok(reviewed.research.every(r=>r.status==='observing'));
    assert.match(await page.locator('.home-reminder').innerText(),/我的跟踪.*等原条件满足/s);
    await page.locator('.home-reminder [data-research-id]').click();await page.locator('#researchArchive').waitFor();await page.locator('[data-time="later"]').click();assert.match(await page.locator('#researchArchive .archive-grid > section > article:first-child > .pill').innerText(),/原结构继续跟踪/);
    await page.locator('#companyResearch[data-research-version]').waitFor();assert.match(await page.locator('#companyResearch').innerText(),/合成公告版本2/);assert.equal(await page.locator('#companyResearch img').count(),0);
    assert.match(await page.locator('[data-filing-pdf]').getAttribute('href'),/1200000002\.PDF$/);assert.match(await page.locator('.filing-proof').innerText(),/尚未逐项对照原文/);
    await page.locator('[data-attach-research]').click();await page.locator('#notice').filter({hasText:/资料已追加|资料快照已追加/}).waitFor();
    const attached=await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')));assert.deepEqual(attached.research.map(r=>r.original),twice.research.map(r=>r.original));assert.ok(attached.research.some(r=>r.events.some(e=>e.snapshot?.research?.bundleId==='synthetic-600036.SS-2')));
    await page.locator('[data-time="original"]').click();assert.match(await page.locator('#companyResearch').innerText(),/合成公告版本1/);assert.ok(!(await page.locator('#companyResearch').innerText()).includes('合成公告版本2'));assert.match(await page.locator('[data-filing-pdf]').getAttribute('href'),/1200000001\.PDF$/);await geometry(page);await screenshot(page,'company-research-'+width);

    await navigate(page,'validation');await geometry(page);assert.match(await page.locator('#app').innerText(),/事后重建|未验证|未证明/);await page.locator('#studyComparison').waitFor();await page.locator('#trainingReview[data-state="research-only"]').waitFor();await page.locator('#longTrainingReview[data-state="research-only"]').waitFor();assert.equal(await page.locator('[data-long-core]').count(),9);assert.equal(await page.locator('[data-long-expanded]').count(),3);await page.locator('#longQuarters > summary').click();assert.equal(await page.locator('#longQuarters tbody tr').count(),48);assert.match(await page.locator('#longQuarters').innerText(),/Q4/);await geometry(page);await page.locator('#longQuarters > summary').click();assert.match(await page.locator('#longTrainingReview').innerText(),/-21.59%/);assert.equal(await page.locator('[data-training-model]').count(),3);assert.match(await page.locator('#trainingReview').innerText(),/暂不启用|开发验证/);assert.match(await page.locator('#trainingReview').innerText(),/不能解读为今天没有机会/);
    const studyGroup=frozenStudy.groups.find(g=>g.id==='legacy_observation'),getCost=(g,cost)=>String(g.hypotheticalCostScenarios.find(s=>s.roundTripBps===cost).dailyEqualWeightMeanAssumedReturn);
    assert.equal(await page.locator('.study-assumed').getAttribute('data-value'),getCost(studyGroup,30));
    const sampleDifference=await page.locator('.study-sample').getAttribute('data-value'),quarters=await page.locator('.study-quarter-grid').innerText(),order=await page.locator('[data-study-row]').evaluateAll(nodes=>nodes.map(n=>n.dataset.studyRow));
    await page.locator('#studyCost').selectOption('60');assert.equal(await page.locator('.study-assumed').getAttribute('data-value'),getCost(studyGroup,60));assert.equal(await page.locator('.study-sample').getAttribute('data-value'),sampleDifference);assert.equal(await page.locator('.study-quarter-grid').innerText(),quarters);assert.deepEqual(await page.locator('[data-study-row]').evaluateAll(nodes=>nodes.map(n=>n.dataset.studyRow)),order);
    await page.locator('#studyGroup').selectOption('legacy_with_prior_trend');const prior=frozenStudy.groups.find(g=>g.id==='legacy_with_prior_trend');assert.equal(await page.locator('.study-assumed').getAttribute('data-value'),getCost(prior,60));assert.ok(Number(await page.locator('.study-assumed').getAttribute('data-value'))<0);assert.match(await page.locator('.study-counterexample').innerText(),/正变化比例/);
    const studyDownload=page.waitForEvent('download');await page.locator('[data-download-study]').click();const studyFile=path.join(output,'frozen-study-'+width+'.json');await (await studyDownload).saveAs(studyFile);assert.deepEqual(JSON.parse(fs.readFileSync(studyFile,'utf8')),frozenStudy);assert.match(await page.locator('.study-audit').innerText(),/原逐日样本|不能宣称已完整复现/);assert.match(await page.locator('.benchmark-card').innerText(),/Zacks Rank/);await geometry(page);await screenshot(page,'validation-'+width);
   }
   assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);results.push({width,height,mode,passed:true});
  }finally{await context.close()}
 }

 for(const [width,height]of [[1194,834],[390,844],[1440,900]]){
  const sample=await open(width,height,'quality'),{context,page,errors,remote}=sample;
  try{
   await page.locator('[data-tool="health"]').first().click();await page.locator('#dataHealth').waitFor();assert.equal(await page.locator('.health-item').count(),25);
   await page.locator('[data-health-page="2"]').click();assert.equal(await page.locator('.health-item').count(),6);
   await page.locator('#healthReason').selectOption('合成日线价格关系异常');assert.equal(await page.locator('.health-item').count(),1);assert.match(await page.locator('#healthResults').innerText(),/600036.SS/);
   await page.locator('#healthReason').selectOption('');await page.locator('#healthSearch').fill('600100');assert.equal(await page.locator('.health-item').count(),1);assert.equal(await page.locator('.health-item [data-stock]').count(),0);assert.equal(await page.locator('#dataHealth img').count(),0);assert.match(await page.locator('.health-item').innerText(),/不能打开虚构档案/);
   await page.locator('#healthSearch').fill('合成样本甲');assert.equal(await page.locator('.health-item').count(),1);await page.locator('.health-item [data-stock]').click();await page.locator('#researchArchive').waitFor();assert.equal(await page.locator('[data-save-research]').isDisabled(),true);
   await page.getByRole('heading',{name:'日线价格存在冲突，暂停绘制'}).waitFor();
   assert.equal(await page.locator('#researchArchive svg.price-chart').count(),0);
   await page.locator('.source-audit summary').click();assert.match(await page.locator('.source-audit').innerText(),/获取过程|原数据校验|合成/);await geometry(page);await screenshot(page,'data-health-'+width);
   await navigate(page,'home');await page.locator('[data-tool="health"]').first().click();await page.locator('#healthSearch').fill('');await page.locator('#healthReason').selectOption('合成日线价格关系异常');
   const restored=sample.f.list[0].history.at(-1);restored.open=restored.close;
   sample.f.status.failures=sample.f.status.failures.filter(f=>f.symbol!=='600036.SS');Object.assign(sample.f.list[0].data,{state:'ok',complete:true,reasons:[]});Object.assign(sample.f.status.coverage,{usable:2,insufficient:0});
   await navigate(page,'home');await page.locator('[data-refresh]').first().click();await page.locator('#notice').filter({hasText:/已读取/}).waitFor();await page.locator('[data-tool="health"]').first().click();assert.equal(await page.locator('#healthReason').inputValue(),'');assert.equal(await page.locator('.health-item').count(),25);
   assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);results.push({case:'data-health',width,height,passed:true});
  }finally{await context.close()}
 }

 const broken=await open(1194,834);try{
  const before=await broken.page.evaluate(()=>localStorage.getItem('allen.personal.v1'));await broken.page.evaluate(()=>{Storage.prototype.setItem=function(){throw Error('synthetic quota failure')}});
  await choose(broken.page);await broken.page.locator('[data-save-research]').click();await broken.page.locator('#notice').filter({hasText:/保存失败|未保存|无法保存/}).waitFor();assert.equal(await broken.page.evaluate(()=>localStorage.getItem('allen.personal.v1')),before);assert.deepEqual(broken.errors,[]);results.push({case:'storage-failure',passed:true});
 }finally{await broken.context.close()}
 const nextThrough=calendar.sessions[calendar.sessions.indexOf(through)+1];assert.ok(nextThrough);const nextInstant=Date.parse(nextThrough+'T16:30:00+08:00');
 for(const focusEvent of [true,false]){
  const sample=await open(1194,834);try{
   await choose(sample.page);const before=await sample.page.evaluate(()=>localStorage.getItem('allen.personal.v1'));
   await sample.page.evaluate(({instant,focusEvent})=>{const PreviousDate=Date;globalThis.Date=class extends PreviousDate{constructor(...args){super(...(args.length?args:[instant]))}static now(){return instant}};if(focusEvent)window.dispatchEvent(new Event('focus'))},{instant:nextInstant,focusEvent});
   if(focusEvent){
    await sample.page.waitForFunction(()=>document.querySelector('[data-save-research]')?.disabled===true);
    await navigate(sample.page,'home');
    const banner=await sample.page.locator('.data-banner').innerText();
    assert.match(banner,/等待收盘行情/);
    assert.ok(banner.includes('等待日期 '+nextThrough));
    assert.deepEqual(await sample.page.locator('[data-period-result] strong').allTextContents(),Array(3).fill('等待收盘行情'));
   }
   else {await sample.page.evaluate(()=>document.querySelector('[data-save-research]').click());await sample.page.locator('#notice').filter({hasText:/过期|不可判断|未保存|暂停/}).waitFor()}
   assert.equal(await sample.page.evaluate(()=>localStorage.getItem('allen.personal.v1')),before);assert.deepEqual(sample.errors,[]);assert.deepEqual(sample.remote,[]);results.push({case:focusEvent?'overnight-focus':'overnight-save-guard',passed:true});
  }finally{await sample.context.close()}
 }

 for(const [width,height]of [[1194,834],[390,844],[1440,900]]){
  const sample=await open(width,height,'research-failed'),{page,context}=sample;
  try{
   await page.locator('[data-stock="600036.SS"]').first().click();await page.locator('#researchArchive').waitFor();await page.locator('[data-save-research]').waitFor({state:'visible'});await page.locator('[data-save-research]').click();await page.locator('#notice').filter({hasText:/财报公告未取得/}).waitFor();
   const data=await page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')));assert.equal(data.research.length,1);assert.equal(Object.hasOwn(data.research[0].original,'research'),false);assert.equal(data.research[0].original.data.state,'ok');await geometry(page);assert.deepEqual(sample.errors,[]);assert.deepEqual(sample.remote,[]);results.push({case:'research-failed-price-preserved',width,height,passed:true});
  }finally{await context.close()}
 }
 const race=await open(1194,834);try{
  race.f.delayResearch='600036.SS';await race.page.locator('[data-stock="600036.SS"]').first().click();await race.page.locator('#researchArchive').waitFor();
  await navigate(race.page,'home');await race.page.locator('#searchInput').fill('000001');await race.page.locator('[data-stock="000001.SZ"]').first().click();await race.page.locator('#companyResearch[data-research-version="synthetic-000001.SZ-1"]').waitFor();await race.page.waitForTimeout(1800);
  assert.match(await race.page.locator('#researchArchive h1').innerText(),/000001.SZ/);assert.equal(await race.page.locator('#companyResearch').getAttribute('data-research-version'),'synthetic-000001.SZ-1');assert.deepEqual(race.errors,[]);assert.deepEqual(race.remote,[]);results.push({case:'research-selection-race',passed:true});
 }finally{await race.context.close()}
 const incomplete=await open(1194,834);try{
  incomplete.f.delayPrice='600036.SS';await incomplete.page.locator('[data-stock="600036.SS"]').first().click();await incomplete.page.locator('#companyResearch[data-research-version]').waitFor();assert.equal(await incomplete.page.locator('[data-save-research]').isDisabled(),true);
  await incomplete.page.evaluate(()=>document.querySelector('[data-save-research]').dispatchEvent(new MouseEvent('click',{bubbles:true})));await incomplete.page.locator('#notice').filter({hasText:/未完整加载|不可判断/}).waitFor();assert.equal(await incomplete.page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')||'{"research":[]}').research.length),0);
  await incomplete.page.locator('[data-save-research]').click();await incomplete.page.locator('#notice').filter({hasText:/已保存/}).waitFor();assert.equal(await incomplete.page.evaluate(()=>JSON.parse(localStorage.getItem('allen.personal.v1')).research[0].original.history.length),260);assert.deepEqual(incomplete.errors,[]);results.push({case:'complete-snapshot-before-save',passed:true});
 }finally{await incomplete.context.close()}


 for(const [width,height]of [[1194,834],[390,844],[1440,900]]){
  const sample=await open(width,height,'study-missing');try{
   await navigate(sample.page,'validation');assert.match(await sample.page.locator('#studyComparison').innerText(),/暂不可比较|未取得|缺少/);assert.equal(await sample.page.locator('.study-assumed').count(),0);assert.equal(await sample.page.locator('[data-download-study]').count(),0);await geometry(sample.page);assert.deepEqual(sample.errors,[]);assert.deepEqual(sample.remote,[]);results.push({case:'study-missing-no-results',width,height,passed:true});
  }finally{await sample.context.close()}
 }

 for(const [width,height]of [[1194,834],[390,844],[1440,900]]){
  const sample=await open(width,height,'training-missing');try{
   await navigate(sample.page,'validation');await sample.page.locator('#trainingReview[data-state="unavailable"]').waitFor();
   assert.match(await sample.page.locator('#trainingReview').innerText(),/不能显示为没有机会或零收益/);
   assert.equal(await sample.page.locator('[data-training-model]').count(),0);await sample.page.locator('#studyComparison').waitFor();
   await geometry(sample.page);assert.deepEqual(sample.errors,[]);assert.deepEqual(sample.remote,[]);
   results.push({case:'training-review-missing-no-zero',width,height,passed:true});
  }finally{await sample.context.close()}
 }
 for(const [width,height]of [[1194,834],[390,844],[1440,900]]){
  const sample=await open(width,height,'long-training-missing');try{
   await navigate(sample.page,'validation');await sample.page.locator('#longTrainingReview[data-state="unavailable"]').waitFor();
   assert.match(await sample.page.locator('#longTrainingReview').innerText(),/不能显示成零收益或没有机会/);
   assert.equal(await sample.page.locator('[data-long-core]').count(),0);await sample.page.locator('#trainingReview[data-state="research-only"]').waitFor();
   await geometry(sample.page);assert.deepEqual(sample.errors,[]);assert.deepEqual(sample.remote,[]);
   results.push({case:'long-review-missing-no-false-zero',width,height,passed:true});
  }finally{await sample.context.close()}
 }
 for(const [width,height]of [[1194,834],[390,844],[1440,900]])for(const mode of ['opportunities-missing','opportunities-stale']){
  const sample=await open(width,height,mode);try{
   assert.match(await sample.page.locator('#horizonHome').innerText(),/无法完成判断|暂停推荐/);
   assert.equal(await sample.page.locator('[data-horizon-card]').count(),0);
   assert.equal(await sample.page.locator('.horizon-top-stock').count(),0);
   await geometry(sample.page);assert.deepEqual(sample.errors,[]);assert.deepEqual(sample.remote,[]);
   results.push({case:mode,width,height,passed:true});
  }finally{await sample.context.close()}
 }
 for(const mode of ['market-batch-mismatch','research-batch-mismatch']){
  const {context,page,errors}=await open(1194,834,mode);
  try{
   if(mode==='market-batch-mismatch'){
    assert.match(await page.locator('.data-banner').innerText(),/数据版本不一致/);
    assert.equal(await page.locator('[data-horizon-card]').count(),0);
   }else{
    await page.locator('.home-followup > details').last().locator('summary').click();
    assert.match(await page.locator('.event-radar').innerText(),/同一批发布/);
    assert.equal(await page.locator('.event-radar article.event').count(),0);
    assert.ok(await page.locator('[data-horizon-card]').count()>0);
    await page.locator('[data-horizon="long"]').click();
    assert.equal(await page.locator('[data-horizon-card]').count(),0);
   }
   assert.deepEqual(errors,[]);
   results.push({case:mode,passed:true});
  }finally{await context.close()}
 }

 for(const [width,height]of [[1194,834],[390,844]]){
  const sample=await open(width,height);
  const {page,context}=sample;
  try{
   await choose(page);
   await page.locator('#researchArchive [data-tool="fees"]').click();
   await page.locator('#feeForm').waitFor();
   const values={buy:'10',sell:'9.5',qty:'1000',commission:'3',minimum:'5',stamp:'5',transfer:'0.1'};
   assert.equal(await page.locator('#feeForm input[name="commission"]').inputValue(),'');
   assert.equal(await page.locator('#feeBaseNet').count(),0);
   for(const [name,value]of Object.entries(values))await page.locator('#feeForm input[name="'+name+'"]').fill(value);
   await page.locator('#feeForm button[type="submit"]').click();
   assert.match(await page.locator('#feeBaseNet').innerText(),/-514\.95/);
   assert.match(await page.locator('#feeBreakEven').innerText(),/10\.0152/);
   await page.locator('#feeScenarioSell').fill('9');
   assert.equal(await page.locator('#feeScenarioNet').innerText(),'-1014.69');
   assert.equal(await page.locator('#feeScenarioDifference').innerText(),'-499.75');
   await navigate(page,'home');
   await navigate(page,'tools');
   assert.equal(await page.locator('#feeForm input[name="commission"]').inputValue(),'3');
   assert.equal(await page.locator('#feeScenarioSell').inputValue(),'9');
   await page.locator('#feeForm input[name="transfer"]').fill('');
   assert.equal(await page.locator('#feeBaseNet').count(),0);
   await page.locator('#feeForm input[name="transfer"]').fill('0');
   await page.locator('#feeForm button[type="submit"]').click();
   assert.match(await page.locator('#feeBaseNet').innerText(),/-514\.75/);
   assert.equal(await page.locator('#feeScenarioNet').innerText(),'-1014.50');
   await geometry(page);
   assert.deepEqual(sample.errors,[]);
   assert.deepEqual(sample.remote,[]);
   results.push({case:'stock-fee-sale-scenario',width,height,passed:true});
  }finally{await context.close()}
 }
 const sample=await open(1194,834,'independent-price-check');
 try{
  const {page,errors,remote}=sample;
  assert.match(await page.locator('.data-banner .warning').innerText(),/已暂停 1 只/);
  assert.equal(await page.locator('[data-horizon-card="000001.SZ"]').count(),0);
  assert.match(await page.locator('[data-horizon-card="600036.SS"] [data-candidate-price-audit]').innerText(),/已对价/);
  await page.locator('#searchInput').fill('000001');
  await page.locator('#searchResults [data-stock="000001.SZ"]').click();
  await page.getByRole('heading',{name:'行情源异常，暂停显示 K 线'}).waitFor();
  assert.equal(await page.locator('#researchArchive svg.price-chart').count(),0);
  assert.equal(await page.locator('[data-save-research]').isDisabled(),true);
  assert.match(await page.locator('[data-stock-price-audit]').innerText(),/开盘.*与腾讯日线不一致/);
  await navigate(page,'home');
  await page.locator('[data-tool="health"]').first().click();
  assert.match(await page.locator('#candidatePriceAudit').innerText(),/样本 2 只.*一致 1.*不一致 1/s);
  await navigate(page,'validation');
  assert.match(await page.locator('#horizonEvidence').innerText(),/中期.*20、40、60.*长期.*120/s);
  const ledger=JSON.parse(fs.readFileSync(path.join(root,'data/forward-study.json'),'utf8'));
  const registry=await page.locator('#forwardScoreStudy').innerText();
  if(ledger.batches.length)assert.ok(registry.includes('已登记 '+ledger.batches.length+' 个交易日'));
  else assert.match(registry,/等下一次有效的收盘数据/);
  assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
  results.push({case:'independent-price-integrity-and-study',passed:true});
 }finally{await sample.context.close()}
 const changed=await open(1194,834,'news-change');try{
  const {page,f,errors,remote}=changed;
  const lead=page.locator('[data-period-result="short"] strong');
  const before=await lead.innerText();
  assert.ok(['合成样本甲','合成样本乙'].includes(before));
  const symbol=before==='合成样本甲'?'600036.SS':'000001.SZ';
  const after=before==='合成样本甲'?'合成样本乙':'合成样本甲';
  const official={id:'1234567890',symbol,kind:'risk',title:'关于公司股票被实施退市风险警示的公告',
   sourceDate:through,observedAt:new Date(instant+1_000).toISOString(),
   url:'https://static.cninfo.com.cn/finalpage/'+through+'/1234567890.PDF'};
  f.disclosures={...f.disclosures,generatedAt:new Date(instant+2_000).toISOString(),events:[official]};
  await page.evaluate(()=>{globalThis.__newsTestOffset=20_000});
  await page.locator('button[data-refresh]').click();
  await page.locator('#liveNewsHome [data-news-impact="review"]').first().waitFor();
  assert.equal(await lead.innerText(),after);
  assert.match(await page.locator('#liveNewsHome').innerText(),/复核|暂缓/);
  assert.match(await page.locator('[data-news-priority="short"]').innerText(),/原先.*当前先看/);
  await screenshot(page,'official-news-priority-ipad');
  assert.ok(await page.locator('[data-horizon-card="'+symbol+'"]').count());
  await page.locator('#searchInput').fill(symbol.slice(0,6));
  await page.locator('#searchResults [data-stock="'+symbol+'"]').click();
  await page.locator('#liveDossierNews').waitFor();
  assert.match(await page.locator('#liveDossierNews').innerText(),/退市风险警示/);
  await navigate(page,'home');
  f.disclosures=null;
  await page.evaluate(()=>{globalThis.__newsTestOffset=40_000});
  await page.locator('button[data-refresh]').click();
  await page.waitForFunction(()=>/待|未|失败/.test(document.querySelector('#liveNewsStatus')?.innerText??''));
  assert.ok(await page.locator('#liveNewsHome').count());
  assert.equal(await page.locator('#liveNewsHome [data-news-impact="review"]').count(),0);
  assert.equal(await lead.innerText(),after);
  assert.match(await page.locator('#liveNewsHome').innerText(),/继续暂缓/);
  assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
  results.push({case:'official-news-priority-change-and-failed-refresh',passed:true});
 }finally{await changed.context.close()}
 const smallerPad=await open(1024,768);try{
  const {page,errors,remote}=smallerPad;
  await choose(page);
  await page.locator('svg.price-chart').waitFor();
  const stage=await page.locator('.dossier-chart-column').boundingBox(), card=await page.locator('.dossier-level-column').boundingBox();
  assert.ok(stage.width>=900&&card.y>=stage.y+stage.height-1);
  await assertStockChartGestures(page,'#researchArchive',{touch:true});
  await screenshot(page,'stock-chart-ipad-1024');
  await geometry(page);
  assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
  results.push({case:'stock-chart-ipad-1024',passed:true});
 }finally{await smallerPad.context.close()}
 const waiting=await open(1194,834,'stale');try{
  const {page,f}=waiting;
  const marketBefore=f.requests['market.json'];
  const firstStatus=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/data/status.json'));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await (await firstStatus).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(f.requests['market.json'],marketBefore);
  const initialStatus=f.requests['status.json'];
  const next=fixture('active');
  next.status.generatedAt=next.market.generatedAt=new Date(Date.parse(generatedAt)+30_000).toISOString();
  Object.assign(f,next);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.waitForLoadState('networkidle');
  assert.equal(f.requests['status.json'],initialStatus);
  await page.evaluate(()=>{window.__newsTestOffset=61_000;window.dispatchEvent(new Event('focus'))});
  await page.locator('[data-period-result="short"] strong').filter({hasText:'合成样本'}).waitFor();
  assert.equal(f.requests['market.json'],marketBefore+1);
  assert.match(await page.locator('.data-banner').innerText(),new RegExp('数据截止 '+through));
  assert.deepEqual(waiting.errors,[]);
  results.push({case:'closing-market-wait-recovers-on-new-publication',passed:true});
 }finally{await waiting.context.close()}
 const mixed=await open(1194,834,'opportunities-stale');try{
  const {page,f}=mixed;
  const initial=f.requests['market.json'];
  const reloading=['market.json','opportunities.json'].map(path=>page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/data/'+path)));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await Promise.all((await Promise.all(reloading)).map(response=>response.finished()));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(f.requests['market.json'],initial+1);
  assert.match(await page.locator('#horizonResults').innerText(),/无法完成判断/);
  f.recoveredOpportunityIndex=true;
  const checkedStatus=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/data/status.json'));
  await page.evaluate(()=>{window.__newsTestOffset=61_000;window.dispatchEvent(new Event('focus'))});
  await (await checkedStatus).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(f.requests['market.json'],initial+1);
  await page.evaluate(()=>{window.__newsTestOffset=301_000;window.dispatchEvent(new Event('focus'))});
  await page.locator('[data-period-result="short"] strong').filter({hasText:'合成样本'}).waitFor();
  assert.equal(f.requests['market.json'],initial+2);
  assert.deepEqual(mixed.errors,[]);
  results.push({case:'close-batch-recovers-after-index-publishes',passed:true});
 }finally{await mixed.context.close()}
 await assertBuyReminders({open,navigate,geometry,firstScreen,through,instant,calendar,results});
 const actual=await browser.newContext({viewport:{width:1194,height:834}});try{
  const page=await actual.newPage(),errors=[];await page.route(url=>url.href.startsWith(NEWS_URL+'?'),route=>route.fulfill({status:503,headers:{'access-control-allow-origin':'*'}}));page.on('pageerror',error=>errors.push(error.message));await page.goto(base+prefix,{waitUntil:'networkidle'});await page.locator('#searchInput').waitFor();await geometry(page);
  await previewFold(page,'real-home-ipad');
  const file=path.join(output,'screens','real-published-home.jpg');await page.screenshot({path:file,type:'jpeg',quality:72,fullPage:true});assert.deepEqual(errors,[]);console.log('PERSONAL_PREVIEW_IMAGE home '+fs.readFileSync(file).toString('base64'));results.push({case:'real-data-smoke',passed:true});
  if(published.generatedAt===dailySourceReview.marketGeneratedAt){
   assert.match(await page.locator('.data-banner').innerText(),/可判断 545/);
   assert.match(await page.locator('.data-banner .warning').innerText(),/27 只原可判断股票暂停筛选/);
   await page.locator('#searchInput').fill('000993');
   await page.locator('#searchResults [data-stock="000993.SZ"]').click();
   await page.getByRole('heading',{name:'行情源异常，暂停显示 K 线'}).waitFor();
   assert.equal(await page.locator('#researchArchive svg.price-chart').count(),0);
   assert.equal(await page.locator('[data-save-research]').isDisabled(),true);
   assert.match(await page.locator('.archive-horizon').innerText(),/暂停展示评分/);
   await page.locator('header nav [data-page="home"]').click();
   await page.locator('[data-tool="health"]').first().click();
   const audit=page.locator('.source-review');await audit.locator('summary').click();
   assert.match(await audit.innerText(),/三|腾讯、东方财富和新浪/);
   assert.deepEqual(errors,[]);
   results.push({case:'published-cross-source-quarantine',passed:true});
  }
 }finally{await actual.close()}
 console.log('PERSONAL_BROWSER_RESULTS '+JSON.stringify(results));
}finally{fs.writeFileSync(path.join(output,'browser-results.json'),JSON.stringify(results,null,2));await browser.close();await new Promise(resolve=>server.close(resolve))}
