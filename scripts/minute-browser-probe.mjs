import fs from 'node:fs';
import {chromium} from 'playwright';
import {minuteEndpoints} from '../intraday-source.js';
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1194,height:834}});
const errors=[];
page.on('console',message=>{if(message.type()==='error')errors.push(message.text().slice(0,320))});
await page.goto('https://460728888-alt.github.io/allen-prototype/',{waitUntil:'domcontentloaded'});
const providers=minuteEndpoints('600036.SS');
const results=await page.evaluate(async urls=>Object.fromEntries(await Promise.all(Object.entries(urls).map(async([name,url])=>{
 try{
  const response=await fetch(url,{mode:'cors',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)});
  return [name,{state:response.ok?'readable_in_browser':'http_error',http:response.status}];
 }catch(error){return [name,{state:'not_readable_in_browser',error:error.name}]}
}))),{tencent:providers.tencent,eastmoney:providers.eastmoney});
const result={origin:new URL(page.url()).origin,results,errors:errors.filter(x=>/cross-origin|CORS|finance.qq.com|eastmoney/i.test(x)).slice(0,10)};
console.log('MINUTE_BROWSER_PROBE '+JSON.stringify(result));
fs.writeFileSync('minute-evidence/browser-probe.json',JSON.stringify(result,null,2)+'\n');
await browser.close();
