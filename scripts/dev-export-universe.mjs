import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const out=resolve(process.argv[2]);
const site='https://460728888-alt.github.io/allen-prototype/';
const sourceCommit=process.env.SOURCE_COMMIT;
assert.match(sourceCommit,/^[a-f0-9]{40}$/);
const files=new Map();
for(const name of ['data/universe/manifest.json','data/universe/snapshot.json','data/universe/relations.json','data/calendar.json']){
  files.set(name,await readFile(name));
}
const json=name=>JSON.parse(files.get(name).toString('utf8'));
const manifest=json('data/universe/manifest.json'), snap=json('data/universe/snapshot.json');
const status=JSON.parse(await readFile('data/status.json','utf8'));
const publishedStatus=Object.fromEntries(['schema','state','generatedAt','dataThrough','expectedThrough'].map(k=>[k,status[k]]));
files.set('data/status.json',Buffer.from(JSON.stringify(publishedStatus),'utf8'));
// Preserve the canonical byte streams verified by the production loader.
for(const name of ['snapshot','relations']){
  const content=files.get('data/universe/'+name+'.json');
  assert.equal(createHash('sha256').update(content).digest('hex'),manifest.assets[name].sha256);
  assert.equal(content.length,manifest.assets[name].bytes);
}
const encoded=Object.fromEntries([...files].map(([key,bytes])=>[key,bytes.toString('base64')]));
const bundle=await build({entryPoints:['universe-app.js'],bundle:true,format:'iife',platform:'browser',charset:'utf8',
  minify:false,legalComments:'inline',write:false,target:['safari16.4','chrome112']});
