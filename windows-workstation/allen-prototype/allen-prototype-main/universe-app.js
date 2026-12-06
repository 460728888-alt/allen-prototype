import {loadUniversePublication} from './universe-publication.js';
import {createUniverseGraph} from './universe-graph.js';
import {relationsForStock} from './universe-relations.js';
import {createLiveNews} from './live-news.js';
import {replayStock,sectorRotation,visibleEvents,eventImpact,withLiveUniverseEvents} from './universe-layers.js';

const $ = id => document.getElementById(id);
const app = $('universe');
const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const finite = n => typeof n === 'number' && Number.isFinite(n);
const fmt = (n,p=2) => finite(n) ? n.toFixed(p) : '未取得';
const signed = (n,suffix='%') => finite(n) ? (n>0?'+':'')+n.toFixed(2)+suffix : '未取得';
const percent = n => finite(n)?(n*100).toFixed(1)+'%':'未取得';
const signClass = n => finite(n) ? n>0?'up':n<0?'down':'' : '';
const money = n => !finite(n)?'未取得':n>=1e8?fmt(n/1e8,2)+' 亿元':n>=1e4?fmt(n/1e4,1)+' 万元':fmt(n,2)+' 元';
const when = time => {
  const d=new Date(time);
  return time && Number.isFinite(d.getTime()) ? d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})+' 北京时间' : '未核实';
};
const trustedLink = (value,label) => {
  try {
    const u=new URL(value);
    if(u.protocol==='https:' && !u.username && !u.password) return '<a rel="noopener noreferrer" target="_blank" href="'+escape(u.href)+'">'+escape(label)+'</a>';
  } catch { /* No external source URL was supplied. */ }
  return escape(label);
};
const kinds = {
  industry:{name:'同行业',color:'#769fb8'}, concept:{name:'共同概念',color:'#b999ed'},
  supplyChain:{name:'产业链',color:'#f1b673'},competition:{name:'同业竞争',color:'#eb8da7'},
  coMovement:{name:'行情联动',color:'#54ccd5'}
};
let publication, stocks=[], bySymbol=new Map(), sectors=[], dateIndex=0, selected=null;
let mode='network', selectedEvent=null, peer=null, timer=null, refreshFlight=false, lastFetch=0, epochKey=null;
let graph, recentFrames=new Map(), requestedSymbol=new URL(location.href).searchParams.get('stock');
let visibleList=[],listLimit=60;
const activeKinds=new Set(Object.keys(kinds));
const liveNews=createLiveNews({render:()=>{if(publication&&mode==='events')render()}});
function eventsAtDate(){
  return latest()&&currentHealth()?withLiveUniverseEvents(snap(),liveNews.view(),Date.now()):snap();
}
const sectorOf=s=>s.industry||'unclassified';
const sectorName=id=>id==='unclassified'?'行业未核实':id;
const currentHealth=()=>publication?.health?.state==='current';
const snap=()=>publication.snapshot;
const day=()=>snap().dates[dateIndex];
const latest=()=>day()===snap().dataThrough;
const announce=t=>{$('universeAnnounce').textContent=t};
const rels=()=>publication?.relations??{};
const rowsOf=kind=>Array.isArray(rels()[kind])?rels()[kind]:[];
const stockName=symbol=>bySymbol.get(symbol)?.name||symbol;
const sourceName=source=>typeof source==='string'?source:source?.provider||source?.name||'来源未核实';
const personSymbol=value=>typeof value==='string' && /^\d{6}\.(SS|SZ|BJ)$/.test(value);
function setMode(value){
  if(!['network','rotation','events'].includes(value))return;
  mode=value;selectedEvent=null;
  if(mode==='events')liveNews.start();
  document.querySelectorAll('button[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
  render();
}
function graphInit(){
  if(graph)return;
  graph=createUniverseGraph($('universeCanvas'),{
    onSelect:symbol=>selectStock(symbol,false),
    onSector:id=>{
      if(!sectors.some(s=>s.id===id))return;
      selected=null;peer=null;$('universeSector').value=id;render();announce('已聚焦'+id+'行业');
    },
    onView:({level})=>{
      const labels={overview:'行业全景',sector:'行业星系',sectors:'行业全景',stock:'个股近景',stocks:'个股近景',detail:'个股近景',market:'行业全景'};
      $('universeViewLabel').textContent=labels[level]||'市场星图';
    }
  });
}
function frame(){
  const key=day();
  if(recentFrames.has(key))return recentFrames.get(key);
  const items=new Map();
  for(const stock of stocks){
    const row=replayStock(snap(),stock,key);
    items.set(stock.symbol,row??{});
  }
  recentFrames.set(key,items);
  if(recentFrames.size>8)recentFrames.delete(recentFrames.keys().next().value);
  return items;
}
function concepts(){
  const grouped=new Map();
  for(const e of rowsOf('concept')){
    const name=e.concept||e.label||'有概念关系证据';
    if(!grouped.has(name))grouped.set(name,new Set());
    grouped.get(name).add(e.from);grouped.get(name).add(e.to);
  }
  return grouped;
}
function configureControls(){
  const keepSector=$('universeSector').value,keepConcept=$('universeConcept').value;
  $('universeSector').innerHTML='<option value="">全部行业</option>'+sectors.map(s=>'<option value="'+escape(s.id)+'">'+escape(s.name)+' · '+s.count+'</option>').join('');
  $('universeSector').value=sectors.some(s=>s.id===keepSector)?keepSector:'';
  const cm=concepts();
  $('universeConcept').innerHTML='<option value="">'+(cm.size?'全部概念':'未接入已核实概念')+'</option>'+[...cm.keys()].map(s=>'<option value="'+escape(s)+'">'+escape(s)+'</option>').join('');
  $('universeConcept').value=cm.has(keepConcept)?keepConcept:'';
  $('conceptCoverage').hidden=true;
  $('universeRelations').innerHTML='<legend>关系图层</legend>'+Object.entries(kinds).map(([k,desc])=>{
    const count=k==='industry'?sectors.filter(s=>s.id!=='unclassified'&&s.count>1).length:rowsOf(k).length;
    return '<label class="layer-check" data-style="'+k+'"><input type="checkbox" data-kind="'+k+'" '+(activeKinds.has(k)?'checked':'')+' '+(!count?'disabled':'')+'><i aria-hidden="true" style="--edge:'+desc.color+'"></i><span>'+desc.name+'</span>'+(!count?'<small>缺证据</small>':'')+'</label>';
  }).join('');
}
function matchFilters(stock,q,cm){
  if($('universeSector').value&&sectorOf(stock)!==$('universeSector').value)return false;
  const dir=$('universeDirection').value,n=q.changePct;
  if((dir==='up'&&!(n>0))||(dir==='down'&&!(n<0))||(dir==='flat'&&n!==0))return false;
  const concept=$('universeConcept').value;
  if(concept&&(!latest()||!cm.get(concept)?.has(stock.symbol)))return false;
  const mark=$('universeRadar').value;
  if(mark==='all')return true;
  if(!latest()||!currentHealth())return false;
  return mark==='any'?stock.opportunity===true:(q.markers||[]).some(x=>x.id===mark);
}
function clearFilters(){
  $('universeSector').value='';$('universeConcept').value='';$('universeDirection').value='all';$('universeRadar').value='all';
}
function selectStock(symbol,focus=true){
  if(!bySymbol.has(symbol))return;
  const data=frame(),stock=bySymbol.get(symbol);
  if(!matchFilters(stock,data.get(symbol),concepts())){clearFilters();announce('已清除会隐藏该股票的筛选')}
  selected=symbol;peer=null;$('universeResults').hidden=true;
  render();
  if(focus)graph.focusStock(symbol);
}
function showReset(){
  clearFilters();selected=null;peer=null;selectedEvent=null;
  activeKinds.clear();Object.keys(kinds).forEach(k=>activeKinds.add(k));configureControls();
  render();graph.reset();
}
function search(){
  if(!publication)return;
  const needle=$('universeSearch').value.trim().toUpperCase(),box=$('universeResults');
  if(!needle){box.hidden=true;return}
  const matches=stocks.filter(s=>(s.symbol+' '+s.name).toUpperCase().includes(needle));
  box.innerHTML=matches.length?matches.slice(0,20).map(s=>'<button type="button" data-symbol="'+escape(s.symbol)+'"><strong>'+escape(s.name)+'</strong><span>'+escape(s.symbol)+'</span></button>').join(''):'<p>本期星图样本中没有匹配股票。</p>';
  box.hidden=false;
}
function drawTrace(stock){
  const c=$('universeTrace');if(!c)return;
  const raw=stock.series?.close;if(!Array.isArray(raw))return;
  const ys=raw.slice(Math.max(0,dateIndex-24),dateIndex+1),values=ys.filter(n=>finite(n)&&n>0);
  if(values.length<2){c.hidden=true;return}
  const width=Math.max(100,Math.round(c.getBoundingClientRect().width)),height=40,dpr=Math.min(2,window.devicePixelRatio||1);
  c.width=width*dpr;c.height=height*dpr;
  const ctx=c.getContext('2d');if(!ctx)return;
  const low=Math.min(...values),range=Math.max(...values)-low;
  ctx.scale(dpr,dpr);ctx.strokeStyle='#7ed6c4';ctx.lineWidth=1.6;ctx.beginPath();
  let pen=false;
  ys.forEach((v,i)=>{
    if(!finite(v)||v<=0){pen=false;return}
    const x=2+i*(width-4)/Math.max(1,ys.length-1),y=range?height-4-(v-low)*(height-8)/range:height/2;
    if(pen)ctx.lineTo(x,y);else ctx.moveTo(x,y);
    pen=true;
  });
  ctx.stroke();
}
const drawableRelation=e=>e.kind!=='coMovement'||(e.status==='consistent'&&finite(e.adjustedCorrelation));
function relatedRows(){
  if(!selected||!rels().schema)return [];
  return relationsForStock(rels(),selected,day()).filter(row=>activeKinds.has(row.kind)&&bySymbol.has(row.from===selected?row.to:row.from));
}
function facts(items){
  return '<dl class="facts">'+items.map(([a,b])=>'<dt>'+escape(a)+'</dt><dd>'+escape(b)+'</dd>').join('')+'</dl>';
}
function sampleOverview(visible,q){
  const known=visible.map(s=>q.get(s.symbol)?.changePct).filter(finite);
  const up=known.filter(n=>n>0).length,down=known.filter(n=>n<0).length;
  const counts=new Map();
  for(const stock of visible){const id=sectorOf(stock);counts.set(id,(counts.get(id)||0)+1);}
  const rows=sectors.filter(s=>counts.has(s.id)).sort((a,b)=>counts.get(b.id)-counts.get(a.id)).slice(0,7);
  const flat=known.length-up-down, missing=visible.length-known.length;
  const breadth=[['up',up,'上涨'],['down',down,'下跌'],['flat',flat,'平盘'],['missing',missing,'未知']];
  const picks=visible.filter(s=>s.opportunity===true&&currentHealth()&&latest()).slice(0,3);
  return '<section class="breadth-panel"><h2>'+escape(sectorName($('universeSector').value)||'样本概况')+'</h2>'+
    '<p class="sample-size"><strong>'+visible.length+'</strong><span>只可见股票</span></p>'+
    '<div class="breadth-bar" aria-hidden="true">'+breadth.filter(([,n])=>n>0).map(([cls,n])=>'<i class="'+cls+'" style="flex:'+n+'"></i>').join('')+'</div>'+
    '<div class="breadth-values">'+breadth.filter(([cls,n])=>cls!=='missing'||n).map(([cls,n,name])=>'<span class="'+cls+'">'+name+' <b>'+n+'</b></span>').join('')+'</div></section>'+
    '<section><h3>行业导航</h3>'+rows.map(s=>'<button class="sector-link" data-sector="'+escape(s.id)+'"><span>'+escape(s.name)+'</span><i aria-hidden="true" style="--share:'+Math.round(100*counts.get(s.id)/counts.get(rows[0].id))+'%"></i><small>'+counts.get(s.id)+' 只 ↗</small></button>').join('')+'</section>'+
    '<section><h3>量价机会雷达</h3>'+(picks.length?picks.map(s=>'<button class="related-row" data-symbol="'+escape(s.symbol)+'"><strong>'+escape(s.name)+'</strong><small>查看结构 ↗</small></button>').join(''):'<p class="dim">'+(latest()&&currentHealth()?'可见范围内暂无同时达到研究标记条件的样本。':'仅在当期完整研究批次展示技术标记。')+'</p>')+'</section>'+
    '<section><h3>数据边界</h3><p class="dim">截至所选日期显示已覆盖行情。行业来自本次样本公司的分类资料。关系缺少可核验出处时留空。</p>'+limitations()+'</section>';
}
function limitations(){
  const list=snap().limitations;
  return Array.isArray(list)&&list.length?'<details class="disclosure"><summary>来源与限制</summary>'+list.map(x=>'<p>'+escape(x)+'</p>').join('')+'</details>':'';
}
function statsPanel(edge){
  if(!edge)return '<p class="dim">'+(!latest()?'当日尚无本批次统计验证结果。':'该股票暂无通过样本与时间切分要求的联动对。')+'</p>';
  const partner=edge.from===selected?edge.to:edge.from;
  const studies=edge.conditional?.[edge.from===selected?'fromTo':'toFrom']??[];
  const detail=rels().method??{};
  return '<p>与 '+escape(stockName(partner))+' 的区间 '+escape(edge.windowStart||'待核实')+' 至 '+escape(edge.windowEnd||'待核实')+'</p>'+
    facts([['收益率相关系数',fmt(edge.rawCorrelation)],['剔除样本和行业共同波动',fmt(edge.adjustedCorrelation)],['原始相关样本',Number.isInteger(edge.rawSampleSize)?edge.rawSampleSize+' 日':'未取得'],['调整后样本',Number.isInteger(edge.sampleSize)?edge.sampleSize+' 日':'未取得'],['分期稳定性',({consistent:'各验证时段较一致',unstable:'分期结果不稳定',insufficient:'证据不足'})[edge.status]||'证据不足'],['领先或滞后',edge.lag?.label||'证据不足']])+
    '<h3>相似异动后对方上涨频率</h3>'+([1,3,5].map(h=>{
      const r=studies.find(x=>x.horizon===h),report=r?.status==='descriptive'&&finite(r.frequency);
      const n=Number.isInteger(r?.n)?' · '+r.n+' 次样本':'';
      const ci=report&&Array.isArray(r.interval)&&r.interval.length===2&&r.interval.every(v=>finite(v)&&v>=0&&v<=1)
        ?'<div class="interval"><i style="left:'+r.interval[0]*100+'%;width:'+Math.max(0,(r.interval[1]-r.interval[0])*100)+'%"></i><b style="left:'+Math.max(0,Math.min(100,r.frequency*100))+'%"></b></div><small>历史比例区间 '+escape(percent(r.interval[0]))+'–'+escape(percent(r.interval[1]))+'</small>':'';
      return '<div class="window-row"><span>'+h+' 日'+n+'</span><strong>'+escape(report?percent(r.frequency):'证据不足')+'</strong></div>'+ci;
    }).join(''))+'<details class="disclosure"><summary>计算依据及各期验证</summary>'+
    Object.values(detail).filter(x=>typeof x==='string').map(x=>'<p>'+escape(x)+'</p>').join('')+
    (edge.folds||[]).map(f=>'<p>'+escape(f.from)+' 至 '+escape(f.through)+' · '+escape(f.n)+' 日 · 系数 '+fmt(f.correlation)+'</p>').join('')+
    '<p>历史频率和相关系数只描述本样本，传导方向需要另行验证。</p></details>';
}
function stockPanel(stock,q,edges){
  const markers=latest()&&currentHealth()&&Array.isArray(q.markers)?q.markers:[];
  const priority={supplyChain:0,competition:1,concept:2,coMovement:3,industry:4};
  const order=[...edges].sort((a,b)=>priority[a.kind]-priority[b.kind]||(Math.abs(b.adjustedCorrelation??0)-Math.abs(a.adjustedCorrelation??0)));
  const statEdges=order.filter(x=>x.kind==='coMovement').sort((a,b)=>Number(drawableRelation(b))-Number(drawableRelation(a))),activeStat=statEdges.find(x=>x.from===peer||x.to===peer)||statEdges[0];
  const sign=signClass(q.changePct),src=stock.priceSource??{},isrc=stock.industrySource??{};
  const selectedIndustry=sectorName(sectorOf(stock));
  const supported=order.filter(drawableRelation);
  const relationList=supported.slice(0,18).map(e=>{
    const other=e.from===selected?e.to:e.from,ev=e.evidence;
    const strength=finite(e.adjustedCorrelation)&&e.kind==='coMovement'?' · '+fmt(e.adjustedCorrelation):'';
    const path=e.kind==='supplyChain'?stockName(e.from)+' → '+stockName(e.to):e.label||kinds[e.kind]?.name;
    const evidence=ev?'<details class="disclosure relation-proof"><summary>依据 · '+escape(path)+'</summary><p>'+escape(ev.quote||ev.title)+'</p><p>'+trustedLink(ev.url,ev.title||ev.source||'查看关系证据')+' · '+escape(ev.publishedAt||'披露日期未核实')+'</p>'+
      '<p>'+escape([ev.source,ev.locator,ev.limitation].filter(x=>typeof x==='string'&&x).join(' · '))+'</p></details>':'';
    return '<button class="related-row" data-related-symbol="'+escape(other)+'" aria-label="聚焦'+escape(stockName(other))+'"><strong>'+escape(stockName(other))+'</strong><small>'+escape(kinds[e.kind]?.name||e.kind)+strength+' ↗</small></button>'+evidence;
  }).join('');
  const peerChoice=statEdges.length>1?'<label class="small-head" for="universePeer">统计对照</label> <select id="universePeer">'+statEdges.map(e=>{const s=e.from===selected?e.to:e.from;return '<option value="'+escape(s)+'" '+(e===activeStat?'selected':'')+'>'+escape(stockName(s))+'</option>'}).join('')+'</select>':'';
  const markIds=new Set(markers.map(m=>m.id));
  const next=markIds.has('breakout')?'已观察到放量触发，下一步核对后续收盘能否守住原突破位。':
    markIds.has('volumeDry')&&markIds.has('compression')?'已观察到缩量和收窄，下一步等完整收盘价格与量能共同确认。':
    '后续仍需验证回调、缩量、收窄与突破的先后次序。';
  return '<section><div class="stock-title"><h2>'+escape(stock.name)+'</h2><small>'+escape(stock.symbol)+'</small></div><p class="dim">'+escape(selectedIndustry)+' · '+escape(day())+'</p>'+
    '<div class="stock-price">'+(finite(q.close)?fmt(q.close)+' 元':'收盘未取得')+'<span class="'+sign+'">'+signed(q.changePct)+'</span></div>'+
    '<canvas id="universeTrace" class="tiny-trace" role="img" aria-label="截至所选交易日的最近25根收盘，缺失处断开"></canvas>'+
    facts([['当日成交额',money(q.amount)],['总市值',money(q.marketCap)],['成交量 / 前20日均量',finite(q.volumeRatio)?fmt(q.volumeRatio)+' 倍':'未取得']])+
    '<p class="dim">行情 '+trustedLink(src.url,sourceName(src))+' · 截至 '+escape(day())+'</p>'+
    '<a id="universeDossier" class="action-link" href="./?stock='+encodeURIComponent(stock.symbol)+'#dossier">打开'+(latest()?'':'最新')+'研究档案 ↗</a></section>'+
    '<section><h3>量价结构</h3>'+(markers.length?markers.map(m=>'<span class="evidence-label">'+escape(m.label)+'</span>').join('')+'<p>'+escape(next)+'</p><p class="dim">研究标记 '+escape(day())+' · 原条件与失效参考见研究档案。</p>':
    '<p class="dim">'+(latest()&&currentHealth()?'本期没有可展示的结构证据。':'未保存该日研究判断，量价研究标记暂停。')+'</p>')+'</section>'+
    '<section><h3>股票关系</h3><div id="universeRelated">'+(relationList||'<p class="dim">'+(latest()?'已选图层暂无可核验关系。':'该日暂缺当时已取得且有出处的股票关系。')+'</p>')+'</div>'+
    (supported.length>18?'<p class="dim">列出 '+Math.min(18,supported.length)+' 条，共 '+supported.length+' 条；可切换图层。</p>':'')+
    '<p class="dim">行业分类 '+trustedLink(isrc.url,sourceName(isrc))+' · '+when(isrc.observedAt)+'</p></section>'+
    '<section><h3>行情联动验证</h3>'+(statEdges.length?'<p class="dim">只为调整后相关在分期检验中较一致的股票连线。原始统计可在此对照。</p>':'')+peerChoice+statsPanel(activeStat)+'</section>';
}
function eventSymbolPanel(event,impact){
  const next=impact.outcomes||[];
  const returns=[...new Set(next.map(o=>o.symbol))].map(symbol=>{
    const rows=next.filter(o=>o.symbol===symbol);
    return '<p><strong>'+escape(stockName(symbol))+'</strong> · '+(symbol===event.symbol?'直接涉及':'关系路径')+'</p>'+
      rows.map(o=>'<div class="window-row"><span>'+escape(String(o.horizon))+' 日 · '+escape(o.through||'待到期')+'</span><strong class="'+signClass(o.returnPct)+'">'+(finite(o.returnPct)?signed(o.returnPct):'尚不可核对')+'</strong></div>').join('');
  }).join('');
  const paths=impact.indirect||[];
  return '<h3>'+escape(event.title)+'</h3><p>直接涉及 '+escape(stockName(event.symbol))+' · '+trustedLink(event.url,event.source||'原始来源')+'</p>'+
    '<p class="dim">披露日期 '+escape(event.publishedDate||'未取得')+' · 首次取得 '+when(event.observedAt)+'</p>'+
    '<p class="dim">'+escape(impact.reason||'相关影响需继续核对。')+'</p>'+
    (paths.length?'<details class="disclosure"><summary>可能的间接路径 · '+paths.length+' 条</summary>'+paths.map(r=>'<p>'+escape(stockName(r.via||event.symbol))+' → '+escape(stockName(r.symbol))+' · '+trustedLink(r.evidence?.url,r.evidence?.title||r.relation||'产业链证据')+'</p>').join('')+'</details>':'<p class="dim">暂无有出处的间接产业链路径。</p>')+
    (returns?'<details class="disclosure"><summary>关联公司随后价格变化</summary><p>由观测后首个合资格收盘开始计算。'+(impact.anchorDate?'基准收盘 '+escape(impact.anchorDate)+'。':'')+'</p>'+returns+'</details>':'<p class="dim">事件后的可核对收盘样本尚未齐备。</p>');
}
function layerPanel(rotation,events,impact){
  const target=$('universeLayers');target.hidden=mode==='network';
  if(mode==='network'){target.textContent='';return}
  if(mode==='rotation'){
    const rows=rotation?.rows??[],flows=rotation?.shifts??[];
    target.innerHTML='<section><h2>板块活跃度迁移</h2><p class="dim">按当前行业归组。箭头比较放量股票占比的变化；资金实际去向缺少逐笔流向证据。</p>'+
      (flows.length?'<p>'+flows.slice(0,3).map(f=>escape(f.from)+' → '+escape(f.to)+' <span class="dim">活跃占比 '+signed(f.toChangePp??f.changePp,' 点')+'</span>').join('　')+'</p>':'<p class="dim">所选日期暂无可配对的活跃度变化。</p>')+
      '<div class="layer-table"><table><thead><tr><th>行业</th><th>活跃占比</th><th>占比变化</th><th>相对强弱</th><th>成交额</th><th>成交额覆盖</th><th>成交额变化</th><th>占已核验成交额</th><th>占全样本成交额</th></tr></thead><tbody>'+
      rows.map(row=>'<tr><td><button data-sector="'+escape(row.industry)+'">'+escape(row.industry)+'</button></td><td>'+ (finite(row.activityPct)?fmt(row.activityPct,1)+'%':'未取得') +'</td><td>'+signed(row.activityChangePp,' 点')+'</td><td>'+signed(row.relativePct,' 点')+'</td><td>'+money(row.amount)+'</td><td>'+escape(row.amountCoverage??'未知')+'/'+escape(row.count??'未知')+'</td><td>'+signed(row.amountChangePct)+'</td><td>'+(finite(row.observedSharePct)?fmt(row.observedSharePct,1)+'%':'未取得')+'</td><td>'+(finite(row.sampleSharePct)?fmt(row.sampleSharePct,1)+'%':'未取得')+'</td></tr>').join('')+
      '</tbody></table></div><p class="dim">活跃占比取量比至少 1.5 倍的股票。相对强弱与样本等权日涨跌比较。已核验成交额覆盖 '+escape(rotation?.coverage?.amounts??'未知')+'/'+escape(rotation?.coverage?.selected??'未知')+' 只。已核验占比以这些股票的实际成交额为分母，全样本占比要求所有样本均有数据。</p></section>';
  }else{
    const e=events.find(i=>i.id===selectedEvent),dayLabel=day();
    target.innerHTML='<section><h2>新闻冲击波</h2><p class="dim">显示截至 '+escape(dayLabel)+' 已观察到的样本公司消息。直接关联以披露主体为准。</p>'+
      (e&&impact?eventSymbolPanel(e,impact):'')+
      (events.length?'<div class="layer-table">'+events.slice(0,100).map(ev=>'<button class="scene-event" data-event-id="'+escape(ev.id)+'" data-observed-date="'+escape(String(ev.observedAt||'').slice(0,10))+'" aria-pressed="'+(ev.id===selectedEvent)+'"><span>'+escape(ev.title)+'</span><small>'+escape(stockName(ev.symbol))+' · '+escape(ev.publishedDate||'日期待核实')+' · '+escape(ev.source)+'</small></button>').join('')+'</div>':'<p>未取得截至所选日期可定位的样本公告。</p>')+
      '</section>';
  }
}
function statusText(){
  const {health,snapshot:s}=publication;
  const source=s.stocks.find(x=>x.priceSource)?.priceSource;
  app.dataset.state=health.state==='current'?'ready':health.state==='stale'?'stale':'unverified';
  $('universeStatus').textContent=(health.state==='current'?'行情截止 '+s.dataThrough:'历史快照 '+s.dataThrough+' · '+(health.message||'时效待核验'))+' · 数据取得 '+when(s.marketGeneratedAt);
  const provider=sourceName(source);
  $('universeSummary').textContent=s.stocks.length+' 只样本股票 · '+sectors.filter(g=>!['行业待核实','unclassified'].includes(g.id)).length+' 个行业 · '+provider.split(' / ')[0];
  $('universeSummary').title=provider;
}
function indexBar(){
  const indices=(snap().indices||[]).map(x=>{
    if(x.dataThrough===day())return x;
    const series=x.series?.close,close=series?.[dateIndex],before=series?.[dateIndex-1];
    return {...x,close,changePct:finite(close)&&finite(before)&&before>0?(close/before-1)*100:null};
  }).filter(x=>finite(x.close));
  $('universeIndices').innerHTML=indices.length?indices.map(x=>'<span title="'+escape(sourceName(x.source))+'">'+escape(x.name)+' '+fmt(x.close)+' <strong class="'+signClass(x.changePct)+'">'+signed(x.changePct)+'</strong></span>').join(''):'<span>所选日期指数行情未取得</span>';
}
function render(){
  if(!publication||!graph)return;
  const q=frame(),cm=concepts(),historical=!latest(),canMark=!historical&&currentHealth();
  app.dataset.mode=mode;app.dataset.date=day();app.dataset.historical=String(historical);app.dataset.selected=selected||'';
  if(!canMark)$('universeRadar').value='all';
  $('universeRadar').disabled=!canMark;$('universeConcept').disabled=historical||!cm.size;
  if(historical)$('universeConcept').value='';
  const visible=stocks.filter(s=>matchFilters(s,q.get(s.symbol),cm)),allowed=new Set(visible.map(s=>s.symbol));
  if(selected&&!allowed.has(selected)){selected=null;peer=null;app.dataset.selected=''}
  const edges=selected?relatedRows():[];
  const allGraphEdges=edges.filter(e=>drawableRelation(e)&&allowed.has(e.from)&&allowed.has(e.to));
  if(!selected&&mode==='network'){
    // Overview links use the same date and disclosure checks as the inspector.
    const business=['supplyChain','competition','concept'].filter(k=>activeKinds.has(k)).flatMap(rowsOf);
    for(const e of business){
      if(allowed.has(e.from)&&allowed.has(e.to)&&relationsForStock(rels(),e.from,day()).includes(e)&&drawableRelation(e))allGraphEdges.push(e);
      if(allGraphEdges.length>=10)break;
    }
    if(latest()&&rels().dataThrough===day()&&activeKinds.has('coMovement')){
      const stable=rowsOf('coMovement').filter(e=>allowed.has(e.from)&&allowed.has(e.to)&&drawableRelation(e));
      stable.sort((a,b)=>(b.strength??0)-(a.strength??0));
      allGraphEdges.push(...stable.slice(0,Math.max(0,10-allGraphEdges.length)));
    }
  }
  const rotation=mode==='rotation'?sectorRotation(snap(),day()):null;
  const eventSnapshot=mode==='events'?eventsAtDate():snap();
  const events=mode==='events'?visibleEvents(eventSnapshot,day()).filter(e=>allowed.has(e.symbol)):[];
  if(selectedEvent&&!events.some(e=>e.id===selectedEvent))selectedEvent=null;
  const event=events.find(e=>e.id===selectedEvent);
  const business=rels().supplyChain||[];
  const impact=event?eventImpact(eventSnapshot,event,day(),business):null;
  const dayEvents=mode==='events'?visibleEvents(eventSnapshot,day(),{dayOnly:true}):[];
  const pathSymbols=new Set((impact?.indirect||[]).map(r=>r.symbol));
  const graphEdges=mode==='network'?allGraphEdges:mode==='events'&&event?business.filter(e=>
    (e.from===event.symbol&&pathSymbols.has(e.to)||e.to===event.symbol&&pathSymbols.has(e.from))&&allowed.has(e.from)&&allowed.has(e.to)):[];
  document.querySelector('[data-zoom="links"]').hidden=!selected||!graphEdges.length;
  const nodes=stocks.map(s=>{const v=q.get(s.symbol);return {symbol:s.symbol,name:s.name,sectorId:sectorOf(s),changePct:v.changePct,volumeRatio:v.volumeRatio,amount:v.amount,marketCap:v.marketCap,opportunity:canMark&&s.opportunity===true}});
  const sizeBy=$('universeSize').value,knownSize=visible.filter(s=>finite(q.get(s.symbol)?.[sizeBy])&&q.get(s.symbol)[sizeBy]>0).length;
  graph.update({nodes,sectors,edges:graphEdges,sizeBy,visibleSymbols:[...allowed],selected,
    sectorFlows:rotation?.shifts??[],eventSymbols:mode==='events'?(impact?.direct??dayEvents.map(e=>e.symbol)).filter(x=>allowed.has(x)):[],
    indirectSymbols:(impact?.indirect||[]).map(r=>r.symbol).filter(x=>allowed.has(x))});
  $('graphEmpty').hidden=visible.length>0;$('graphEmpty').textContent=visible.length?'':'当前筛选没有匹配股票，可清除筛选。';
  $('universeVisible').textContent=visible.length+' 只可见';
  $('universeListCount').textContent='· '+visible.length;
  visibleList=visible;renderVisibleList();
  $('universeScale').textContent='大小按'+(sizeBy==='amount'?'成交额':'总市值')+'绘制，'+knownSize+'/'+visible.length+' 只有值；其余按统一参考大小。'+(historical?'按当前行业分类回看历史。':'点选股票展开有出处的关系。');
  if(selected){$('universeInspector').innerHTML=stockPanel(bySymbol.get(selected),q.get(selected),edges);drawTrace(bySymbol.get(selected))}
  else $('universeInspector').innerHTML=sampleOverview(visible,q);
  layerPanel(rotation,events,impact);indexBar();
  $('universeDate').value=String(dateIndex);$('universeDateLabel').textContent=day();
  $('universeLatest').disabled=latest();$('universeDate').setAttribute('aria-valuetext',day());
  $('universeReplayNote').textContent=historical?'历史行情重建 · 当前样本与行业分类':'已发布的最近收盘';
  $('universeFirstDate').textContent=snap().dates[0];$('universeLastDate').textContent=snap().dates.at(-1);
}
function renderVisibleList(){
  const target=$('universeList');
  if(!target.closest('details').open){target.textContent='';return}
  target.innerHTML=visibleList.slice(0,listLimit).map(s=>'<button type="button" class="lookup" data-symbol="'+escape(s.symbol)+'">'+escape(s.name)+' <small>'+escape(s.symbol.split('.')[0])+'</small></button>').join('')+
    (visibleList.length>listLimit?'<button type="button" id="universeListMore">显示更多股票</button>':'');
}
function stop(){
  if(timer)clearTimeout(timer);
  timer=null;$('universePlay').textContent='播放';$('universePlay').setAttribute('aria-pressed','false');
}
function setDate(i){
  if(!Number.isInteger(i)||i<0||i>=snap().dates.length)return;
  dateIndex=i;selectedEvent=null;render();
}
function play(){
  if(timer){stop();return}
  if(snap().dates.length<2)return;
  if(dateIndex===snap().dates.length-1)setDate(0);
  $('universePlay').textContent='暂停';$('universePlay').setAttribute('aria-pressed','true');
  function tick(){
    if(document.hidden||dateIndex>=snap().dates.length-1){stop();return}
    setDate(dateIndex+1);
    if(dateIndex>=snap().dates.length-1){stop();return}
    timer=setTimeout(tick,1200/Number($('universeSpeed').value));
  }
  timer=setTimeout(tick,1200/Number($('universeSpeed').value));
}
function selectSector(id){
  if(!sectors.some(s=>s.id===id))return;
  $('universeSector').value=id;selected=null;peer=null;render();graph.focusSector(id);
}
function checkShape(item){
  if(!item?.snapshot?.stocks?.length||!Array.isArray(item.snapshot.dates)||!item.snapshot.dates.length||
     item.snapshot.dates.at(-1)!==item.snapshot.dataThrough||!item.health?.state)throw Error('已发布的星图行情缺少日期或股票样本');
}
async function refresh(force=false){
  if(refreshFlight||(!force&&(document.hidden||Date.now()-lastFetch<300000)))return;
  lastFetch=Date.now();refreshFlight=true;
  try{
    const next=await loadUniversePublication();checkShape(next);
    const epoch=[next.snapshot.generatedAt,next.snapshot.marketGeneratedAt,next.snapshot.researchGeneratedAt,next.relations?.generatedAt,next.health.state,next.health.expectedThrough].join('|');
    if(epoch===epochKey&&publication){publication=next;statusText();return}
    const oldDay=publication?day():null,wasLatest=!publication||latest();
    publication=next;epochKey=epoch;recentFrames=new Map();stocks=snap().stocks;bySymbol=new Map(stocks.map(s=>[s.symbol,s]));
    const counts=new Map();
    for(const s of stocks)counts.set(sectorOf(s),(counts.get(sectorOf(s))||0)+1);
    sectors=[...counts].map(([id,count])=>({id,name:sectorName(id),count})).sort((a,b)=>b.count-a.count||a.id.localeCompare(b.id,'zh-CN'));
    const last=snap().dates.length-1,previous=snap().dates.indexOf(oldDay);
    dateIndex=wasLatest||previous<0?last:previous;
    if(!bySymbol.has(selected))selected=null;
    $('universeWorkspace').hidden=false;$('universeError').hidden=true;$('universeSearch').disabled=false;
    $('universeDate').max=String(last);$('universePlay').disabled=!last;
    graphInit();configureControls();statusText();render();
    if(requestedSymbol){
      const symbol=requestedSymbol.toUpperCase();requestedSymbol=null;
      if(personSymbol(symbol)&&bySymbol.has(symbol))selectStock(symbol,true);
      else{$('universeSearch').value=symbol;search();announce('该股票未纳入本次星图样本')}
    }
  }catch(error){
    if(publication&&graph){
      publication={...publication,health:{state:'unverified',message:'更新无法核验，保留上次快照'}};statusText();render();
    }else{
      app.dataset.state='error';$('universeWorkspace').hidden=true;$('universeSearch').disabled=true;
      $('universeError').hidden=false;$('universeError').querySelector('p').textContent=String(error?.message||'请稍后重新读取');
      $('universeStatus').textContent='读取失败，无法判断市场状态';
    }
    epochKey=null;
  }finally{refreshFlight=false}
}
function toggleFull(){
  const fallback=()=>{app.classList.toggle('expanded');reflectFull()};
  if(document.fullscreenElement){void document.exitFullscreen().catch(fallback);return}
  if(app.classList.contains('expanded')){fallback();return}
  if(typeof app.requestFullscreen==='function')void app.requestFullscreen().catch(fallback);else fallback();
}
function reflectFull(){
  const full=Boolean(document.fullscreenElement)||app.classList.contains('expanded');
  $('universeFullscreen').setAttribute('aria-pressed',String(full));$('universeFullscreen').textContent=full?'退出全屏':'全屏';
}
app.addEventListener('click',ev=>{
  const button=ev.target.closest('button');
  if(!button)return;
  if(button.dataset.mode){setMode(button.dataset.mode);return}
  if(button.dataset.zoom){
    if(button.dataset.zoom==='home'){selected=null;peer=null;$('universeSector').value='';render();graph.reset()}
    else if(button.dataset.zoom==='links')graph.fitConnections();
    else graph.zoomBy(button.dataset.zoom==='in'?1.5:1/1.5);
    return;
  }
  if(button.dataset.symbol){selectStock(button.dataset.symbol);return}
  if(button.dataset.relatedSymbol){selectStock(button.dataset.relatedSymbol);return}
  if(button.dataset.sector){selectSector(button.dataset.sector);return}
  if(button.dataset.eventId){
    selectedEvent=button.dataset.eventId;
    const event=visibleEvents(eventsAtDate(),day()).find(e=>e.id===selectedEvent);
    if(event&&bySymbol.has(event.symbol))selectStock(event.symbol);else render();
    return;
  }
  switch(button.id){
    case 'universeListMore':listLimit+=60;renderVisibleList();break;
    case 'universeRetry':void refresh(true);break;
    case 'universeReset':showReset();break;
    case 'universeFullscreen':toggleFull();break;
    case 'universePlay':play();break;
    case 'universeLatest':stop();setDate(snap().dates.length-1);break;
  }
});
$('universeSearch').addEventListener('input',search);
$('universeSearch').addEventListener('keydown',e=>{
  if(e.key==='Escape'){$('universeResults').hidden=true;return}
  const choice=$('universeResults').querySelector('button');
  if(e.key==='Enter'&&choice&&!$('universeResults').hidden){e.preventDefault();selectStock(choice.dataset.symbol)}
  if(e.key==='ArrowDown'&&choice&&!$('universeResults').hidden){e.preventDefault();choice.focus()}
});
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.search-wrap'))$('universeResults').hidden=true});
$('universeDate').addEventListener('input',()=>{stop();setDate(Number($('universeDate').value))});
app.addEventListener('change',ev=>{
  const el=ev.target;
  if(el.dataset.kind){if(el.checked)activeKinds.add(el.dataset.kind);else activeKinds.delete(el.dataset.kind);render();return}
  if(el.id==='universePeer'){peer=el.value;render();return}
  if(el.id==='universeSector'){
    if(el.value)selectSector(el.value);else{selected=null;peer=null;render();graph.reset()}return;
  }
  if(['universeSize','universeConcept','universeDirection','universeRadar'].includes(el.id))render();
});
$('universeList').closest('details').addEventListener('toggle',renderVisibleList);
document.addEventListener('fullscreenchange',reflectFull);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&app.classList.contains('expanded')){app.classList.remove('expanded');reflectFull()}});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();else void refresh()});
window.addEventListener('focus',()=>void refresh());
window.setInterval(()=>void refresh(),300000);
$('universeFilters').open=window.innerWidth>900;
void refresh(true);
