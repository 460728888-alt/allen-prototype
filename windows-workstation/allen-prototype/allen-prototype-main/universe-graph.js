// The overview places industry clusters only. Stock positions within them are
// stable identifiers for navigation; distance never measures a business link.
const TAU = 2 * Math.PI;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const INK = '#d9e8f1';
const UP = '#ff827a';
const DOWN = '#50cdb0';
const FLAT = '#b1c8d7';
const UNKNOWN = '#738293';
const EDGE = {
  industry: {color:'#769fb8', dash:[]},
  concept: {color:'#b999ed', dash:[2,4]},
  supplyChain: {color:'#f1b673', dash:[]},
  competition: {color:'#eb8da7', dash:[7,3,2,3]},
  coMovement: {color:'#54ccd5', dash:[5,4]}
};
const edgeNames = {industry:'同行业',concept:'共同概念',supplyChain:'产业链',competition:'竞争关系',coMovement:'历史联动'};
const FONT = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const numeric = n => typeof n === 'number' && Number.isFinite(n);
const positive = n => numeric(n) && n > 0;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const keyOrder = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const pct = n => numeric(n) ? (n > 0 ? '+' : '') + n.toFixed(2) + '%' : '涨跌未取得';
const priceColor = n => !numeric(n) ? UNKNOWN : n > 0 ? UP : n < 0 ? DOWN : FLAT;

function hash(key) {
  let n = 2166136261;
  for (const ch of key) n = Math.imul(n ^ ch.charCodeAt(0), 16777619);
  return n >>> 0;
}

export function layoutUniverse(nodes = [], sectors = []) {
  const names = new Map(sectors.map(s => [s.id,s.name]));
  const grouped = new Map(), positions = new Map();
  for (const stock of nodes) {
    if (!stock?.symbol || positions.has(stock.symbol)) continue;
    const id = stock.sectorId || 'unclassified';
    if (!grouped.has(id)) grouped.set(id, {id,name:names.get(id) || (id==='unclassified'?'行业未核实':id),stocks:[]});
    grouped.get(id).stocks.push(stock.symbol);
    positions.set(stock.symbol, null);
  }
  const groups = [...grouped.values()].sort((a,b) => b.stocks.length-a.stocks.length || keyOrder(a.id,b.id));
  const placed = [];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const g of groups) {
    g.stocks.sort(keyOrder);
    g.r = g.stocks.length===1 ? 12 : 15 + 10 * Math.sqrt(g.stocks.length);
    const angle = hash(String(g.id)) / 0x100000000 * TAU;
    let x = 0, y = 0, attempts = 0;
    while (placed.some(p => (p.x-x)**2 + (p.y-y)**2 < (p.r+g.r+9)**2)) {
      attempts++;
      if (attempts > 6000) { x = right+g.r+10; y = 0; break; }
      const theta = angle + GOLDEN * attempts, r = (g.r+9) * 1.08 * Math.sqrt(attempts);
      x = 1.32 * r * Math.cos(theta);
      y = 0.90 * r * Math.sin(theta);
    }
    Object.assign(g, {x,y});
    placed.push(g);
    left = Math.min(left,x-g.r); right = Math.max(right,x+g.r);
    top = Math.min(top,y-g.r); bottom = Math.max(bottom,y+g.r);
    for (const [i,symbol] of g.stocks.entries()) {
      const t = angle + i * GOLDEN;
      const r = g.stocks.length === 1 ? 0 : (g.r-5) * Math.sqrt((i+0.55)/g.stocks.length);
      positions.set(symbol, {symbol,sectorId:g.id,x:x+r*Math.cos(t),y:y+r*Math.sin(t)*0.82});
    }
  }
  const bounds = groups.length ? {left,right,top,bottom} : {left:-1,right:1,top:-1,bottom:1};
  return {groups,positions,bounds};
}

