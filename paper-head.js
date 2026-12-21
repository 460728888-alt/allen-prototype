// The homepage reads booked simulation totals only. Quotes never create positions.
import {readSecond,displayQuote} from './paper-pair.js?v=121541';
import {minuteEndpoints} from './intraday-source.js?v=2';
import {replayPaper} from './paper-quotes.js?v=5';
const money=v=>Number.isSafeInteger(v)?(v/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const state=d=>d.state==='closed'?'收盘':d.state==='waiting'?'待买入':d.state==='pending_close'?'收盘待核':'估值';
const SESSION='2026-12-15';
const beijing=ms=>new Date(ms+28800000).toISOString().slice(0,16);
function quoting(v,ms){
  const [date,t]=beijing(ms).split('T');
  return date===SESSION&&v.session===date&&v.state==='running'&&
    ((t>='09:30'&&t<'11:30')||(t>='13:00'&&t<'15:00'));
}
export function positionsAt(v){
  if(v.state!=='running'||v.session!==SESSION)return [];
  if(v.raw.version==='E2-P1')return v.raw.fills;
  const a=replayPaper(v.raw);
  return a.positions.map(p=>({...p,at:a.reviewFacts.fills.find(x=>x.side==='buy'&&x.symbol===p.symbol)?.at||SESSION+'T09:30:00+08:00'}));
}
// Marks can revalue a verified holding. They never change a receipt, fee, cash or share count.
export function markedView(v,quotes,now=Date.now()){
  if(!quoting(v,now))return v;
  const ps=positionsAt(v);
  if(!ps.length)return v;
  const base=v.raw.continuation||v.raw;
  let equity=base.cashCents,asOf=Infinity;
  for(const p of ps){
    const m=quotes.get(p.symbol),ts=Date.parse(m?.asOf);
    if(!Number.isSafeInteger(m?.priceCents)||m.priceCents<=0||!Number.isFinite(ts)||
      ts<Date.parse(p.at)||ts>now+3000||now-ts>90000||beijing(ts).slice(0,10)!==SESSION)
      return {...v,time:v.money==='—'?'盘中估值待核':clock.format(new Date(v.at))+' 账本快照'};
    equity+=p.shares*m.priceCents;
    asOf=Math.min(asOf,ts);
  }
  const dayChange=equity-(v.raw.continuation?4933000:5000000);
  const stamp=new Date(asOf+28800000).toISOString().slice(11,19);
  return {...v,money:money(equity),time:stamp+' 盘中估值',pnl:SESSION.slice(5).replace('-','/')+' '+(dayChange>0?'+':'')+money(dayChange)};
}
export function insideSession(ms,cache){
  const [date,t]=beijing(ms).split('T');
  if(date!==SESSION||['a','b'].every(k=>cache[k]?.session===date&&cache[k]?.state==='closed'))return false;
  return t>='09:30'&&t<='11:32'||t>='13:00'&&t<='15:15';
}
export function bookNote(a,b,ms=Date.now()){
  const [date,t]=beijing(ms).split('T');
  if(!a||!b)return ['部分回单待核，请查看对应账本。'];
  if(date!==SESSION)return ['所示金额截至各盘记录时间。'];
  if(a.session===SESSION&&a.state==='closed'&&b.state==='closed')return ['12/15 两盘已收盘结算，点卡片查看回单。'];
  const note=[];
  if(b.state==='waiting')note.push(t<'09:32'?'B 盘 09:32 选股，09:34 试买':t<'09:34'?'B 盘计划 09:34 试买':'B 盘等待买入回单');
  else if(b.state!=='closed')note.push(b.state==='pending_close'?'B 盘收盘待核':'B 盘模拟买入 '+b.buys+' 只');
  if(t<'09:56')note.push('A 盘 09:56 按限价试买');
  else if(a.session!==SESSION||beijing(Date.parse(a.at)).slice(11)<'09:56')note.push('A 盘等待买入回单');
  else if(a.state!=='closed')note.push(a.state==='pending_close'?'A 盘收盘待核':'A 盘买入 '+a.buys+' 笔，卖出 '+a.sells+' 笔');
  return note;
}
export function headline(raw,which,old=null){
  let v;
  if(which==='a'){
    if(raw?.reviewFacts?.strategy!=='S5-P1'||raw.initialCents!==5000000||raw.equityCents!==4933000||
      raw.cashCents!==1097800||raw.session!=='2026-12-14'||raw.positions.length!==4||
      raw.positions.reduce((n,p)=>n+p.shares*p.priceCents,raw.cashCents)!==raw.equityCents)throw Error('A');
    v=replayPaper(raw);
    const prev=old?.raw?.continuation;
    if(prev&&(!raw.continuation||JSON.stringify(prev.fills)!==JSON.stringify(raw.continuation.fills.slice(0,prev.fills.length))||
      ((prev.state==='closed'||v.asOf===prev.asOf)&&JSON.stringify(prev)!==JSON.stringify(raw.continuation))))throw Error('账本冲突');
  }else v=readSecond(raw,old?.raw);
  if(old&&old.at>v.asOf)throw Error('过期');
  const count=which==='a'?v.positions.length:v.fills.length;
  const d=v.session.slice(5).replace('-','/');
  const time=d+' '+(['running','waiting'].includes(v.state)?clock.format(new Date(v.asOf))+' ':'')+state(v);
  const sessionA=which==='a'&&v.session===SESSION;
  const pnl=v.equityCents===null?null:v.equityCents-(sessionA?raw.equityCents:v.initialCents);
  const trades=raw.continuation?.fills||[];
  return {raw,at:v.asOf,session:v.session,state:v.state,buys:which==='b'?v.fills.length:trades.filter(f=>f.side==='buy').length,
    sells:trades.filter(f=>f.side==='sell').length,money:money(v.equityCents),time,held:count+' 只持仓',
    pnl:pnl===null?'估值待核':(v.session===SESSION?d+' ':'累计 ')+(pnl>0?'+':'')+money(pnl)};
}
function boot(){
  const el=document.getElementById('paper-front');if(!el)return;
  const local=document.body.hasAttribute('data-trade-home');
  const cache={},control=document.getElementById('refresh-books'),message=document.getElementById('book-note');
  let reading=false;
  const quotes=new Map();
  async function prices(v){
    if(!quoting(v,Date.now()))return v;
    await Promise.allSettled(positionsAt(v).map(async p=>{
      const ep=minuteEndpoints(p.symbol,true);
      const r=await fetch(ep.tencent+'&_='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(4500),credentials:'omit',referrerPolicy:'no-referrer'});
      if(!r.ok)return;
      const mark=displayQuote(p,await r.json());
      if(!quotes.has(p.symbol)||mark.asOf>quotes.get(p.symbol).asOf)quotes.set(p.symbol,mark);
    }));
    return markedView(v,quotes);
  }
  async function load(which,file,force){
    const box=el.querySelector('[data-paper="'+which+'"]');
    try{
      const path='./'+file+'.json?v='+(force?Date.now():Math.floor(Date.now()/30000));
      const r=await fetch(path,{cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(7000)});
      if(!r.ok)throw Error();
      const ledger=headline(await r.json(),which,cache[which]);cache[which]=ledger;
      const v=await prices(ledger);
      box.querySelector('strong').textContent=v.money;
      const holding=document.createElement('span');
      holding.textContent=v.held;
      box.querySelector('small').replaceChildren(v.time,holding);
      box.querySelector('em').textContent=v.pnl;
      return true;
    }catch{
      box.querySelector('small').textContent=(cache[which]?'保留上次显示 · 更新待核':'点此查看独立账本');
      return false;
    }
  }
  async function update(force=false){
    if(reading||document.hidden)return;
    reading=true;
    if(control){control.disabled=true;control.textContent='核对中…'}
    try{
      const ok=await Promise.all([load('a',local?'paper-five-current':'paper-five',force),load('b','paper-second',force)]);
      if(message){
        const note=ok.every(Boolean)?bookNote(cache.a,cache.b):['同步待核，金额以各盘回单时间为准。'];
        message.replaceChildren();
        for(const text of note){const span=document.createElement('span');span.textContent=text;message.append(span)}
      }
    }finally{reading=false;if(control){control.disabled=false;control.textContent='刷新双盘 ↻'}}
  }
  control?.addEventListener('click',()=>update(true));
  document.getElementById('reload')?.addEventListener('click',()=>update(true));
  document.addEventListener('visibilitychange',()=>update(true));
  document.addEventListener('paper-home-tick',()=>{if(insideSession(Date.now(),cache))update()});
  window.addEventListener('pageshow',()=>update());
  update();
}
if(typeof document!=='undefined')boot();
