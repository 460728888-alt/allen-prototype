import {readFile,readdir,writeFile,link,unlink,rename,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {activeData} from './workstation-health.mjs';
import {volumeRatio} from './workstation-watch.mjs';
import {chinaMinute,minuteFeedStatus} from './allen-prototype/allen-prototype-main/intraday-engine.js';
import {minuteEndpoints,parseMinutePayload} from './allen-prototype/allen-prototype-main/intraday-source.js';

const root=fileURLToPath(new URL('.',import.meta.url)),folder=join(root,'workstation-private','paper-sim');
const json=async p=>JSON.parse(await readFile(p,'utf8'));
async function optional(p){try{return await json(p)}catch(e){if(e.code==='ENOENT')return null;throw e}}
const cents=n=>Math.round(Number(n)*100);
const money=n=>(n/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const symbolOK=s=>/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(s);

async function save(name,doc,replace=false){
  const path=join(folder,name),tmp=join(folder,randomUUID()+'.tmp');
  await writeFile(tmp,JSON.stringify(doc),{flag:'wx'});
  if(replace){await rename(tmp,path);return doc}
  try{await link(tmp,path)}catch(e){if(e.code!=='EEXIST')throw e}finally{await unlink(tmp)}
  return json(path);
}

async function account(){
  const a=await optional(join(folder,'session.json'));
  if(!a)return null;
  if(a.schema!==1||a.id!=='paper-50000-'+a.session||!/^\d{4}-\d\d-\d\d$/.test(a.session)||a.cashCents!==5000000||
    a.perStockCents!==1000000||a.feeBps!==10||a.maxPremiumBps!==200||a.volumeMultiple!==1.3||a.holdToClose!==true||
    !Number.isFinite(Date.parse(a.openedAt))||a.candidates.length>5||new Set(a.candidates.map(p=>p.symbol)).size!==a.candidates.length||
    a.candidates.some(p=>!symbolOK(p.symbol)||!Number.isSafeInteger(p.previousCloseCents)||p.previousCloseCents<=0))throw Error('Invalid simulation mandate');
  return a;
}

async function start(){
  await mkdir(folder,{recursive:true});
  if(await account())return;
  const dir=await activeData(root);
  const [calendar,status,market]=await Promise.all(['calendar','status','market'].map(k=>json(join(dir,k+'.json'))));
  const now=Date.now(),local=chinaMinute(now);
  const session=calendar.sessions.find(d=>d>local.date||d===local.date&&local.minute<900);
  const origin=calendar.sessions[calendar.sessions.indexOf(session)-1],version='conditional-stock-rank-v1';
  if(!session||session<calendar.validFrom||session>calendar.validThrough||status.dataThrough!==origin||
    status.closingCheck?.date!==origin||market.dataThrough!==origin||market.generatedAt!==status.generatedAt)throw Error('Closing release unavailable for this session');
  const raw=await readFile(join(root,'workstation-private','model-audits','forward-'+version+'-'+origin+'.json'));
  const frozen=JSON.parse(raw),seal=Date.parse(frozen.asOf);
  if(frozen.version!==version||frozen.origin!==origin||frozen.marketGeneratedAt!==market.generatedAt||
    !Number.isFinite(seal)||seal<Date.parse(origin+'T15:05:00+08:00')||seal>=Date.parse(session+'T09:15:00+08:00')||seal>now||
    frozen.predictions.length!==frozen.stocks||new Set(frozen.predictions.map(r=>r.symbol)).size!==frozen.stocks)throw Error('Invalid pre-opening ranking');
  const stocks=new Map(market.stocks.filter(s=>s.generatedAt===status.generatedAt&&s.dataThrough===origin&&s.data?.dataThrough===origin&&
    s.data.state==='ok'&&s.data.priceBasis==='judgment_day_raw'&&s.source?.closingCheck?.date===origin&&s.source.closingCheck.state==='match'&&s.price>0).map(s=>[s.symbol,s]));
  const order=frozen.predictions.filter(r=>symbolOK(r.symbol)&&stocks.has(r.symbol)&&r.direction===1&&r.rankScore>=.5&&r.rankScore<=1&&
    Math.abs(stocks.get(r.symbol).price-r.close)<=.005).sort((a,b)=>b.rankScore-a.rankScore||a.symbol.localeCompare(b.symbol));
  const candidates=order.slice(0,5).filter(r=>order.length<=5||r.rankScore>order[5].rankScore).map(r=>({
    symbol:r.symbol,name:stocks.get(r.symbol).name,previousCloseCents:cents(r.close),rankScore:r.rankScore}));
  await save('session.json',{schema:1,id:'paper-50000-'+session,session,origin,openedAt:new Date(now).toISOString(),
    cashCents:5000000,perStockCents:1000000,feeBps:10,maxPremiumBps:200,volumeMultiple:1.3,holdToClose:true,
    sourceVersion:version,sourceAsOf:frozen.asOf,sourceSha256:createHash('sha256').update(raw).digest('hex'),candidates});
}

const fillName=(a,s)=>'fill-'+a.session+'-'+s+'.json';
const closeName=a=>'close-'+a.session+'.json';
export const fee=(value,bps)=>Math.ceil(value*bps/10000);
export function sizeOrder(a,p,askCents,depth){
  // A displayed volume unit represents at least one share. Never multiply an unverified book unit.
  if(!Number.isSafeInteger(askCents)||askCents<=0||!Number.isSafeInteger(depth)||depth<=0)return 0;
  let shares=Math.floor(Math.min(depth,a.perStockCents/askCents)/100)*100;
  while(shares>0&&shares*askCents+fee(shares*askCents,a.feeBps)>a.perStockCents)shares-=100;
  return shares>=(/^68[89]/.test(p.symbol)?200:100)?shares:0;
}
function stamp(s){
  const m=/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(s??'');
  return m?Date.parse(m.slice(1,4).join('-')+'T'+m.slice(4).join(':')+'+08:00'):NaN;
}
export function examine(a,p,body,calendar,at){
  const ep=minuteEndpoints(p.symbol),q=body?.data?.[ep.raw]?.qt?.[ep.raw];
  const bars=parseMinutePayload(body,ep,'tencent',at).bars.filter(b=>b.date===a.session),last=bars.at(-1);
  const ts=stamp(q?.[30]),price=cents(q?.[3]),ask=cents(q?.[19]),bid=cents(q?.[9]),depth=Number(q?.[20]);
  if(chinaMinute(at).date!==a.session||!minuteFeedStatus({calendar,now:at,latest:last}).canJudge||q?.[2]!==ep.code||
    !Number.isFinite(ts)||ts<Date.parse(a.openedAt)||ts<last.end||ts>at||at-ts>90000||
    ![price,ask,bid].every(n=>Number.isSafeInteger(n)&&n>0)||bid>ask||cents(q[4])!==p.previousCloseCents)
    return {reason:'quote_unverified'};
  const mark={priceCents:price,quoteAt:new Date(ts).toISOString()};
  if(!Number.isSafeInteger(depth)||depth<=0)return {reason:'no_offer',mark};
  const cap=Math.floor(p.previousCloseCents*(10000+a.maxPremiumBps)/10000);
  const open=cents(q[5]);
  if([price,ask,cents(last.close)].some(n=>n<p.previousCloseCents||n>cap)||!Number.isSafeInteger(open)||open>cap||open<=0)
    return {reason:'price_outside_range',mark};
  const ratio=volumeRatio(bars);
  if(ratio===null||ratio<a.volumeMultiple)return {reason:'volume_below_rule',mark};
  const shares=sizeOrder(a,p,ask,depth);
  if(!shares)return {reason:'size_below_lot',mark};
  const gross=shares*ask;
  return {reason:'eligible',mark,fill:{account:a.id,session:a.session,symbol:p.symbol,name:p.name,
    at:new Date(at).toISOString(),quoteAt:mark.quoteAt,source:'Tencent best ask',askCents:ask,displayedDepth:depth,
    shares,grossCents:gross,feeCents:fee(gross,a.feeBps),minuteEnd:new Date(last.end).toISOString(),volumeRatio:ratio}};
}
async function ledger(a){
  const files=await Promise.all(a.candidates.map(p=>optional(join(folder,fillName(a,p.symbol)))));
  const fills=[];
  for(const [i,f] of files.entries()){
    if(!f)continue;
    const ts=Date.parse(f.quoteAt),recorded=Date.parse(f.at),cutoff=Date.parse(a.session+'T14:57:00+08:00');
    if(f.account!==a.id||f.session!==a.session||f.symbol!==a.candidates[i].symbol||
      !Number.isFinite(ts)||!Number.isFinite(recorded)||ts<Date.parse(a.openedAt)||ts>recorded||recorded-ts>90000||recorded>=cutoff||
      f.shares!==sizeOrder(a,a.candidates[i],f.askCents,f.displayedDepth)||f.shares<=0||f.grossCents!==f.shares*f.askCents||
      f.feeCents!==fee(f.grossCents,a.feeBps))throw Error('Fill ledger mismatch');
    fills.push(f);
  }
  return fills;
}
export function valueAccount(a,fills,marks){
  const fees=fills.reduce((n,f)=>n+f.feeCents,0),cash=a.cashCents-fills.reduce((n,f)=>n+f.grossCents+f.feeCents,0);
  if(cash<0||new Set(fills.map(f=>f.symbol)).size!==fills.length)throw Error('Inconsistent simulated balance');
  const positions=fills.map(f=>({...f,mark:marks[f.symbol]??null}));
  const known=positions.every(p=>Number.isSafeInteger(p.mark?.priceCents)&&p.mark.priceCents>0);
  const mv=known?positions.reduce((n,p)=>n+p.shares*p.mark.priceCents,0):null;
  return {session:a.session,initialCents:a.cashCents,cashCents:cash,feesCents:fees,positions,marketValueCents:mv,
    equityCents:known?cash+mv:null,pnlCents:known?cash+mv-a.cashCents:null};
}
async function fetchQuote(p){
  const res=await fetch(minuteEndpoints(p.symbol).tencent+'&_='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(5000)});
  if(!res.ok)throw Error('Quote HTTP '+res.status);
  return res.json();
}
async function trade(a,calendar){
  const today=chinaMinute(Date.now());
  if(today.date!==a.session||!calendar.sessions.includes(today.date)||minuteFeedStatus({calendar,now:Date.now()}).state==='outside_session')return;
  const previous=await ledger(a),held=new Set(previous.map(f=>f.symbol)),marks={},checks=[];
  await Promise.all(a.candidates.map(async p=>{
    let result;
    try{result=examine(a,p,await fetchQuote(p),calendar,Date.now())}catch{result={reason:'quote_unavailable'}}
    if(result.mark)marks[p.symbol]=result.mark;
    if(!held.has(p.symbol)&&result.fill){
      const now=Date.now();
      if(now-Date.parse(result.fill.quoteAt)<=90000&&minuteFeedStatus({calendar,now}).state!=='outside_session'){
        await save(fillName(a,p.symbol),result.fill);
      }
    }
    checks.push({symbol:p.symbol,reason:held.has(p.symbol)?'held':result.reason});
  }));
  const balance=valueAccount(a,await ledger(a),marks);
  await save('last-tick.json',{account:a.id,at:new Date().toISOString(),checks,...balance},true);
}

async function publishedMarks(a,fills,dir){
  const st=await json(join(dir,'status.json'));
  const generated=Date.parse(st.generatedAt),end=Date.parse(a.session+'T15:00:00+08:00');
  if(st.dataThrough!==a.session||st.closingCheck?.date!==a.session||!Number.isFinite(generated)||generated<end||generated>Date.now())return {};
  const market=await json(join(dir,'market.json'));
  if(market.generatedAt!==st.generatedAt||market.dataThrough!==a.session)return {};
  const bySymbol=new Map(market.stocks.map(s=>[s.symbol,s])),marks={};
  for(const f of fills){
    const s=bySymbol.get(f.symbol),c=s?.source?.closingCheck;
    if(s?.generatedAt===st.generatedAt&&s.dataThrough===a.session&&s.data?.state==='ok'&&s.data.priceBasis==='judgment_day_raw'&&
      c?.state==='match'&&c.date===a.session&&Number.isFinite(s.price)&&s.price>0)marks[f.symbol]={priceCents:cents(s.price),source:'checked close',batch:st.generatedAt};
  }
  return marks;
}
export function dualClose(a,p,qq,sina,now){
  const ep=minuteEndpoints(p.symbol),q=qq?.data?.[ep.raw]?.qt?.[ep.raw];
  const match=new RegExp('^var hq_str_'+ep.raw+'="([^"]+)";?$').exec(sina.trim());
  const row=match?.[1].split(','),t=stamp(q?.[30]);
  const u=row?Date.parse(row[30]+'T'+row[31]+'+08:00'):NaN,close=Date.parse(a.session+'T15:00:00+08:00');
  const price=cents(q?.[3]);
  if(qq?.code!==0||q?.[2]!==ep.code||row?.[30]!==a.session||!Number.isFinite(t)||!Number.isFinite(u)||
    chinaMinute(t).date!==a.session||Math.min(t,u)<close||Math.max(t,u)>now||!Number.isSafeInteger(price)||price<=0||
    cents(row[3])!==price||cents(q[4])!==p.previousCloseCents||cents(row[2])!==p.previousCloseCents)return null;
  return {priceCents:price,source:'Tencent + Sina close',quoteAt:new Date(t).toISOString(),secondQuoteAt:new Date(u).toISOString()};
}
async function closing(a,dir){
  if(Date.now()<Date.parse(a.session+'T15:00:00+08:00'))return null;
  const prior=await optional(join(folder,closeName(a)));
  if(prior)return prior;
  const fills=await ledger(a);
  const marks=fills.length?await publishedMarks(a,fills,dir):{};
  if(fills.some(f=>!marks[f.symbol])&&chinaMinute(Date.now()).date>a.session){
    const releases=join(root,'workstation-private','market-releases');
    for(const r of (await readdir(releases,{withFileTypes:true})).filter(r=>r.isDirectory()&&/^\d{8}T\d{12}Z$/.test(r.name)).reverse()){
      Object.assign(marks,await publishedMarks(a,fills,join(releases,r.name,'data')));
      if(fills.every(f=>marks[f.symbol]))break;
    }
  }
  await Promise.all(fills.filter(f=>!marks[f.symbol]).map(async f=>{
    const p=a.candidates.find(p=>p.symbol===f.symbol),raw=minuteEndpoints(p.symbol).raw;
    try{
      const [qq,sina]=await Promise.all([fetchQuote(p),fetch('https://hq.sinajs.cn/list='+raw,
        {cache:'no-store',headers:{Referer:'https://finance.sina.com.cn/'},signal:AbortSignal.timeout(5000)}).then(async r=>r.ok?new TextDecoder('gbk').decode(await r.arrayBuffer()):'')]);
      const mark=dualClose(a,p,qq,sina,Date.now());if(mark)marks[f.symbol]=mark;
    }catch{/* The verified closing release can still settle this holding later. */}
  }));
  const balance=valueAccount(a,fills,marks);
  if(balance.equityCents===null)return null;
  return save(closeName(a),{account:a.id,closedAt:new Date().toISOString(),...balance});
}
export async function paperTick(){
  const a=await account();if(!a)return null;
  if(await optional(join(folder,closeName(a))))return;
  const dir=await activeData(root),calendar=await json(join(dir,'calendar.json'));
  await trade(a,calendar);
  await closing(a,dir);
}
export async function paperReport(){
  const a=await account();if(!a)return null;
  const closed=await optional(join(folder,closeName(a)));
  if(closed)return {state:'closed',...closed};
  const tick=await optional(join(folder,'last-tick.json'));
  const marks=Object.fromEntries((tick?.positions||[]).filter(p=>p.mark).map(p=>[p.symbol,p.mark]));
  return {state:Date.now()>=Date.parse(a.session+'T15:00:00+08:00')?'pending_close':'running',
    openedAt:a.openedAt,markedAt:tick?.at??null,checks:tick?.checks??[],...valueAccount(a,await ledger(a),marks)};
}
export function closingEvent(a,v,now){
  if(v.equityCents===null||now<Date.parse(a.session+'T15:00:00+08:00'))return null;
  return {key:'paperclose:'+a.session,title:a.session+' 收盘 · 5 万元模拟账户',
    body:'总资产 '+money(v.equityCents)+' 元，现金 '+money(v.cashCents)+' 元，持仓市值 '+money(v.marketValueCents)+
      ' 元。相对初始资金盈亏 '+(v.pnlCents>=0?'+':'')+money(v.pnlCents)+' 元（'+(100*v.pnlCents/a.cashCents).toFixed(2)+'%），已计模拟费用 '+money(v.feesCents)+
      ' 元。'+(v.positions.length?'持仓 '+v.positions.map(p=>p.name+' '+p.shares+' 股').join('、')+'。':'本轮没有模拟成交。'),expires:now+300000};
}
export async function paperChat(){
  const a=await account();if(!a||Date.now()<Date.parse(a.session+'T15:00:00+08:00'))return [];
  const v=await optional(join(folder,closeName(a)))??await closing(a,await activeData(root));
  if(v)return [closingEvent(a,v,Date.now())].filter(Boolean);
  if(Date.now()<Date.parse(a.session+'T15:05:00+08:00'))return [];
  const pending=valueAccount(a,await ledger(a),{});
  return [{key:'paperpending:'+a.session,title:a.session+' 模拟盘已收盘，正在核验收盘价',
    body:'已记录 '+pending.positions.length+' 笔模拟买入，现金 '+money(pending.cashCents)+' 元。收盘总资产核准后再发。',expires:Date.now()+300000}];
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv[2]==='--start'){await start();await paperTick()}
  else if(process.argv[2]==='--tick')await paperTick();
  else if(process.argv[2]!=='--status')throw Error('Unknown paper mode');
  console.log(JSON.stringify(await paperReport()));
}
