// Both accounts are simulations. The visible market quote can only revalue existing fills.
import {minuteEndpoints} from './intraday-source.js?v=2';
const DAY='2026-12-15',OPENING=5000000,first=4933000;
const strict=v=>{if(!v)throw Error('模拟盘记录未通过核验')};
const int=Number.isSafeInteger;
const CN=x=>new Date(Date.parse(x)+28800000).toISOString().slice(0,19);
const moment=x=>CN(x).slice(11);
const money=n=>int(n)?(n/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const sign=n=>(n>0?'+':'')+money(n);
const keys=(v,fields)=>v&&Object.keys(v).sort().join(' ')===fields.split(' ').sort().join(' ');
const okName=s=>typeof s==='string'&&/^[\p{L}\d -]{1,16}$/u.test(s);
const stamp=d=>DAY+'T'+d+'+08:00';
const onDay=x=>/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[.]\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&CN(x).slice(0,10)===DAY;
const ratio=px=>Math.floor((11*px+9)/10);
const sessionAt=t=>['09:30:00','13:00:00'].some((v,i)=>t>=Date.parse(stamp(v))&&t<Date.parse(stamp(['11:30:00','15:00:00'][i])));
export function readSecond(v,prev=null,time=Date.now()){
  strict(keys(v,'asOf cashCents equityCents feesCents fills initialCents marks session state version'));
  strict(v.version==='E2-P1'&&v.session===DAY&&v.initialCents===OPENING&&onDay(v.asOf)&&Date.parse(v.asOf)<=time+5000);
  strict(Array.isArray(v.fills)&&Array.isArray(v.marks)&&v.fills.length<=5&&v.fills.length===v.marks.length);
  strict(['waiting','running','pending_close','closed'].includes(v.state)&&!(v.state==='waiting'&&v.fills.length));
  const closed=['closed','pending_close'].includes(v.state);
  strict(!closed||moment(v.asOf)>='15:03:00');
  if(prev){
    strict(prev.asOf<=v.asOf&&prev.fills.length<=v.fills.length&&JSON.stringify(prev.fills)===JSON.stringify(v.fills.slice(0,prev.fills.length)));
    strict((prev.state!=='closed'&&prev.asOf!==v.asOf)||JSON.stringify(prev)===JSON.stringify(v));
    strict(prev.state==='waiting'||v.state!=='waiting');
  }
  let balance=OPENING,fees=0,mv=0,t='';
  const seen=new Set();
  for(let i=0;i<v.fills.length;i++){
    const f=v.fills[i],m=v.marks[i],q=f.shares,px=f.priceCents,c=f.feeCents,gross=q*px;
    strict(keys(f,'at feeCents name priceCents shares symbol')&&keys(m,'asOf mode priceCents symbol'));
    strict(/^(6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(f.symbol)&&okName(f.name)&&!seen.has(f.symbol)&&m.symbol===f.symbol);
    strict(onDay(f.at)&&moment(f.at).startsWith('09:34:')&&f.at>=t&&f.at<=v.asOf);
    strict([q,px,c,gross].every(int)&&q>0&&px>0&&(f.symbol.startsWith('688')?q>=200:q%100===0));
    strict(c===Math.ceil(gross/1000)&&gross+c<=1000000);
    seen.add(f.symbol);t=f.at;fees+=c;balance-=gross+c;
    strict(closed?['close','unverified'].includes(m.mode):['basis','atFill','mark'].includes(m.mode));
    if(m.mode==='unverified'){
      strict(m.priceCents===null&&m.asOf===null&&v.state==='pending_close');mv=null;
    }else{
      strict(onDay(m.asOf)&&m.asOf>=t&&m.asOf<=v.asOf&&int(m.priceCents)&&m.priceCents>0&&int(m.priceCents*q));
      if(m.mode==='basis')strict(m.priceCents===px);
      if(m.mode==='close')strict(moment(m.asOf)>='15:00:00');
      if(mv!==null)mv+=q*m.priceCents;
    }
  }
  strict(balance>=0&&balance===v.cashCents&&fees===v.feesCents&&(v.state==='pending_close')===(mv===null));
  strict((mv===null?null:balance+mv)===v.equityCents);
  return v;
}
export function receiptRows(v,cache=new Map()){
  const rows=v.fills.map((f,i)=>{
    const prior=v.marks[i],latest=cache.get(f.symbol);
    const m=v.state==='running'&&latest&&latest.asOf>prior.asOf&&latest.asOf>=f.at&&onDay(latest.asOf)&&int(latest.priceCents)&&latest.priceCents>0?latest:prior;
    return {...f,mark:m.priceCents,source:m.mode,stamp:m.asOf,goal:ratio(f.priceCents),pnl:m.priceCents===null?null:(m.priceCents-f.priceCents)*f.shares-f.feeCents};
  });
  const market=rows.some(x=>x.mark===null)?null:rows.reduce((n,p)=>n+p.shares*p.mark,0);
  const nav=market===null?null:v.cashCents+market;
  strict(nav===null||nav-OPENING===rows.reduce((a,b)=>a+b.pnl,0));
  return {nav,market,rows,pnl:nav===null?null:nav-OPENING};
}
export function displayQuote(f,payload,time=Date.now()){
  const ep=minuteEndpoints(f.symbol,true);
  const q=payload?.data?.[ep.raw]?.qt?.[ep.raw];
  strict(payload.code===0&&q?.[2]===ep.code&&q[1].replace(/\s+/g,'')===f.name.replace(/\s+/g,''));
  const m=/^20261215(\d\d)(\d\d)(\d\d)$/.exec(q[30]);
  strict(m&&+m[2]<60&&+m[3]<60);
  const t=Date.parse(stamp(m.slice(1).join(':')));
  const price=Number(q[3]),p=Math.round(price*100);
  strict(sessionAt(t)&&t>=Date.parse(f.at)&&t<=time+3000&&time-t<=90000);
  strict(int(p)&&p>0&&Math.abs(price*100-p)<1e-6&&price>=+q[48]&&price<=+q[47]&&+q[6]>0);
  return {asOf:new Date(t).toISOString(),priceCents:p,mode:'quote'};
}
function node(p,tag,txt,cls){
  const e=document.createElement(tag);
  if(txt!=null)e.textContent=txt;
  if(cls)e.className=cls;
  p.append(e);return e;
}
function install(){
  const parent=document.getElementById('sim-account');
  const kind=new URL(location.href).searchParams.get('book');
  if(!parent||kind==='wide'||!location.pathname.endsWith('/paper-room.html'))return;
  const local=parent.dataset.detail;
  const header=document.createElement('section');header.id='pair-head';
  const line=node(header,'div',null,'pair-title');
  node(line,'h2','我的模拟盘');node(line,'span','独立记账 · 单位元');
  const grid=node(header,'div',null,'pair-tabs');grid.setAttribute('role','group');grid.setAttribute('aria-label','选择模拟账户');
  const buttons=['A','B'].map((account,i)=>{
    const b=node(grid,'button');b.type='button';b.setAttribute('aria-controls',i?'pair-detail':'account-title');
    const top=node(b,'span',null,'pair-id');node(top,'i',account);node(top,'span',i?'早盘精选':'原精选');
    const value=node(b,'b','—');const gain=node(b,'span','读取中','pair-change');
    return {b,value,gain};
  });
  parent.prepend(header);
  const panel=node(parent,'section',null,'pair-detail');panel.id='pair-detail';
  const title=node(panel,'div',null,'pair-title');
  node(title,'h2','B 盘 · 早盘精选');
  const upd=node(title,'button','刷新账本','pair-reload');upd.type='button';
  const status=node(panel,'p','正在核对 B 盘…','pair-status');status.setAttribute('role','status');
  const view=node(panel,'div');
  const additionalDetails=node(panel,'div');
  const note=node(panel,'div',null,'pair-notes');
  node(note,'p','每盘初始 5 万元。A 盘延续 12 月 14 日持仓，B 盘从 12 月 15 日开始。两盘起点不同，盈亏单独核算。');
  node(note,'p','仅作模拟。B 盘按入选后首次符合条件的双源卖一估价，不保证真实成交。买入费按 0.10% 估算，当天新买不能卖。');
  let data=null,seq='',lastRead=0,lastTick=0,busy=false,failure=false;
  const cache=new Map();
  const select=(b,change)=>{
    parent.dataset.pair=b?'b':'a';
    document.body.classList.toggle('pair-b',b);
    buttons.forEach((x,i)=>x.b.setAttribute('aria-pressed',String(i===Number(b))));
    panel.hidden=!b;
    if(change){
      const addr=new URL(location.href);addr.searchParams.set('book',b?'e2':'s5');addr.hash='sim-account';
      history.replaceState(null,'',addr.href);
      if(b)refresh(true);
    }
    document.title=b?'Allen · 早盘精选模拟盘':'Allen · 原精选模拟盘';
  };
  buttons.forEach((x,i)=>x.b.addEventListener('click',()=>select(i===1,true)));
  const card=(i,value,sub)=>{
    buttons[i].value.textContent=money(value);buttons[i].gain.textContent=sub;
  };
  function aValue(s){
    if(!s)return card(0,null,'账本待核');
    const n=s.equityCents;
    const before=s.session<DAY;
    const tag=before?'12/14 收盘':('12/15 '+(s.state==='closed'?'收盘':'估值'));
    const diff=before?s.pnlCents:int(n)?n-first:null;
    card(0,n,tag+(before?' ':' 当日 ')+sign(diff));
  }
  function paint(){
    if(!data){
      card(1,null,'等待核验');status.textContent='B 盘数据暂时无法核验，请稍后刷新。';return;
    }
    const v=data,{rows,market,nav,pnl}=receiptRows(v,cache);
    const done=v.state==='closed',wait=v.state==='waiting',pending=v.state==='pending_close';
    card(1,nav,wait?'12/15 · 等待模拟买入':'12/15 '+(done?'收盘':pending?'待核':'估值')+' '+sign(pnl));
    const late=rows.some(f=>!f.stamp||Date.now()-Date.parse(f.stamp)>90000);
    const base=rows.some(f=>f.source==='basis');
    const message=wait?'已建账，暂未收到模拟买入回单。':pending?'有持仓缺少收盘价，总资产待核。':done?'收盘结算 · '+rows.length+' 只持仓':!rows.length?'暂无已确认的买入，现金保留。':base?'有持仓暂按买入价估算。':late?'保留上次核价，持仓估值可能滞后。':'模拟持仓 · '+rows.length+' 只';
    status.textContent=(failure?'同步未通过，保留上次账本。':'')+message;
    const signature=JSON.stringify([v.asOf,rows]);
    if(seq===signature)return;
    seq=signature;
    const was=view.querySelector('details')?.open;
    view.replaceChildren();
    const stats=node(view,'dl',null,'pair-funds');
    for(const [tag,val]of [['可用现金',v.cashCents],['持仓市值',market],['累计费用',v.feesCents]]){
      const box=node(stats,'div');node(box,'dt',tag);node(box,'dd',money(val));
    }
    if(rows.length){
      if(done){
        const up=rows.filter(x=>x.pnl>0).length;
        node(view,'p','结算日模拟买入 '+rows.length+' 只，收盘有 '+up+' 只浮盈，扣买费后合计 '+sign(pnl)+' 元。仓位结转，尚未卖出。','pair-summary');
      }
      const table=node(view,'table');table.setAttribute('aria-label','B 盘逐笔模拟买入和估值');
      const h=table.createTHead().insertRow();
      ['持仓','股数','买入价',done?'收盘价':'参考价','浮动盈亏'].forEach(x=>node(h,'th',x));
      const body=table.createTBody();
      for(const p of rows){
        const r=body.insertRow();const c=r.insertCell();c.textContent=p.name;node(c,'small',p.symbol.slice(0,6));
        r.insertCell().textContent=p.shares;r.insertCell().textContent=money(p.priceCents);
        const d=r.insertCell();d.textContent=money(p.mark);
        node(d,'small',p.source==='basis'?'成本参考':p.source==='close'?'收盘':p.stamp?moment(p.stamp):'待核');
        r.insertCell().textContent=sign(p.pnl);
      }
      const details=node(view,'details');details.open=!!was;
      node(details,'summary','买入回单与 10% 目标价');
      for(const p of rows)node(details,'p',moment(p.at)+'　'+p.name+'　'+p.shares+' 股 × '+money(p.priceCents)+' 元，买费 '+money(p.feeCents)+' 元。买后涨 10% 需到 '+money(p.goal)+' 元。');
      node(details,'p','目标价按模拟买入价乘 1.10 向上取分。价格触及不能直接算作卖出盈利。');
    }else if(wait){
      const block=node(view,'div',null,'pair-steps');
      node(block,'b','09:32 排序');node(block,'span','→');node(block,'b','09:34 试买');node(block,'span','→');node(block,'b','收盘核价');
    }
    node(view,'p','B 盘回单截至 12/15 '+moment(v.asOf)+'（北京）。'+(rows.length?'最早可卖日为 12/16。':'')+'报价刷新只更新估值。','pair-time');
  }
  async function refresh(force=false){
    if(busy||document.hidden)return;
    const now=Date.now();
    if(!force&&data&&(data.state==='closed'||now-lastRead<45000)&&!(data.state==='running'&&sessionAt(now)&&now-lastTick>=14000))return;
    busy=true;upd.disabled=true;
    try{
      if(!data||force||now-lastRead>=45000){
        lastRead=now;
        const response=await fetch('./paper-second.json?v='+Math.floor(now/30000),{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)});
        strict(response.ok);
        data=readSecond(await response.json(),data);
        failure=false;
        if(data.state!=='running')cache.clear();
      }
      paint();
      if(local&&data){
        const path=local;
        if(!additionalDetails.childNodes.length||additionalDetails.dataset.at!==data.asOf||force)
          document.dispatchEvent(new CustomEvent('paper-b-view',{detail:{root:additionalDetails,path,data}}));
      }
      if(data?.state==='running'&&data.fills.length&&sessionAt(now)&&(force||now-lastTick>=14000)){
        lastTick=now;
        await Promise.allSettled(data.fills.map(async f=>{
          const url=minuteEndpoints(f.symbol,true).tencent;
          const q=await fetch(url+'&_='+now,{cache:'no-store',signal:AbortSignal.timeout(4800),credentials:'omit',referrerPolicy:'no-referrer'});
          strict(q.ok);const v=displayQuote(f,await q.json());
          if(!cache.has(f.symbol)||cache.get(f.symbol).asOf<v.asOf)cache.set(f.symbol,v);
        }));
        paint();
      }
    }catch{failure=true;paint()}
    finally{busy=false;upd.disabled=false}
  }
  upd.addEventListener('click',()=>refresh(true));
  document.addEventListener('paper-account-view',e=>{aValue(e.detail);refresh()});
  document.addEventListener('paper-second-tick',()=>{if(data?.state!=='closed')refresh()});
  document.getElementById('account-refresh')?.addEventListener('click',()=>refresh(true));
  window.addEventListener('pageshow',()=>refresh());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
  select(kind==='e2',false);refresh();
}
if(typeof document!=='undefined')install();

