const el = id => document.getElementById(id);
const set = (id, value) => { el(id).textContent = value; };
const pct = (price, ref) => ((price / ref - 1) * 100).toFixed(2) + '%';
const price = v => (v / 100).toFixed(2);
const ratio = (n, d) => d ? (100 * n / d).toFixed(1) + '%' : '待积累';
const dayBJ = now => new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
const hourBJ = iso => new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'}).format(new Date(iso));
const spans = array => array.map(text => { const e=document.createElement('span'); e.textContent=text; return e; });
const hasTrack = s => s.scope==='private' && ['partial','full'].includes(s.tracking);
let feed,tab,limit=10,loading=false,chosen=false,calendar=null;

function view(name,manual=true) {
  tab=name; chosen=manual; limit=10; el('miss').checked=false; el('search').value=''; draw();
}
function draw() {
  if (!feed) return;
  const s=feed, end=s.phase==='closed', priv=s.scope==='private', tracking=hasTrack(s);
  const past=s.date!==dayBJ(Date.now()), stale=Date.now()-Date.parse(s.asOf)>7*60000;
  const market=tab==='market', hits=s.alerts.filter(a=>a.outcome==='hit').length;
  const outstanding=s.alerts.filter(a=>['order_unknown','pending'].includes(a.outcome)).length;
  const seen=new Set(s.alerts.map(a=>a.symbol));
  set('phase', (past?'历史快照 · ':'')+(end?'已收盘':s.phase==='pending_close'?'收盘待核':stale?'扫描数据待更新':'交易中'));
  set('n-market',s.market.length); set('n-close',s.market.filter(r=>100*r.last>=110*r.prev).length);
  set('close-label',end?'收盘仍达标':'现价仍达标'); set('n-alert',tracking?s.alerts.length:'—'); set('n-hit',tracking?hits:'—');
  set('asof',s.date+' '+hourBJ(s.asOf)+' 北京时间 · 核验 '+s.verified.toLocaleString('zh-CN')+' / '+s.rosterCount.toLocaleString('zh-CN')+' 只');
  el('signals-tab').setAttribute('aria-pressed',String(!market));el('market-tab').setAttribute('aria-pressed',String(market));
  set('list-heading',market?'盘中已触及 +10%':(past?'该日提前预警':'今日提前预警'));
  const hint=market?(end?'按当日最高涨幅排列，可展开查看价格。':'按截至快照时的最高涨幅排列。'):
    !priv?'实时预警保存在你的工作站。连接后可查看首次发出时间和当时涨幅。':
    s.tracking==='before_launch'?'当天收盘后模型才上线，该日没有可评分的提前预警。':
    !tracking?'这个交易日缺少有效扫描，预警成绩待核。':
    past?'以下为该交易日实际留档的预警。':stale&&!end?'当前显示最近一次留档；行情更新后再核对。':'同一只股票只显示首次发出的预警。';
  set('list-context',hint);el('private-link').hidden=priv;
  const allowFilter=market&&tracking&&end;
  el('miss-filter').hidden=!allowFilter;
  const search=el('search').value.trim().toLowerCase();
  const rows=(market?s.market:s.alerts).filter(r=>(r.name+r.symbol).toLowerCase().includes(search))
    .filter(r=>!allowFilter||!el('miss').checked||!seen.has(r.symbol));
  const target=el('list');target.replaceChildren();
  if(rows.length){
    const head=document.createElement('div');head.className='table-head';
    head.append(...spans(market?['股票','最高涨幅',end?'收盘涨幅':'最新涨幅','预警']:['股票','发出时间','当时涨幅','结果']));target.append(head);
    for(const r of rows.slice(0,limit)){
      const details=document.createElement('details'); details.className='row';
      const summary=document.createElement('summary'), name=document.createElement('span');
      const title=document.createElement('strong'),code=document.createElement('small');title.textContent=r.name;code.textContent=r.symbol;name.append(title,code);
      const verdict={hit:'已命中',no:'未触线',order_unknown:'顺序待核',pending:'待核验'};
      const found=s.alerts.find(a=>a.symbol===r.symbol);
      const [a,b,c]=spans(market?[pct(r.high,r.prev),pct(r.last,r.prev),found?verdict[found.outcome]:tracking?'未预警':'—']:
        [hourBJ(r.issuedAt),pct(r.price,r.prev),verdict[r.outcome]]);
      if(market)a.className='rise';summary.append(name,a,b,c);
      const detail=document.createElement('div');detail.className='detail';
      detail.textContent='前收参考价 '+price(r.prev)+' 元 · '+(market?'最高 '+price(r.high)+' 元 · '+(end?'收盘 ':'最新 ')+price(r.last)+' 元':
        '预警价 '+price(r.price)+' 元 · 首次记录 '+r.issuedAt.slice(11,19)+' 北京时间');
      details.append(summary,detail);target.append(details);
    }
  }else{
    const blank=document.createElement('p');blank.className='empty';
    blank.textContent=search?'没有匹配这次搜索的股票。':market?(el('miss').checked?'当前范围内没有未预警的触线股。':'已核验的行情中未发现触线股。'):
      !priv?'公开页提供收盘行情名单。':s.tracking==='before_launch'?'可切换到「已触线名单」查看当日结果。':tracking?'截至快照时间，没有符合条件的新增股票。':'等待交易时段内的有效记录。';
    target.append(blank);
  }
  el('more').hidden=rows.length<=limit;set('more','显示更多（还有 '+Math.max(0,rows.length-limit)+' 只）');
  const h=s.history;
  set('history',h?'历史五分钟回放 · '+String(h.start).replace(/^(\d{4})(\d\d)(\d\d)$/,'$1-$2-$3')+' 至 '+String(h.end).replace(/^(\d{4})(\d\d)(\d\d)$/,'$1-$2-$3')+
    '，共 '+h.days+' 日。预警后触线 '+h.hits+' / '+h.alerts+'（'+ratio(h.hits,h.alerts)+'），覆盖触线股票 '+h.hits+' / '+h.marketHits+'（'+ratio(h.hits,h.marketHits)+'）。该段历史行情曾用于研究。':'真实预警的逐条验证可在私有实时雷达查看。');
  set('forward-metrics',tracking?'本日有效扫描 '+s.scans+' / '+s.expected+' 次。已确认命中 '+hits+' / '+s.alerts.length+' 条预警，待核 '+outstanding+' 条。'+
   (end?'已核验触线股票中有 '+s.market.filter(r=>!seen.has(r.symbol)).length+' 只未收到预警。':'收盘后核对全天漏报。'):'本期尚无可公开评定的前瞻成绩。');
}
async function refresh(){
  if(loading)return;loading=true;el('reload').disabled=true;
  try{
    const res=await fetch('./target10-feed.json?t='+Date.now(),{cache:'no-store'});if(!res.ok)throw Error();
    const v=await res.json();if(v.schema!==1||!Array.isArray(v.market)||!Array.isArray(v.alerts)||!Number.isFinite(Date.parse(v.asOf)))throw Error();
    const changedDay=feed?.date!==v.date;feed=v;
    if(!tab||changedDay&&!chosen)tab=v.phase==='closed'&&!v.alerts.length?'market':'signals';
    draw();
  }catch{set('phase','行情读取失败');set('asof',feed?'刷新失败 · 上次快照 '+feed.date+' '+hourBJ(feed.asOf):'没有读到有效行情，请稍后刷新。');}
  finally{loading=false;el('reload').disabled=false;}
}
el('signals-tab').onclick=()=>view('signals');el('market-tab').onclick=()=>view('market');el('reload').onclick=refresh;
el('search').oninput=()=>{limit=10;draw();};el('miss').onchange=()=>{limit=10;draw();};el('more').onclick=()=>{limit+=25;draw();};
function workstationOrigin(value){
  try{
    const u=new URL(value);
    if(u.protocol==='https:'&&/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/.test(u.hostname)&&!u.port&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash)return u.origin;
  }catch{}
}
let deviceOrigin;
try{deviceOrigin=workstationOrigin(localStorage.getItem('allen.public.workstation-origin.v1'));}catch{}
if(deviceOrigin)el('private-link').href=deviceOrigin+'/';
el('private-link').onclick=e=>{
  if(deviceOrigin)return;
  e.preventDefault();el('connect-radar').hidden=false;el('origin').focus();
};
el('connect-radar').onsubmit=e=>{
  e.preventDefault();const origin=workstationOrigin(el('origin').value.trim());
  if(!origin){set('origin-help','请输入完整的 Tailscale HTTPS 根地址。');return;}
  try{localStorage.setItem('allen.public.workstation-origin.v1',origin);}catch{}
  location.assign(origin+'/');
};
refresh();
fetch('./data/calendar.json',{cache:'no-cache'}).then(r=>r.json()).then(v=>calendar=new Set(v.sessions)).catch(()=>{});
setInterval(()=>{
  if(!document.hidden)document.dispatchEvent(new Event('paper-home-tick'));
  if(document.hidden||!calendar?.has(dayBJ(Date.now()))||feed?.scope==='public')return;
  const hm=hourBJ(Date.now());
  if((hm>='09:35'&&hm<='11:31')||(hm>='13:05'&&hm<='15:00')||(hm>='15:35'&&hm<='15:39'))refresh();
},45000);