// Keep each galaxy's data points and radius rigid. Only the space between
// industry centres is expanded for a wide, shallow homepage viewport.
export function fitUniverseViewport(source,width,height,wide=false,portrait=false) {
  const availableWidth=Math.max(32,wide?width*.84:width-54);
  const availableHeight=Math.max(32,wide?height-clamp(height*.16,36,56):height-76);
  const {left,right,top,bottom}=source.bounds;
  if(portrait && height>width && source.groups.length>1){
    const positions=new Map();
    const groups=source.groups.map(g=>{
      const x=-g.y,y=g.x;
      for(const symbol of g.stocks){
        const p=source.positions.get(symbol);
        positions.set(symbol,{...p,x:x+(p.x-g.x),y:y+(p.y-g.y)});
      }
      return {...g,x,y};
    });
    const bounds={left:-bottom,right:-top,top:left,bottom:right};
    return {layout:{groups,positions,bounds},scale:Math.max(.02,Math.min(availableWidth/(bottom-top),availableHeight/(right-left)))};
  }
  const verticalScale=availableHeight/Math.max(1,bottom-top);
  const wantedWidth=availableWidth/verticalScale;
  let layout=source;
  if(wide&&source.groups.length>1&&wantedWidth>right-left){
    let first=source.groups[0],last=first;
    for(const g of source.groups){
      if(g.x<first.x)first=g;
      if(g.x>last.x)last=g;
    }
    const span=last.x-first.x;
    if(span>1e-6){
      const midpoint=(last.x+first.x)/2;
      const stretch=Math.max(1,(wantedWidth-first.r-last.r)/span);
      const positions=new Map(),groups=[];
      let newLeft=Infinity,newRight=-Infinity;
      for(const g of source.groups){
        const x=midpoint+(g.x-midpoint)*stretch, dx=x-g.x;
        groups.push({...g,x});
        newLeft=Math.min(newLeft,x-g.r);newRight=Math.max(newRight,x+g.r);
        for(const symbol of g.stocks){
          const p=source.positions.get(symbol);
          positions.set(symbol,{...p,x:p.x+dx});
        }
      }
      layout={groups,positions,bounds:{left:newLeft,right:newRight,top,bottom}};
    }
  }
  const scale=Math.max(.02,Math.min(availableWidth/Math.max(1,layout.bounds.right-layout.bounds.left),verticalScale));
  return {layout,scale};
}

export function selectGraphEdges(edges, visible, selected = null, limit = 48) {
  const unique = new Map();
  for (const edge of Array.isArray(edges) ? edges : []) {
    const from = edge?.from ?? edge?.source, to = edge?.to ?? edge?.target, kind = edge?.kind ?? edge?.type;
    if (!Object.hasOwn(EDGE,kind) || !visible.has(from) || !visible.has(to) || from === to) continue;
    if (selected && from !== selected && to !== selected) continue;
    const strength = numeric(edge.strength) ? clamp(Math.abs(edge.strength),0,1) : null;
    const directed = edge.directed === true && kind === 'supplyChain';
    const endpoints = directed || from < to ? [from,to] : [to,from];
    const key = JSON.stringify([kind,...endpoints]);
    const previous = unique.get(key);
    if (previous) {
      // Multiple disclosures can describe one pair. Ambiguous strength gets a uniform line.
      if (previous.strength !== strength) previous.strength = null;
    } else {
      unique.set(key,{from:endpoints[0],to:endpoints[1],kind,strength,directed});
    }
  }
  return [...unique.values()].sort((a,b)=>(b.strength ?? -1)-(a.strength ?? -1) ||
    keyOrder(a.kind,b.kind) || keyOrder(a.from,b.from) || keyOrder(a.to,b.to)).slice(0,limit);
}

function circle(ctx, x, y, radius) {
  ctx.beginPath(); ctx.arc(x,y,radius,0,TAU);
}
function ellipse(ctx,x,y,r) {
  ctx.beginPath(); ctx.ellipse(x,y,r,r*0.84,-0.035,0,TAU);
}
function textStyle(ctx,size,weight=450) { ctx.font=weight+' '+size+'px '+FONT; }

