// Embedded, read-only view of the same validated publication as the full star map.
const mounted = new WeakMap();
const refreshEvery = 5 * 60_000;
const retryAfter = 20_000;
let modules, pending, lastGood, lastFailure = 0;
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[ch]));
const finite = value => typeof value === 'number' && Number.isFinite(value);
const validSymbol = value => typeof value === 'string' && /^\d{6}\.(SS|SZ|BJ)$/.test(value);
const sign = value => !finite(value) ? '涨跌未核实' : (value>0?'▲ +':value<0?'▼ ':'平 ') + value.toFixed(2) + '%';
const industryId = stock => stock.industry || 'unclassified';
const sectorName = id => id==='unclassified' ? '行业未核实' : id;
const href = symbol => './universe.html' + (symbol ? '?stock='+encodeURIComponent(symbol) : '');
const dossier = symbol => './?stock='+encodeURIComponent(symbol)+'#dossier';
const cnTime = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

function codeModules(){
  if(!modules) modules=Promise.all([
    import('./universe-publication.js'),import('./universe-graph.js'),
    import('./universe-relations.js'),import('./universe-layers.js')
  ]).then(([publication,graph,relations,layers])=>({
    load:publication.loadUniversePublication,createGraph:graph.createUniverseGraph,
    related:relations.relationsForStock,replay:layers.replayStock
  })).catch(error=>{modules=null;throw error});
  return modules;
}

function viewData(file, replay){
  const stocks=file.stocks;
  if(!Array.isArray(stocks)||!stocks.length||!stocks.every(stock=>validSymbol(stock?.symbol))||
      !Array.isArray(file.dates)||file.dates.at(-1)!==file.dataThrough)throw Error('星图样本无法核对');
  const bySymbol=new Map(),groups=new Map(),nodes=[];
  for(const stock of stocks){
    if(bySymbol.has(stock.symbol))throw Error('星图代码重复');
    const fact=replay(file,stock,file.dataThrough),sectorId=industryId(stock);
    const item={stock,fact,sectorId};
    bySymbol.set(stock.symbol,item);
    if(!groups.has(sectorId))groups.set(sectorId,[]);
    groups.get(sectorId).push(item);
    nodes.push({symbol:stock.symbol,name:stock.name,sectorId,changePct:fact.changePct,volumeRatio:fact.volumeRatio,
      amount:fact.amount,marketCap:fact.marketCap,opportunity:stock.opportunity===true});
  }
  const sectors=[...groups].map(([id,items])=>({id,name:sectorName(id),count:items.length}))
    .sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name,'zh-CN'));
  const all=[...bySymbol.values()].sort((a,b)=>a.stock.symbol.localeCompare(b.stock.symbol));
  const sources=[...new Set(stocks.map(s=>s.priceSource?.provider).filter(x=>typeof x==='string'))];
  return {all,bySymbol,sectors,groups,nodes,quietNodes:nodes.map(n=>({...n,opportunity:false})),sources};
}

