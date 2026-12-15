// The homepage reads booked simulation totals only. Quotes never create positions.
import {readSecond} from './paper-pair.js?v=1';
import {replayPaper} from './paper-quotes.js?v=5';
const money=v=>Number.isSafeInteger(v)?(v/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const state=d=>d.state==='closed'?'收盘':d.state==='waiting'?'待买入':d.state==='pending_close'?'收盘待核':'估值';
export function headline(raw,which,old=null){
  let v;
  if(which==='a'){
    if(raw?.reviewFacts?.strategy!=='S5-P1'||raw.initialCents!==5000000||raw.equityCents!==4933000||
      raw.cashCents!==1097800||raw.session!=='2026-12-14'||raw.positions.length!==4||
      raw.positions.reduce((n,p)=>n+p.shares*p.priceCents,raw.cashCents)!==raw.equityCents)throw Error('A');
    v=replayPaper(raw);
  }else v=readSecond(raw,old?.raw);
  if(old&&old.at>v.asOf)throw Error('过期');
  const count=which==='a'?v.positions.length:v.fills.length;
  const d=v.session.slice(5).replace('-','/');
  const time=d+' '+(v.state==='running'?clock.format(new Date(v.asOf))+' ':'')+state(v);
  const pnl=v.equityCents===null?null:v.equityCents-v.initialCents;
  return {raw,at:v.asOf,money:money(v.equityCents),time,held:count+' 只持仓',
    pnl:pnl===null?'估值待核':'累计 '+(pnl>0?'+':'')+money(pnl)};
}
function boot(){
  const el=document.getElementById('paper-front');if(!el)return;
  const local=document.body.hasAttribute('data-trade-home');
  const cache={};let reading=false;
  async function load(which,file){
    const box=el.querySelector('[data-paper="'+which+'"]');
    try{
      const r=await fetch('./'+file+'.json?v='+Math.floor(Date.now()/30000),{cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(7000)});
      if(!r.ok)throw Error();
      const v=headline(await r.json(),which,cache[which]);cache[which]=v;
      box.querySelector('strong').textContent=v.money;
      box.querySelector('small').textContent=v.time+' · '+v.held;
      box.querySelector('em').textContent=v.pnl;
    }catch{
      box.querySelector('small').textContent=(cache[which]?cache[which].time+' · 更新待核':'点此查看独立账本');
    }
  }
  async function update(){
    if(reading||document.hidden)return;
    reading=true;
    try{await Promise.all([load('a',local?'paper-five-current':'paper-five'),load('b','paper-second')])}finally{reading=false}
  }
  document.getElementById('reload')?.addEventListener('click',update);
  document.addEventListener('visibilitychange',update);
  window.addEventListener('pageshow',update);
  update();
}
if(typeof document!=='undefined')boot();