const script=bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script');
const css=await readFile('universe.css','utf8');
const scaffold=await readFile('universe.html','utf8');
const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'long',timeStyle:'short',hourCycle:'h23'}).format(new Date(manifest.generatedAt));
await mkdir(out,{recursive:true});
const htmlName='A-Share-Universe.html',file=join(out,htmlName);
const banner='<header class="offline-strip"><strong>离线星图</strong><span>收盘 '+snap.dataThrough+' · '+snap.stocks.length+' 只真实样本 · 文件内数据固定</span></header>';
const adapter=`(() => {
  const sources=JSON.parse(document.getElementById('offline-resources').textContent);
  const base=new URL(document.baseURI);
  const prefix=base.pathname;
  // Only service embedded data. Loading an offline copy never sends HTTP requests.
  globalThis.fetch=async (input, init={})=>{
    if(init.signal?.aborted)throw new DOMException('Aborted','AbortError');
    const url=new URL(typeof input==='string'?input:input.url??String(input),base);
    const key=url.origin===base.origin && url.pathname.startsWith(prefix)?url.pathname.slice(prefix.length):'';
    const file=Object.hasOwn(sources,key)?sources[key]:null;
    if(file===null)return new Response('Offline snapshot',{status:503});
    const bytes=Uint8Array.from(atob(file),character=>character.charCodeAt(0));
    return new Response(bytes,{status:200,headers:{'Content-Type':'application/json; charset=utf-8'}});
  };
  const app=document.getElementById('universe');
  const update=()=>{
    document.documentElement.classList.toggle('offline-ready',['ready','stale','unverified'].includes(app.dataset.state));
    const link=document.getElementById('universeDossier'),symbol=app.dataset.selected;
    if(!link||!symbol||!/^[0-9]{6}[.](SS|SZ|BJ)$/.test(symbol))return;
    const url=new URL('#searchInput',base).href;
    const text='到原网站搜索 '+symbol.slice(0,6)+' ↗';
    if(link.href!==url)link.href=url;
    if(link.textContent!==text)link.textContent=text;
    link.title='打开现有网站首页，在搜索框输入 '+symbol.slice(0,6)+' 查看个股档案';
  };
  new MutationObserver(update).observe(app,{attributes:true,attributeFilter:['data-state','data-selected'],childList:true,subtree:true});
  update();
})();`;
const extraStyle='.offline-strip{align-items:center;display:flex;flex-flow:row wrap;gap:.45rem 1rem;background:#10293b;color:#eff9ff;border-bottom:1px solid #366077;font:500 14px/1.5 system-ui,sans-serif;padding:9px clamp(12px,3vw,40px)}.offline-strip a{color:#9fe0d5;margin-inline-start:auto}.offline-fallback{padding:1rem clamp(12px,3vw,40px);font:500 16px/1.6 system-ui,sans-serif;color:#dcedef}.offline-fallback img{display:block;width:min(100%,1194px);height:auto}.offline-ready .offline-fallback{display:none}';
function page(fallback){
  const panel=fallback?'<section class="offline-fallback"><h2>A股星图 · '+snap.dataThrough+'</h2><p>如果文件预览只显示图片，可在浏览器中打开此 HTML 使用搜索、缩放和回放。也可查看压缩包内的两张截图。</p><img src="data:image/jpeg;base64,'+fallback+'" alt="收盘日股票关系星图实际截图"></section>':'';
  return scaffold.replace('<head>','<head><base href="'+site+'">')
   .replace(/<link rel="stylesheet" href="\.\/universe\.css">/,'<style>'+css+extraStyle+'</style>')
   .replace('<body>','<body>'+banner+panel+'<noscript><style>#universe{display:none}</style></noscript>')
   .replace('<script type="module" src="./universe-app.js"></script>',()=>'<script type="application/json" id="offline-resources">'+JSON.stringify(encoded)+'</script><script>'+adapter+'</script><script>'+script+'</script>');
}
await writeFile(file,page(''));
const chrome=await chromium.launch(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{});
const results={};
async function navigateOffline(context){
  const requests=[],errors=[];
  const page=await context.newPage();
  page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url())});
  page.on('pageerror',err=>errors.push(err.message));
  await page.route(/^https?:/,route=>route.abort('internetdisconnected'));
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(()=>['ready','stale','unverified'].includes(document.querySelector('#universe')?.dataset.state)&&Number(document.querySelector('#universeCanvas')?.dataset.visibleNodes)>0,null,{timeout:15000});
  return {page,requests,errors};
}
try{
  const c=await chrome.newContext({viewport:{width:1194,height:834},hasTouch:true,deviceScaleFactor:1,locale:'zh-CN',offline:true});
  let {page:p,requests,errors}=await navigateOffline(c);
  assert.equal(await p.locator('#universe').getAttribute('data-date'),snap.dataThrough);
  const glyph=await p.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=56;canvas.height=56;
    const c=canvas.getContext('2d',{willReadFrequently:true});c.font='42px '+getComputedStyle(document.querySelector('h1')).fontFamily;
    function mask(letter){c.clearRect(0,0,56,56);c.fillText(letter,0,45);return [...c.getImageData(0,0,56,56).data]}
    const a=mask('股'),b=mask('图');return b.filter((n,i)=>Math.abs(n-a[i])>50).length>20;
  });
  assert.equal(glyph,true,'Chinese font missing in offline preview screenshots');
  const overview=await p.screenshot({path:join(out,'01-Overview.jpg'),type:'jpeg',quality:90});
  const candidate=snap.stocks.find(stock=>stock.symbol==='600438.SS')??snap.stocks[0];
  await p.locator('#universeSearch').fill(candidate.symbol.slice(0,6));
  await p.locator('#universeResults button[data-symbol="'+candidate.symbol+'"]').click();
  await p.waitForFunction(sym=>document.querySelector('#universeCanvas')?.dataset.selected===sym,candidate.symbol);
  assert.ok((await p.locator('#universeInspector').innerText()).includes(candidate.name));
  const dossier=await p.locator('#universeDossier').evaluate(a=>a.href);
  assert.equal(dossier,new URL('#searchInput',site).href);
  assert.ok((await p.locator('#universeDossier').innerText()).includes(candidate.symbol.slice(0,6)));
  const anchors=await p.locator('a[href]').evaluateAll(els=>els.map(el=>el.href));
  assert.ok(!anchors.some(href=>href.startsWith(site+'universe.html')));
  assert.equal(await p.locator('.brand').evaluate(a=>a.href),site);
  await p.screenshot({path:join(out,'02-Stock-Relations.jpg'),type:'jpeg',quality:90});
  await p.locator('button[data-mode="events"]').click();
  const range=p.locator('#universeDate');await range.focus();await range.press('Home');
  await p.waitForFunction(()=>document.querySelector('#universe')?.dataset.historical==='true');
  assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
  Object.assign(results,{state:await p.locator('#universe').getAttribute('data-state'),offlineRequests:requests.length,
    replay:true,stock:candidate.symbol,dossier,realChineseGlyphs:glyph});
  await c.close();
  await writeFile(file,page(overview.toString('base64')));
  const final=await chrome.newContext({viewport:{width:1024,height:768},hasTouch:true,offline:true});
  const checked=await navigateOffline(final);assert.deepEqual(checked.requests,[]);assert.deepEqual(checked.errors,[]);
  assert.equal(await checked.page.locator('.offline-fallback').isVisible(),false);await final.close();
  const limited=await chrome.newContext({viewport:{width:390,height:844},javaScriptEnabled:false,offline:true});
  const staticPage=await limited.newPage();await staticPage.goto(pathToFileURL(file).href);
  assert.ok(await staticPage.locator('.offline-fallback img').isVisible());await limited.close();
  const live=await chrome.newContext({viewport:{width:1194,height:834},locale:'zh-CN'});
  try {
    const current=await live.newPage();
    await current.goto(site+'#searchInput',{waitUntil:'domcontentloaded'});
    await current.locator('#searchInput').fill(candidate.symbol.slice(0,6));
    const button=current.locator('#searchResults [data-stock="'+candidate.symbol+'"]').first();
    await button.click();
    await current.locator('#researchArchive').waitFor();
    assert.ok((await current.locator('#researchArchive').innerText()).includes(candidate.symbol));
    results.currentPublicHomeSearchVerifiedAt=new Date().toISOString();
  }finally{await live.close()}
}finally{await chrome.close()}
const instructions=[
 'Allen A股星图｜离线查看', '',
 '收盘日期 '+snap.dataThrough+'，快照生成于北京时间 '+time+'。样本 '+snap.stocks.length+' 只。', '',
 '1. 解压 A-Share-Universe.zip，在浏览器打开 A-Share-Universe.html。搜索、拖动缩放、股票关系、公告摘录和历史回放在文件内运行。',
 '2. 在 iPad「文件」里轻点 HTML 后，如果只显示图片或文字，这是文件预览器的脚本限制。可以直接看 01-Overview.jpg 和 02-Stock-Relations.jpg，互动功能请在支持本地 HTML 的浏览器中打开随包文件。',
 '3. 文件不会自动下载新数据。点击「到原网站搜索」会打开已有的机会首页。在「搜索已发布股票」输入标明的六位代码，再点股票名称进入档案。访问原网站和原始公告需要联网。个人股票池、笔记和持仓不包含在这份文件里。',
 '', '现有机会首页 '+site, '', '构建来源 https://github.com/460728888-alt/allen-prototype/commit/'+sourceCommit
].join('\n')+'\n';
assert.ok(!instructions.includes('在线星图'));
await writeFile(join(out,'READ-ME.txt'),instructions);
const metadata={title:'A股星图 · 离线版',dataThrough:snap.dataThrough,sourceCommit,generatedAt:manifest.generatedAt,
  stocks:snap.stocks.length,marketGeneratedAt:manifest.marketGeneratedAt,assets:manifest.assets,checked:results,
  offlineHtmlSha256:createHash('sha256').update(await readFile(file)).digest('hex')};
await writeFile(join(out,'preview.json'),JSON.stringify(metadata,null,2)+'\n');
execFileSync('zip',['-q','-9','A-Share-Universe.zip',htmlName,'01-Overview.jpg','02-Stock-Relations.jpg','READ-ME.txt','preview.json'],{cwd:out});
console.log('UNIVERSE_OFFLINE_PREVIEW='+JSON.stringify(metadata));