export function createUniverseGraph(canvas, callbacks = {}) {
  let ctx;
  try { ctx = canvas.getContext('2d'); } catch { ctx = null; }
  if (!ctx) {
    const message=document.createElement('p');
    message.setAttribute('role','status');
    message.textContent='浏览器图形绘制不可用，仍可使用搜索和右侧资料查看股票。';
    canvas.insertAdjacentElement('afterend',message); canvas.dataset.renderState='unavailable';
    const noop=()=>{};
    return {update:noop,focusStock:noop,focusSector:noop,fitConnections:noop,reset:noop,zoomBy:noop,destroy:()=>message.remove()};
  }
  if (!canvas.hasAttribute('tabindex')) canvas.tabIndex = 0;
  if (!canvas.hasAttribute('aria-label')) canvas.setAttribute('aria-label','A股行业星图，方向键平移，加减键缩放，Home 回到全景；也可使用股票搜索和行业列表。');
  canvas.style.touchAction='none';
  canvas.dataset.renderState='ready';
  let state={nodes:[],sectors:[],edges:[],sizeBy:'amount',selected:null};
  let sourceLayout=layoutUniverse(),layout=sourceLayout,signature=null;
  let stockBySymbol=new Map(),visible=new Set(),groupsById=new Map();
  let projectedSource=null,projectedWidth=0,projectedHeight=0;
  let activeSector=null, sectorMembers=new Map(), links=[], connected=new Set(), events=new Set(), indirect=new Set();
  let maxMetric=0, width=0, height=0, pixelRatio=1, baseScale=1, zoom=1, cx=0, cy=0;
  let frame=0, dead=false, lastView='', pulseStart=-Infinity, pulseKey='', hovering=null, hits=[];
  const touches=new Map(), motion=window.matchMedia('(prefers-reduced-motion: reduce)');
  let dragged=false, lastPointer=null, edgeHits=[], labelHits=[];
  const controller=new AbortController(), listen=(target,type,fn,opts={})=>
    target.addEventListener(type,fn,{...opts,signal:controller.signal});
  const project=(x,y)=>({x:(x-cx)*baseScale*zoom+width/2,y:(y-cy)*baseScale*zoom+height/2});
  const world=(x,y)=>({x:(x-width/2)/(baseScale*zoom)+cx,y:(y-height/2)/(baseScale*zoom)+cy});
  const announce=()=>{
    const level=zoom>=1.55?'stocks':'sectors';
    Object.assign(canvas.dataset,{level,zoom:zoom.toFixed(2),selected:state.selected||'',sector:activeSector||'',
      centerX:cx.toFixed(2),centerY:cy.toFixed(2)});
    const view=JSON.stringify([level,+zoom.toFixed(2),activeSector]);
    if(view!==lastView){lastView=view;callbacks.onView?.({level,zoom,sectorId:activeSector});}
  };
  function request(){if(!dead&&!frame)frame=requestAnimationFrame(draw);}
  function boundaries(){
    const b=layout.bounds, mx=width/(baseScale*zoom)*0.38, my=height/(baseScale*zoom)*0.38;
    cx=clamp(cx,b.left-mx,b.right+mx); cy=clamp(cy,b.top-my,b.bottom+my);
  }
  function resize(){
    const rect=canvas.getBoundingClientRect();
    width=Math.max(1,rect.width); height=Math.max(1,rect.height); pixelRatio=Math.min(2,window.devicePixelRatio||1);
    const w=Math.round(width*pixelRatio), h=Math.round(height*pixelRatio);
    if(canvas.width!==w||canvas.height!==h){canvas.width=w; canvas.height=h;}
    if(projectedSource!==sourceLayout||projectedWidth!==width||projectedHeight!==height){
      const wide=callbacks.fitWide===true, previous=layout, oldGroups=groupsById;
      const view=fitUniverseViewport(sourceLayout,width,height,wide,canvas.id==='universeCanvas');
      layout=view.layout;baseScale=view.scale;
      groupsById=new Map(layout.groups.map(g=>[g.id,g]));
      if(projectedSource===sourceLayout&&previous!==layout){
        const oldStock=previous.positions.get(state.selected);
        const focusOnStock=activeSector&&oldStock?.sectorId===activeSector;
        const oldFocus=focusOnStock?oldStock:oldGroups.get(activeSector);
        const newFocus=focusOnStock?layout.positions.get(state.selected):groupsById.get(activeSector);
        if(oldFocus&&newFocus){cx+=newFocus.x-oldFocus.x;cy+=newFocus.y-oldFocus.y;}
        else {
          const fraction=(cx-previous.bounds.left)/Math.max(1,previous.bounds.right-previous.bounds.left);
          cx=layout.bounds.left+fraction*(layout.bounds.right-layout.bounds.left);
          const vertical=(cy-previous.bounds.top)/Math.max(1,previous.bounds.bottom-previous.bounds.top);
          cy=layout.bounds.top+vertical*(layout.bounds.bottom-layout.bounds.top);
        }
      }
      projectedSource=sourceLayout;projectedWidth=width;projectedHeight=height;
      hovering=null;
    }
    request();
  }
  function reset(){
    const b=layout.bounds;
    cx=(b.left+b.right)/2;cy=(b.top+b.bottom)/2;zoom=1;activeSector=null;hovering=null;
    request();
  }
  function setZoom(value, px=width/2, py=height/2){
    const anchor=world(px,py);
    zoom=clamp(value,.65,12);
    cx=anchor.x-(px-width/2)/(baseScale*zoom);cy=anchor.y-(py-height/2)/(baseScale*zoom);
    boundaries();request();
  }
  function zoomBy(factor){if(positive(factor))setZoom(zoom*factor);}
  function focusSector(id){
    const g=groupsById.get(id);
    if(!g||!sectorMembers.get(id)?.length)return false;
    cx=g.x;cy=g.y;zoom=clamp(Math.min(width,height)*.34/(g.r*baseScale),1.75,8);
    activeSector=id;hovering=null;request();return true;
  }
  function focusStock(symbol){
    const p=layout.positions.get(symbol);
    if(!p||!visible.has(symbol))return false;
    const g=groupsById.get(p.sectorId);
    cx=p.x;cy=p.y;zoom=clamp(Math.min(width,height)*.36/(g.r*baseScale),2.1,10);
    activeSector=p.sectorId;state={...state,selected:symbol};refreshLinks();hovering=null;request();return true;
  }
  function fitConnections(){
    const points=[...new Set([state.selected,...connected])].map(s=>layout.positions.get(s)).filter(Boolean);
    if(points.length<2)return state.selected?focusStock(state.selected):false;
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
    const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
    cx=(l+r)/2;cy=(t+b)/2;
    zoom=clamp(Math.min((width-62)/(baseScale*Math.max(1,r-l)),(height-70)/(baseScale*Math.max(1,b-t))),.72,7);
    hovering=null;request();return true;
  }
  function refreshLinks(){
    links=selectGraphEdges(state.edges,visible,state.selected,48);
    connected=new Set(links.flatMap(e=>[e.from,e.to]));
  }
  function update(patch={}){
    state={...state,...patch};
    const nodes=Array.isArray(state.nodes)?state.nodes:[];
    const sectors=Array.isArray(state.sectors)?state.sectors:[];
    const key=JSON.stringify([nodes.map(n=>[n.symbol,n.sectorId]).sort((a,b)=>keyOrder(a[0],b[0])),
      sectors.map(s=>[s.id,s.name]).sort((a,b)=>keyOrder(a[0],b[0]))]);
    if(key!==signature){
      signature=key;sourceLayout=layoutUniverse(nodes,sectors);
      resize();reset();
    }
    stockBySymbol=new Map(nodes.map(s=>[s.symbol,s]));
    const filter=state.visibleSymbols==null?null:new Set(state.visibleSymbols);
    visible=new Set(nodes.filter(s=>!filter||filter.has(s.symbol)).map(s=>s.symbol));
    sectorMembers=new Map(layout.groups.map(g=>[g.id,g.stocks.filter(s=>visible.has(s))]));
    events=new Set(state.eventSymbols||[]);indirect=new Set(state.indirectSymbols||[]);
    maxMetric=0;
    for(const s of nodes){const metric=s[state.sizeBy];if(positive(metric))maxMetric=Math.max(maxMetric,metric);}
    refreshLinks();
    const nextPulse=JSON.stringify([state.date||'', [...events].sort(),nodes.filter(s=>s.volumeRatio>=1.5).map(s=>s.symbol)]);
    if(nextPulse!==pulseKey){pulseKey=nextPulse;pulseStart=performance.now();}
    if(hovering&&!((hovering.symbol&&visible.has(hovering.symbol))||sectorMembers.get(hovering.sectorId)?.length))hovering=null;
    request();
  }
  function backdrop(){
    const fade=ctx.createRadialGradient(width*.48,height*.42,0,width*.5,height*.48,Math.max(width,height)*.76);
    fade.addColorStop(0,'#192c44');fade.addColorStop(.48,'#0e1b32');fade.addColorStop(1,'#070d1b');
    ctx.fillStyle=fade;ctx.fillRect(0,0,width,height);
    // A coordinate grid, never additional "stars" that might be read as equities.
    let spacing=65*baseScale*zoom;
    while(spacing<54)spacing*=2;
    while(spacing>125)spacing/=2;
    const origin=project(0,0);
    ctx.strokeStyle='rgba(144,171,208,.042)';ctx.lineWidth=1;ctx.beginPath();
    for(let x=((origin.x%spacing)+spacing)%spacing;x<width;x+=spacing){ctx.moveTo(x,0);ctx.lineTo(x,height);}
    for(let y=((origin.y%spacing)+spacing)%spacing;y<height;y+=spacing){ctx.moveTo(0,y);ctx.lineTo(width,y);}
    ctx.stroke();
    // Coordinate guides stay behind every data point and never connect securities.
    ctx.save();ctx.translate(origin.x,origin.y);ctx.rotate(-.19);
    ctx.strokeStyle='rgba(159,184,223,.115)';ctx.setLineDash([2,7]);ctx.beginPath();
    for(const n of [2,4,6]){const r=spacing*n;ctx.moveTo(r,0);ctx.ellipse(0,0,r,r*.67,0,0,TAU);}
    ctx.stroke();ctx.restore();
  }
  function arrowHead(x,y,angle,size){
    ctx.beginPath();ctx.moveTo(x,y);
    ctx.lineTo(x-size*Math.cos(angle-.46),y-size*Math.sin(angle-.46));
    ctx.lineTo(x-size*Math.cos(angle+.46),y-size*Math.sin(angle+.46));ctx.closePath();ctx.fill();
  }
  function drawLinks(){
    let count=0;
    for(const edge of links){
      const p=layout.positions.get(edge.from),q=layout.positions.get(edge.to);
      if(!p||!q)continue;
      const a=project(p.x,p.y),b=project(q.x,q.y);
      if(Math.max(a.x,b.x)<0||Math.min(a.x,b.x)>width||Math.max(a.y,b.y)<0||Math.min(a.y,b.y)>height)continue;
      const style=EDGE[edge.kind];
      ctx.globalAlpha=state.selected ? .82 : .48;ctx.strokeStyle=style.color;ctx.fillStyle=style.color;
      ctx.lineWidth=edge.strength===null?1.15:.7+edge.strength*2.35;ctx.setLineDash(style.dash);
      ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();ctx.setLineDash([]);
      if(edge.directed){const angle=Math.atan2(b.y-a.y,b.x-a.x);arrowHead(b.x-6*Math.cos(angle),b.y-6*Math.sin(angle),angle,6);}
      edgeHits.push({a,b,edge});count++;
    }
    ctx.globalAlpha=1;
    return count;
  }
  function drawRotation(){
    if(!Array.isArray(state.sectorFlows))return;
    for(const flow of state.sectorFlows.slice(0,12)){
      const g=groupsById.get(flow.from),h=groupsById.get(flow.to);
      if(!g||!h||g===h||!sectorMembers.get(g.id)?.length||!sectorMembers.get(h.id)?.length||!numeric(flow.changePp)||flow.changePp===0)continue;
      const a=project(g.x,g.y),b=project(h.x,h.y);
      const angle=Math.atan2(b.y-a.y,b.x-a.x), inset=Math.min(24,Math.hypot(b.x-a.x,b.y-a.y)*.18);
      const x=b.x-inset*Math.cos(angle),y=b.y-inset*Math.sin(angle);
      ctx.strokeStyle='#e7ae6c';ctx.fillStyle='#e7ae6c';ctx.globalAlpha=.76;ctx.lineWidth=1.6;
      ctx.setLineDash([6,6]);ctx.beginPath();ctx.moveTo(a.x+inset*Math.cos(angle),a.y+inset*Math.sin(angle));
      ctx.lineTo(x,y);ctx.stroke();ctx.setLineDash([]);arrowHead(x,y,angle,7);ctx.globalAlpha=1;
    }
  }
  function starRadius(stock,ratio){
    const value=stock[state.sizeBy];
    const weight=positive(value)&&positive(maxMetric)?Math.sqrt(value/maxMetric):0;
    return clamp((2.3+6*weight)*ratio,1.45,11);
  }
  function placeLabels(labels,overview){
    const taken=[];
    const overviewLimit=clamp(Math.floor(Math.min(width/52,width*height/30000)),4,14);
    const max=overview?overviewLimit:Math.min(74,Math.max(10,Math.floor(width*height/4000)));
    const gutterX=overview?12:3,gutterY=overview?7:1;
    let sectorCount=0;
    labels.sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||b.priority-a.priority||keyOrder(a.text,b.text));
    for(const item of labels){
      if(taken.length>=max)break;
      const {x,y,text,size,primary,ink}=item;
      if(x<0||x>width||y < -12||y>height+12)continue;
      textStyle(ctx,size,primary?620:500);
      const w=ctx.measureText(text).width+10,h=size+7;
      if(w>width-12)continue;
      const lx=clamp(x-w/2,6,width-w-6);
      // The selected or pointed label gets the first free lane at the edge of its orbit.
      const offsets=item.pinned?[0,-h-8,h+8,-2*(h+8),2*(h+8)]:item.primary?[0,-h-3,h+3]:[0];
      let bounds;
      for(const dy of offsets){
        const ty=item.pinned?clamp(y+dy-h/2,4,Math.max(4,height-h-4)):y+dy-h/2;
        const candidate={l:lx,r:lx+w,t:ty,b:ty+h};
        if(candidate.t<3||candidate.b>height-3)continue;
        if(canvas.id==='universeCanvas' && ((candidate.t<37&&candidate.l<170)||(candidate.b>height-65&&candidate.r>width-130)))continue;
        if(!taken.some(b=>!(candidate.r+gutterX<b.l||candidate.l>b.r+gutterX||
          candidate.b+gutterY<b.t||candidate.t>b.b+gutterY))){bounds=candidate;break;}
      }
      if(!bounds)continue;
      taken.push(bounds);labelHits.push({...bounds,symbol:item.symbol,sectorId:item.sectorId});
      if(!item.symbol)sectorCount++;
      ctx.fillStyle=primary?'rgba(13,27,47,.93)':'rgba(11,23,40,.85)';
      ctx.beginPath();ctx.roundRect(bounds.l,bounds.t,w,h,4);ctx.fill();
      if(primary){ctx.strokeStyle=item.pinned?'#93daca':'rgba(147,184,213,.35)';ctx.lineWidth=.7;ctx.stroke();}
      ctx.fillStyle=ink;ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillText(text,bounds.l+w/2,bounds.t+h/2+.5);
    }
    canvas.dataset.visibleSectorLabels=String(sectorCount);
  }
  function tooltip(){
    if(!hovering||!lastPointer)return;
    const s=stockBySymbol.get(hovering.symbol),g=groupsById.get(hovering.sectorId);
    const edge=hovering.edge;
    if(!s&&!g&&!edge)return;
    const lines=edge?[edgeNames[edge.kind],(stockBySymbol.get(edge.from)?.name||edge.from)+' · '+(stockBySymbol.get(edge.to)?.name||edge.to)]:s?[s.name+'  '+s.symbol,pct(s.changePct)+(positive(s.volumeRatio)?'  ·  量比 '+s.volumeRatio.toFixed(2):'')]:
      [g.name+'  ·  '+(sectorMembers.get(g.id)?.length||0)+' 只','点选行业查看个股'];
    textStyle(ctx,12,550);
    const w=Math.min(width-10,Math.max(...lines.map(v=>ctx.measureText(v).width))+20),h=46;
    const x=clamp(lastPointer.x+14,5,Math.max(5,width-w-5)),y=clamp(lastPointer.y-h-9,5,Math.max(5,height-h-5));
    ctx.fillStyle='#132937';ctx.strokeStyle='#466274';ctx.lineWidth=1;
    ctx.fillRect(x,y,w,h);ctx.strokeRect(x+.5,y+.5,w-1,h-1);
    ctx.textAlign='left';ctx.textBaseline='middle';ctx.fillStyle=INK;ctx.fillText(lines[0],x+9,y+14,w-17);
    textStyle(ctx,11);ctx.fillStyle='#bbd1db';ctx.fillText(lines[1],x+9,y+32,w-17);
  }
  function draw(now){
    frame=0;if(dead||!width||!height)return;
    ctx.setTransform(pixelRatio,0,0,pixelRatio,0,0);
    ctx.globalAlpha=1;ctx.setLineDash([]);backdrop();
    const scale=baseScale*zoom, overview=zoom<1.55;
    const delta=now-pulseStart;
    const animate=!document.hidden&&!motion.matches&&delta>=0&&delta<1900;
    const phase=animate?(delta%950)/950:0;
    const visibleGroups=[], labels=[];
    hits=[];edgeHits=[];labelHits=[];
    for(const g of layout.groups){
      const symbols=sectorMembers.get(g.id);
      if(!symbols?.length)continue;
      const p=project(g.x,g.y),r=g.r*scale;
      if(p.x+r<0||p.y+r<0||p.x-r>width||p.y-r>height)continue;
      visibleGroups.push({g,p,r,symbols});
      const grouped=symbols.length>1 || activeSector===g.id;
      if(grouped && r<Math.max(width,height)*1.6){
        const halo=ctx.createRadialGradient(p.x,p.y,0,p.x,p.y,r+2);
        halo.addColorStop(0,'rgba(80,144,167,.34)');halo.addColorStop(.58,'rgba(58,94,148,.23)');halo.addColorStop(1,'rgba(93,116,175,.065)');
        ctx.fillStyle=halo;ellipse(ctx,p.x,p.y,r);ctx.fill();
      }
      if(grouped){
        ctx.strokeStyle=activeSector===g.id?'#8fded2':'rgba(135,176,209,.42)';
        ctx.lineWidth=activeSector===g.id?1.35:.8;ellipse(ctx,p.x,p.y,r);ctx.stroke();
      }
      if(overview||activeSector===g.id){
        hits.push({sectorId:g.id,x:p.x,y:p.y,r});
        labels.push({sectorId:g.id,text:g.name+' · '+symbols.length,x:p.x,y:p.y+r*.83+6,size:overview?11:12,
          ink:activeSector===g.id?INK:'#b6cbd6',pinned:activeSector===g.id||hovering?.sectorId===g.id,
          priority:hovering?.sectorId===g.id?195:activeSector===g.id?150:(overview?65:10)+Math.min(35,symbols.length),primary:true});
      }
    }
    const edgeCount=drawLinks();drawRotation();
    let count=0, pulses=0;
    for(const {g,symbols} of visibleGroups){
      const stride=overview?Math.max(1,Math.ceil(symbols.length/Math.max(4,Math.ceil(430*symbols.length/visible.size)))):1;
      for(let i=0;i<symbols.length;i++){
        const symbol=symbols[i],selected=symbol===state.selected,linked=!!state.selected&&connected.has(symbol);
        const direct=events.has(symbol), possible=indirect.has(symbol);
        if(overview&&i%stride&&!selected&&!linked&&!direct&&!possible)continue;
        const stock=stockBySymbol.get(symbol), pos=layout.positions.get(symbol),p=project(pos.x,pos.y);
        if(p.x < -14||p.x > width+14||p.y < -14||p.y > height+14)continue;
        const color=priceColor(stock.changePct);
        const sized=state.sizeBy==='marketCap'||state.sizeBy==='amount';
        const hasMetric=!sized||positive(stock[state.sizeBy]);
        const ratio=overview?clamp(scale*.6,.54,1.10):clamp(scale*.53,1.05,1.7);
        const r=starRadius(stock,ratio)+(selected?1.4:0);
        const anomaly=positive(stock.volumeRatio)&&stock.volumeRatio>=1.5;
        if(anomaly){
          const extent=r*(1.9+Math.min(1.7,stock.volumeRatio/3))+2;
          const glow=ctx.createRadialGradient(p.x,p.y,r*.4,p.x,p.y,extent);
          glow.addColorStop(0,color+'9c');glow.addColorStop(.35,color+'43');glow.addColorStop(1,color+'00');
          ctx.fillStyle=glow;circle(ctx,p.x,p.y,extent);ctx.fill();
        }
        ctx.fillStyle=hasMetric?color:'#0d202e';ctx.strokeStyle=color;ctx.lineWidth=1.25;
        circle(ctx,p.x,p.y,r);ctx.fill();if(!hasMetric)ctx.stroke();
        if(hasMetric&&r>=2.1){ctx.fillStyle='rgba(242,252,255,.80)';circle(ctx,p.x-r*.12,p.y-r*.16,Math.max(.65,r*.30));ctx.fill();}
        if(stock.opportunity){
          ctx.strokeStyle='#eccb85';ctx.lineWidth=1;
          ctx.beginPath();ctx.moveTo(p.x,p.y-r-3);ctx.lineTo(p.x+2.8,p.y-r-6);ctx.lineTo(p.x,p.y-r-9);
          ctx.lineTo(p.x-2.8,p.y-r-6);ctx.closePath();ctx.stroke();
        }
        if(direct||possible||selected){
          ctx.setLineDash(possible&&!direct?[2,3]:[]);
          ctx.strokeStyle=selected?'#f2fafb':direct?'#f4cb7e':'#c3a9dc';ctx.lineWidth=selected?1.5:1.15;
          circle(ctx,p.x,p.y,r+4);ctx.stroke();ctx.setLineDash([]);
        }
        if(animate&&pulses<14&&(direct||anomaly)){
          ctx.strokeStyle=direct?'#f3c881':color;ctx.globalAlpha=(1-phase)*.65;ctx.lineWidth=1;
          circle(ctx,p.x,p.y,r+3+phase*12);ctx.stroke();ctx.globalAlpha=1;pulses++;
        }
        if(!overview||selected||linked||direct){
          hits.push({symbol,sectorId:g.id,x:p.x,y:p.y,r:Math.max(8,r+3)});
          const labelStock=selected||linked||direct||hovering?.symbol===symbol||(zoom>=2.6&&activeSector===g.id);
          if(labelStock)labels.push({symbol,sectorId:g.id,text:stock.name||symbol,x:p.x,y:p.y+r+10,size:selected?13:11,ink:selected?INK:'#c2d2db',
            pinned:selected||hovering?.symbol===symbol,priority:selected?250:hovering?.symbol===symbol?220:linked?125:direct?121:45,primary:selected||linked});
        }
        count++;
      }
    }
    placeLabels(labels,overview);tooltip();announce();
    canvas.dataset.visibleNodes=String(count);canvas.dataset.visibleEdges=String(edgeCount);
    if(animate&&pulses)request();
  }
  function findHit(x,y,touch=false){
    const label=labelHits.find(h=>x>=h.l&&x<=h.r&&y>=h.t&&y<=h.b);
    if(label)return label;
    let best=null, nearest=Infinity;
    for(const h of hits)if(h.symbol){
      const d=(h.x-x)**2+(h.y-y)**2;
      if(d<=(h.r+(touch?5:0))**2&&d<nearest){best=h;nearest=d;}
    }
    if(best)return best;
    for(const e of edgeHits){
      const dx=e.b.x-e.a.x,dy=e.b.y-e.a.y,dd=dx*dx+dy*dy;
      if(dd<25)continue;
      const t=clamp(((x-e.a.x)*dx+(y-e.a.y)*dy)/dd,0,1);
      const d=(x-e.a.x-t*dx)**2+(y-e.a.y-t*dy)**2;
      if(d<=16&&d<nearest){best={edge:e.edge};nearest=d;}
    }
    if(best)return best;
    for(const h of hits)if(!h.symbol){
      const d=((x-h.x)/h.r)**2+((y-h.y)/(h.r*.84))**2;
      if(d<=1&&d<nearest){best=h;nearest=d;}
    }
    return best;
  }
  function hover(hit, point){
    const same=hit?.symbol===hovering?.symbol&&hit?.sectorId===hovering?.sectorId&&hit?.edge===hovering?.edge;
    hovering=hit;lastPointer=point;
    canvas.dataset.hoverSymbol=hit?.symbol||'';canvas.dataset.hoverSector=hit?.sectorId||'';
    const s=stockBySymbol.get(hit?.symbol),g=groupsById.get(hit?.sectorId);
    canvas.title=s?(s.name+' '+s.symbol+' · '+pct(s.changePct)):g?g.name:hit?.edge?edgeNames[hit.edge.kind]:'';
    canvas.style.cursor=hit?'pointer':'grab';
    if(hit||!same)request();
  }
  function choose(hit){
    if(hit?.symbol){focusStock(hit.symbol);callbacks.onSelect?.(hit.symbol);return;}
    if(hit?.edge){
      if(callbacks.onEdge){callbacks.onEdge(hit.edge);return;}
      const next=hit.edge.to===state.selected?hit.edge.from:hit.edge.to;
      focusStock(next);callbacks.onSelect?.(next);return;
    }
    if(hit?.sectorId){focusSector(hit.sectorId);callbacks.onSector?.(hit.sectorId);}
  }
  const position=e=>{const b=canvas.getBoundingClientRect();return {x:e.clientX-b.left,y:e.clientY-b.top};};
  const spacing=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const mid=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  listen(canvas,'pointerdown',e=>{
    if(e.button!==0||touches.size>=2)return;
    const point=position(e);
    if(!touches.size)dragged=false;else dragged=true;
    touches.set(e.pointerId,{...point,start:point});
    try{canvas.setPointerCapture(e.pointerId);}catch{/* Browser may have already cancelled the touch. */}
  });
  listen(canvas,'pointermove',e=>{
    const point=position(e),previous=touches.get(e.pointerId);
    if(!previous){if(!touches.size&&e.pointerType!=='touch')hover(findHit(point.x,point.y),point);return;}
    const second=[...touches.entries()].find(([id])=>id!==e.pointerId)?.[1];
    if(second){
      const prevMid=mid(previous,second),newMid=mid(point,second),before=spacing(previous,second);
      const anchor=world(prevMid.x,prevMid.y);
      if(before>2)zoom=clamp(zoom*spacing(point,second)/before,.65,12);
      cx=anchor.x-(newMid.x-width/2)/(baseScale*zoom);cy=anchor.y-(newMid.y-height/2)/(baseScale*zoom);
      dragged=true;
    }else if(dragged||spacing(point,previous.start)>4){
      dragged=true;cx-=(point.x-previous.x)/(baseScale*zoom);cy-=(point.y-previous.y)/(baseScale*zoom);
    }
    touches.set(e.pointerId,{...point,start:previous.start});
    if(dragged){hovering=null;canvas.style.cursor='grabbing';boundaries();request();}
  });
  listen(canvas,'pointerup',e=>{
    if(!touches.has(e.pointerId))return;
    const point=position(e), tap=!dragged&&touches.size===1;
    touches.delete(e.pointerId);
    if(tap)choose(findHit(point.x,point.y,e.pointerType==='touch'));
    if(!touches.size){canvas.style.cursor='grab';hover(null,null);request();}
  });
  const cancel=e=>{if(touches.delete(e.pointerId)){dragged=true;hover(null,null);request();}};
  listen(canvas,'pointercancel',cancel);listen(canvas,'lostpointercapture',cancel);
  listen(canvas,'pointerleave',()=>{if(!touches.size)hover(null,null);});
  listen(canvas,'wheel',e=>{
    e.preventDefault();
    const p=position(e),delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?height:1);
    setZoom(zoom*Math.exp(clamp(-delta*.002,-.7,.7)),p.x,p.y);hover(null,null);
  },{passive:false});
  listen(canvas,'keydown',e=>{
    const step=50/(baseScale*zoom);
    switch(e.key){
      case '+':case '=':zoomBy(1.3);break;
      case '-':case '_':zoomBy(1/1.3);break;
      case 'Home':reset();break;
      case 'Enter':if(hovering)choose(hovering);else if(state.selected)callbacks.onSelect?.(state.selected);else return;break;
      case 'ArrowLeft':cx-=step;break;
      case 'ArrowRight':cx+=step;break;
      case 'ArrowUp':cy-=step;break;
      case 'ArrowDown':cy+=step;break;
      default:return;
    }
    e.preventDefault();boundaries();request();
  });
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(resize):null;
  observer?.observe(canvas);
  listen(window,'resize',resize);listen(document,'visibilitychange',request);
  if(motion.addEventListener)listen(motion,'change',request);
  resize();
  return {update,reset,focusStock,focusSector,fitConnections,zoomBy,destroy(){
    dead=true;controller.abort();observer?.disconnect();if(frame)cancelAnimationFrame(frame);touches.clear();
  }};
}
