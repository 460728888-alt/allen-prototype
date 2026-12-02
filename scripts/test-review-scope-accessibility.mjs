import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const require=createRequire(import.meta.url), root=process.cwd(), mount='/allen-prototype/';
const rules=['wcag2a','wcag2aa','wcag21a','wcag21aa'];
const axePath=require.resolve('axe-core/axe.min.js');
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
const srv=createServer(async(req,res)=>{
  try {
    const name=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
    if(!name.startsWith(mount))throw Error('wrong mount');
    const file=path.resolve(root,name.slice(mount.length)||'index.html');
    if(!file.startsWith(root+path.sep))throw Error('wrong path');
    const data=await fs.readFile(file);
    res.writeHead(200,{'content-type':(types[path.extname(file)]||'application/octet-stream')+';charset=UTF-8','cache-control':'no-store'}).end(data);
  }catch{res.writeHead(404).end()}
});
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+srv.address().port+mount;
const raw=await fs.readFile('data/buy-reminders.json','utf8');
const feed=JSON.parse(raw), at=JSON.parse(await fs.readFile('data/universe/manifest.json','utf8')).generatedAt;
const output='test-results/scoped-accessibility';
await fs.mkdir(output,{recursive:true});
const browser=await chromium.launch();
const report={schema:1,source:process.env.CANDIDATE_SHA,through:feed.dataThrough,actualFeedSha256:createHash('sha256').update(raw).digest('hex'),
  engine:browser.version(),axe:require('axe-core/package.json').version,tags:rules,records:[]};
async function scan(page,label,selector,size,recordId){
  const area=page.locator(selector);assert.equal(await area.count(),1,selector);await area.waitFor({state:'visible'});
  await page.addScriptTag({path:axePath});
  const result=await page.evaluate(async({selector,tags})=>{
    const scan=await window.axe.run({include:[[selector]]},{runOnly:{type:'tag',values:tags},resultTypes:['violations','incomplete','passes','inapplicable'],reporter:'v2'});
    const issue=rule=>({id:rule.id,impact:rule.impact,description:rule.help,url:rule.helpUrl,
      nodes:rule.nodes.map(n=>{
        const el=document.querySelector(n.target.at(-1));
        const trail=[];
        for(let curr=el;curr&&trail.length<9;curr=curr.parentElement){
          const css=getComputedStyle(curr);
          trail.push({node:curr.tagName.toLowerCase()+'.'+[...curr.classList].slice(0,3).join('.'),fg:css.color,bg:css.backgroundColor,image:css.backgroundImage,display:css.display});
          if(css.backgroundColor.startsWith('rgb('))break;
        }
        return {target:n.target,html:n.html,summary:n.failureSummary,trail,
          reasons:[...n.any,...n.all,...n.none].map(c=>({id:c.id,data:c.data,message:c.message}))};
      })});
    return {violations:scan.violations.map(issue),incomplete:scan.incomplete.map(issue),passes:scan.passes.map(r=>r.id),inapplicable:scan.inapplicable.length};
  },{selector,tags:rules});
  const row={label,selector,size,recordId,...result};report.records.push(row);
  console.log('REVIEW_AXE_SCOPE='+JSON.stringify({label,selector,size,recordId,passes:row.passes.length,incomplete:row.incomplete,violations:row.violations}));
}
try{
  for(const size of [{width:1194,height:834},{width:390,height:844}]){
    const context=await browser.newContext({viewport:size,hasTouch:true,locale:'zh-CN',reducedMotion:'reduce',deviceScaleFactor:1});
    try{
      const page=await context.newPage();await page.clock.setFixedTime(new Date(at));
      await page.goto(base,{waitUntil:'domcontentloaded'});
      const lead=page.locator('#buyReminders [data-review-lead]');
      await lead.waitFor({state:'visible'});
      const id=await lead.getAttribute('data-review-id');
      const original=feed.ledger.records.find(row=>row.id===id);
      assert.ok(original, 'genuine published lead needed: '+id);
      await scan(page,'waiting card with closed drawers','#buyReminders',size,id);
      const history=page.locator('#buyReminderHistory summary');
      await history.click();
      await scan(page,'waiting and open history','#buyReminders',size,id);
      await history.click();
      await scan(page,'coverage summary','.home-data-banner',size,id);
      const coverage=page.locator('.home-data-banner details').filter({has:page.locator('[data-scope-count="requested"]')});
      await coverage.locator('summary').click();
      await scan(page,'expanded counts, excluded sources and causes','.home-data-banner',size,id);
      await lead.locator('[data-open-reminder]').click();
      const dossier=page.locator('#dossierBuyReminder');await dossier.waitFor();
      assert.equal(await dossier.getAttribute('data-dossier-buy-reminder'),id);
      const level=dossier.locator('[data-review-invalidation]');await level.waitFor();
      assert.ok((await level.innerText()).includes(original.invalidation.toFixed(2)));
      await scan(page,'immutable dossier','#dossierBuyReminder',size,id);
      const disclosures=dossier.locator('details');
      if(await disclosures.count()){
        await disclosures.evaluateAll(els=>els.forEach(el=>{el.open=true}));
        await scan(page,'expanded original evidence','#dossierBuyReminder',size,id);
      }
      await page.locator('[data-reminder-evidence]').click();
      await page.locator('#reminderEvidence[data-reminder-evidence-state="current"]').waitFor();
      await scan(page,'validation centre','#reminderEvidence',size,id);
      const evidenceDetails=page.locator('#reminderEvidence details');if(await evidenceDetails.count()){
        await evidenceDetails.evaluateAll(els=>els.forEach(el=>{el.open=true}));
        await scan(page,'validation centre expanded','#reminderEvidence',size,id);
      }
    }finally{await context.close()}
  }
}finally{
  await fs.writeFile(output+'/report.json',JSON.stringify(report,null,2));
  await browser.close();await new Promise(r=>srv.close(r));
}
const violations=report.records.reduce((n,r)=>n+r.violations.length,0);
const incomplete=report.records.reduce((n,r)=>n+r.incomplete.length,0);
console.log('REVIEW_AXE_RESULT='+JSON.stringify({scans:report.records.length,violations,incomplete,through:feed.dataThrough,engine:report.engine,axe:report.axe}));
assert.ok(report.records.length>=12);
assert.equal(violations,0,'See per-selector REVIEW_AXE_SCOPE and report.json for all failures');