function publicationDeadline(now){
  const shanghaiDay = new Date(now+8*3600_000).toISOString().slice(0,10);
  const close=Date.parse(shanghaiDay+'T15:05:00+08:00');
  return Math.min(now+refreshEvery,close>now?close:Infinity);
}
async function loadView(force=false){
  const now=Date.now();
  if(pending)return pending;
  if(!force && !lastFailure && lastGood && now<lastGood.deadline)return lastGood;
  if(!force && lastFailure && now-lastFailure<retryAfter)throw Error('星图发布资料尚未重新核实');
  pending=(async()=>{
    const api=await codeModules(),publication=await api.load();
    const {manifest,snapshot}=publication;
    const digest=manifest.assets.snapshot.sha256;
    const data=lastGood?.digest===digest?lastGood.data:viewData(snapshot,api.replay);
    lastFailure=0;
    lastGood={api,publication,digest,data,deadline:publicationDeadline(Date.now())};
    return lastGood;
  })().catch(error=>{lastFailure=Date.now();throw error}).finally(()=>{pending=null});
  return pending;
}
function chartHealth(publication,host){
  const {health,snapshot}=publication,{homeMarketState,marketGeneratedAt,dataThrough}=host.dataset;
  if(health.state!=='current')return health;
  if(homeMarketState==='loading')return {state:'unverified',message:'首页行情正在核对，先显示已发布快照。'};
  if((homeMarketState&&!['ok','partial'].includes(homeMarketState)) ||
      (marketGeneratedAt&&marketGeneratedAt!==snapshot.marketGeneratedAt) || (dataThrough&&dataThrough!==snapshot.dataThrough))
    return {state:'unverified',message:'星图与首页行情尚未同步，先查看原日期的快照。'};
  return health;
}
function evidenceDate(value){
  if(typeof value!=='string')return null;
  if(/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value)return value;
  const time=/T/.test(value)?Date.parse(value):NaN;
  return Number.isFinite(time)?new Date(time+8*3600_000).toISOString().slice(0,10):null;
}
function proofLink(edge,stock){
  const evidence=edge?.evidence||stock.industrySource;
  if(!evidence?.url)return '';
  let u;
  try{u=new URL(evidence.url)}catch{return ''}
  if(u.protocol!=='https:'||u.username||u.password)return '';
  const published=evidenceDate(evidence.publishedAt),observed=evidenceDate(evidence.observedAt);
  const label=edge?'证据原文':'行业出处';
  const date=published?'披露 '+published:observed?'取得 '+observed:'披露日期未知';
  return '<a class="hu-proof" data-hu-proof href="'+escape(u.href)+'" target="_blank" rel="noopener noreferrer" aria-label="'+
    escape((evidence.title||label)+' · '+date)+'"><span>'+label+' ↗</span><small>'+escape(date)+'</small></a>';
}
function breadth(items){
  let up=0,down=0,flat=0,missing=0;
  for(const {fact} of items){
    if(!finite(fact.changePct))missing++;
    else if(fact.changePct>0)up++;
    else if(fact.changePct<0)down++;
    else flat++;
  }
  return {count:items.length,up,down,flat,missing};
}
function verifiedEdges(relations,symbol,through,data,related){
  return related(relations,symbol,through).filter(e=>data.bySymbol.has(e.from)&&data.bySymbol.has(e.to)&&(
    e.kind==='coMovement'?e.status==='consistent'&&finite(e.adjustedCorrelation):
    e.kind==='industry'||(['concept','supplyChain','competition'].includes(e.kind)&&e.evidence?.url)));
}
const shell=`<header class="hu-top">
 <div><h1>A股星图</h1><p class="hu-caption" data-hu-stamp></p></div>
 <a class="hu-enter" data-hu-open href="./universe.html">完整星图 <span aria-hidden="true">↗</span></a>
</header>
<div class="hu-stage">
 <canvas data-hu-canvas tabindex="0" aria-label="A股行业星图，点星系展开，点股票查看证据，也可使用图下的行业和股票选择框。"></canvas>
 <div class="hu-map-label"><span class="hu-dot" aria-hidden="true"></span><b data-hu-view>行业全景</b><span class="hu-cue">星系是行业，星点是股票。点选看关系。</span></div>
 <span class="hu-origin" data-hu-source></span>
 <div class="hu-zoom"><button type="button" data-hu-zoom="in" aria-label="放大首页星图">＋</button><button type="button" data-hu-zoom="out" aria-label="缩小首页星图">−</button><button type="button" data-hu-reset aria-label="重置首页星图">全景</button></div>
</div>
<div class="hu-under"><div class="hu-tools">
 <label><span>行业</span><select data-hu-sector aria-label="选择星图行业"></select></label>
 <label><span>股票</span><select data-hu-stock aria-label="选择星图股票"></select></label>
 <span class="hu-key"><i class="hu-up"></i>涨 <i class="hu-down"></i>跌 <em>大小随成交额</em></span>
</div>
<div class="hu-context"><div class="hu-overview" data-hu-summary></div><div class="hu-action" data-hu-action></div></div>
<p class="hu-warning" data-hu-warning role="status" hidden></p>
</div>`;
const fallback = `<header class="hu-top"><h1>A股星图</h1><a class="hu-enter" data-hu-open href="./universe.html">完整星图 ↗</a></header>
<div class="hu-offline"><strong>星图暂时无法核对</strong><p>行情或关系文件没有完整载入。</p><button type="button" data-hu-retry>重新读取星图</button></div>`;

export function mountHomeUniverse(host,{onOpenStock}={}){
  if(!host||typeof host.querySelector!=='function')return ()=>{};
  const existing=mounted.get(host);
  if(existing){existing.refresh();return existing}
  const own=new AbortController(),bind=(target,type,fn)=>target.addEventListener(type,fn,{signal:own.signal});
  let alive=true,active=null,graph=null,sector='',symbol='',pinnedEdge=null,health=null,working=false;
  let previousState='',menuDigest='',backgroundFailure=false,gateNotice='',graphFailed=false;
  const get=sel=>host.querySelector(sel);
  host.classList.add('home-universe');
  host.setAttribute('data-home-universe','');
  host.dataset.state='loading';
  const connected=()=>alive && host.isConnected;
  function showState(){
    if(!active)return;
    const {publication,data}=active,stamp=publication.snapshot,original=chartHealth(publication,host);
    health=backgroundFailure?{state:'unverified',message:'刚才未能核对最新文件，保留上次快照。'}:original;
    host.dataset.state=health.state==='current'?'ready':health.state==='stale'?'stale':'unverified';
    const source=data.sources.length?data.sources.map(s=>s.split(' / ')[0]).filter((s,i,a)=>a.indexOf(s)===i).join('、'):'来源待核验';
    const observed=Date.parse(stamp.marketGeneratedAt);
    const time=Number.isFinite(observed)?' · 取得于 '+cnTime.format(observed)+'（北京时间）':'';
    get('[data-hu-stamp]').textContent=stamp.dataThrough+' 收盘 · '+data.all.length+' 只样本 · '+data.sectors.filter(g=>g.id!=='unclassified').length+' 个行业';
    get('[data-hu-stamp]').title=source+time;
    get('[data-hu-source]').textContent='日线 · '+source;
    const warning=get('[data-hu-warning]');
    gateNotice=health.state==='current'?'':health.message||'行情时效待核验，当前展示已保存快照。';
    warning.hidden=!gateNotice&&!graphFailed;
    warning.textContent=[gateNotice,graphFailed?'当前浏览器无法绘图，仍可使用行业与股票选择框。':''].filter(Boolean).join(' ');
    host.dataset.through=stamp.dataThrough;
    host.dataset.source=source;
    get('.hu-key').title='数据来源 '+source+time+'。缺少成交额的股票使用参考大小。光晕表示量能变化，◇ 为当期量价研究标记。';
  }
  function populate(){
    const {data,digest}=active, sectorBox=get('[data-hu-sector]'),stockBox=get('[data-hu-stock]');
    if(menuDigest!==digest){
      sectorBox.innerHTML='<option value="">全部行业</option>'+data.sectors.map(g=>'<option value="'+escape(g.id)+'">'+escape(g.name)+' · '+g.count+' 只</option>').join('');
    }
    const group=sector ? data.groups.get(sector)||[] : data.all;
    if(menuDigest!==digest||stockBox.dataset.forSector!==sector){
      stockBox.innerHTML='<option value="">选择股票</option>'+group.map(({stock:s})=>'<option value="'+escape(s.symbol)+'">'+escape(s.name)+' · '+escape(s.symbol)+'</option>').join('');
      stockBox.dataset.forSector=sector;
    }
    menuDigest=digest;
    sectorBox.value=sector;stockBox.value=symbol;
    return group;
  }
  function writeContext(group,edges){
    const summary=get('[data-hu-summary]'),action=get('[data-hu-action]'),b=breadth(group),k=b.count||1;
    const stats='<div class="hu-width" data-hu-breadth data-count="'+b.count+'" data-up="'+b.up+'" data-down="'+b.down+'" data-flat="'+b.flat+'" data-missing="'+b.missing+'" role="img" aria-label="'+b.up+' 只上涨，'+b.down+' 只下跌，'+b.flat+' 只平盘，'+b.missing+' 只未核实">'+
      ['up','down','flat','missing'].filter(key=>b[key]>0).map(key=>'<i class="hu-width-'+key+'" style="width:'+(b[key]/k*100)+'%"></i>').join('')+'</div>';
    const scope=sector?sectorName(sector):'样本';
    const distribution='<span class="hu-gain">▲ '+b.up+' 涨</span><span class="hu-loss">▼ '+b.down+' 跌</span><span>'+b.flat+' 平</span>'+(b.missing?'<span>'+b.missing+' 未知</span>':'');
    const chosen=active.data.bySymbol.get(symbol);
    let next;
    if(chosen){
      const {stock,fact}=chosen;
      const title='<strong>'+escape(stock.name)+'</strong><small>'+escape(stock.symbol)+'</small>';
      next='<div class="hu-stock-line">'+title+' <span class="'+(fact.changePct>0?'hu-gain':fact.changePct<0?'hu-loss':'')+'">'+escape(sign(fact.changePct))+'</span></div>';
      const best=(pinnedEdge&&edges.includes(pinnedEdge)?pinnedEdge:null)||edges.find(e=>e.kind==='supplyChain')||edges.find(e=>e.kind==='competition'||e.kind==='concept');
      if(best){
        const other=active.data.bySymbol.get(best.from===symbol?best.to:best.from)?.stock.name;
        next+='<p>与 '+escape(other)+' · '+escape(best.label||'有披露依据的关系')+'</p>';
      }else if(health.state==='current'&&stock.opportunity===true) next+='<p>当前符合量价观察条件，确认和失效参考见档案。</p>';
      else next+='<p>'+escape(sectorName(chosen.sectorId))+' · '+(finite(fact.close)?'收盘 '+fact.close.toFixed(2)+' 元':'收盘待核验')+'</p>';
      action.innerHTML=proofLink(best,stock)+'<a class="hu-research" data-hu-dossier href="'+dossier(symbol)+'">研究档案 <span aria-hidden="true">↗</span></a>';
    }else{
      const firms=active.data.bySymbol;
      const example=health.state==='current'?(active.publication.relations?.supplyChain||[]).find(e=>e.evidence?.url&&firms.has(e.from)&&firms.has(e.to)&&(!sector||firms.get(e.from).sectorId===sector||firms.get(e.to).sectorId===sector)&&active.api.related(active.publication.relations,e.from,active.publication.snapshot.dataThrough).some(row=>row.kind==='supplyChain'&&row.id===e.id)):null;
      const balance=b.count===b.missing?'涨跌待核验':b.up>b.down?'涨多于跌':b.down>b.up?'跌多于涨':b.up?'涨跌家数持平':'已核验均平盘';
      next='<div class="hu-distribution"><b>'+escape(scope)+' · '+balance+'</b>'+distribution+'</div>';
      if(example){
        const issuer=sector&&firms.get(example.from).sectorId!==sector?example.to:example.from;
        action.innerHTML='<button class="hu-evidence" type="button" data-hu-pair="'+escape(issuer)+'" data-pair-id="'+escape(example.id)+'"><small>已披露产业关系</small><span>'+escape(firms.get(example.from).stock.name)+' → '+escape(firms.get(example.to).stock.name)+' ↗</span></button>';
      }else action.innerHTML='<span class="hu-guide">点星系展开<br>点股票看关系</span>';
    }
    summary.innerHTML=next+stats;
    const open=get('[data-hu-open]');open.href=href(symbol);
    open.setAttribute('aria-label',chosen?'在完整星图查看'+chosen.stock.name:'进入完整A股星图');
  }
  function draw(focus=''){
    if(!active||!graph)return;
    const {api,data,publication}=active;
    if(!data.groups.has(sector))sector='';
    if(!data.bySymbol.has(symbol))symbol='';
    if(symbol&&sector&&data.bySymbol.get(symbol).sectorId!==sector)sector='';
    const group=populate(),edges=symbol?verifiedEdges(publication.relations,symbol,publication.snapshot.dataThrough,data,api.related):[];
    if(pinnedEdge)pinnedEdge=edges.find(e=>e.id===pinnedEdge.id)||null;
    const links=pinnedEdge?[pinnedEdge]:edges;
    const visible=sector?[...new Set(group.map(({stock})=>stock.symbol).concat(links.flatMap(e=>[e.from,e.to])))]:undefined;
    graph.update({nodes:health.state==='current'?data.nodes:data.quietNodes,sectors:data.sectors,sizeBy:'amount',edges:links,visibleSymbols:visible,selected:symbol||null});
    if(focus==='stock'&&symbol)graph.focusStock(symbol);
    if(focus==='pair'&&symbol){graph.focusStock(symbol);graph.fitConnections()}
    if(focus==='sector'&&sector)graph.focusSector(sector);
    if(focus==='home')graph.reset();
    host.dataset.sector=sector;host.dataset.selected=symbol;
    writeContext(group,edges);
  }
  function selectStock(value,focus){
    if(value&&!active?.data.bySymbol.has(value))return;
    symbol=value;pinnedEdge=null;draw(focus);
  }
  function selectSector(value,focus){
    if(value&&!active?.data.groups.has(value))return;
    sector=value;symbol='';pinnedEdge=null;draw(focus);
  }
  function initGraph(){
    host.innerHTML=shell;
    graph=active.api.createGraph(get('[data-hu-canvas]'),{
      fitWide:true,
      onSelect:value=>selectStock(value,''),
      onSector:value=>selectSector(value,''),
      onView:({level,sectorId})=>{
        const el=get('[data-hu-view]');
        if(el)el.textContent=level==='stocks'?(sectorId?sectorName(sectorId):'个股近景'):'行业全景';
      }
    });
    graphFailed=get('[data-hu-canvas]').dataset.renderState==='unavailable';
  }
  async function refresh(force=false){
    if(working||!connected()||document.visibilityState==='hidden')return;
    working=true;
    try{
      const result=await loadView(force===true);
      if(!connected())return;
      active=result;backgroundFailure=false;
      if(!graph)initGraph();
      showState();
      const key=[active.digest,active.publication.manifest.assets.relations.sha256,host.dataset.state,gateNotice].join('|');
      if(key!==previousState){previousState=key;draw()}
    }catch{
      if(!connected())return;
      if(graph&&active){backgroundFailure=true;showState();previousState='';draw()}
      else{host.dataset.state='error';host.innerHTML=fallback}
    }finally{working=false}
  }
  bind(host,'change',event=>{
    if(!active||!graph)return;
    if(event.target.matches('[data-hu-sector]'))selectSector(event.target.value,event.target.value?'sector':'home');
    else if(event.target.matches('[data-hu-stock]'))selectStock(event.target.value,event.target.value?'stock':sector?'sector':'home');
  });
  bind(host,'click',event=>{
    const button=event.target.closest('button,a');if(!button||!host.contains(button))return;
    if(button.hasAttribute('data-hu-retry')){void refresh(true);return}
    if(!graph||!active)return;
    if(button.hasAttribute('data-hu-reset')){selectSector('','home');return}
    if(button.hasAttribute('data-hu-zoom')){graph.zoomBy(button.dataset.huZoom==='in'?1.45:1/1.45);return}
    if(button.hasAttribute('data-hu-pair')){
      const e=(active.publication.relations.supplyChain||[]).find(row=>row.id===button.dataset.pairId);
      if(e){symbol=button.dataset.huPair;pinnedEdge=e;draw('pair')}
      return;
    }
    if(button.hasAttribute('data-hu-dossier')&&onOpenStock&&symbol&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&event.button===0){
      event.preventDefault();onOpenStock(symbol);
    }
  });
  const gently=()=>{if(connected())void refresh()};
  bind(window,'focus',gently);bind(document,'visibilitychange',gently);
  const timer=window.setInterval(gently,60_000);
  const raf=window.requestAnimationFrame(gently);
  function cleanup(){
    if(!alive)return;
    alive=false;own.abort();window.clearInterval(timer);window.cancelAnimationFrame(raf);
    graph?.destroy();graph=null;active=null;mounted.delete(host);
  }
  cleanup.refresh=refresh;
  mounted.set(host,cleanup);
  return cleanup;
}
