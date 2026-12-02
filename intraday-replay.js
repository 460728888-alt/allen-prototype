import {bindCandleInspector,candlePoint,clearCandleSelection,inspectableCandles,restoreCandleSelections} from './chart-inspector.js';
import {appendMinute, chinaMinute, minuteAt, newMinuteTape, tapeMetrics, validMinute, minuteFeedStatus, observedLevels, terminalMinute} from './intraday-engine.js';
import {minuteEndpoints,parseMinutePayload} from './intraday-source.js';

const byId=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
const money=value=>Number.isFinite(value)?value.toFixed(2):'待核验';
const pct=value=>Number.isFinite(value)?(value*100).toFixed(1)+'%':'待核验';
const dir={up:'偏上',down:'偏下',flat:'偏横盘'};
const minute=ms=>Number.isFinite(ms)?minuteAt(chinaMinute(ms).minute):'待核验';
const eventLabel={issued:'生成预判',invalidated_early:'本分钟提前失效',resolved:'到期已核验',unresolved_gap:'后续数据中断，未能核验'};
let data=null,current=null,index=0,tape=null,playing=null;

function pause(){
  if(playing!==null)clearInterval(playing);
  playing=null;
  byId('replayToggle').textContent='播放';
}
function chart(bars,forecast,key){
  if(!bars.length)return '<p class="muted">等待完整分钟线。</p>';
  const svgW=620, left=53, right=560, top=18, bottom=203;
  const prices=bars.flatMap(b=>[b.low,b.high]).concat(forecast?.range??[]);
  let low=Math.min(...prices),high=Math.max(...prices);
  const buffer=Math.max(.02,(high-low)*.08);
  low-=buffer;high+=buffer;
  const scale=p=>bottom-(p-low)/(high-low)*(bottom-top);
  const candleScale=forecast?440:right, delta=(candleScale-left)/Math.max(bars.length,2);
  const x=i=>left+delta*(i+.55), last=x(bars.length-1);
  const rows=bars.map(bar=>({...bar,time:minute(bar.end)}));
  let html='<svg viewBox="0 0 '+svgW+' 211" role="group" tabindex="0" data-candle-focus aria-label="已完成分钟K线'+(forecast?'与到期预判带':'')+'。可用左右方向键查看日期。">';
  for(let i=0;i<4;i++){
    const p=low+i*(high-low)/3, y=scale(p);
    html+='<line class="chart-grid" x1="'+left+'" y1="'+y+'" x2="'+right+'" y2="'+y+'"/><text class="chart-axis" x="0" y="'+(y+4)+'">'+money(p)+'</text>';
  }
  if(forecast){
    html+='<rect class="forecast-range" x="'+(last+7)+'" y="'+scale(forecast.range[1])+'" width="'+(right-last-7)+'" height="'+
      (scale(forecast.range[0])-scale(forecast.range[1]))+'"/><line class="forecast-mid" x1="'+(last+7)+'" x2="'+right+
      '" y1="'+scale(forecast.mid)+'" y2="'+scale(forecast.mid)+'"/>';
  }
  for(const [i,b]of bars.entries()){
    const color=b.close>=b.open?'#b45352':'#2b8a7f', width=Math.min(10,delta*.60), center=x(i);
    html+='<line x1="'+center+'" x2="'+center+'" y1="'+scale(b.high)+'" y2="'+scale(b.low)+'" stroke="'+color+'"/>'+
      '<rect x="'+(center-width/2)+'" y="'+Math.min(scale(b.open),scale(b.close))+'" width="'+width+
      '" height="'+Math.max(1,Math.abs(scale(b.open)-scale(b.close)))+'" fill="'+color+'"/>';
    html+=candlePoint(rows[i],center,i);
  }
  return inspectableCandles(html+'</svg>',rows,{key,left,right:forecast?last+7:right,top:2,bottom:207});
}
function showCase(p,latest,events){
  if(!p)return '<p class="muted">等待 20 根连续完整分钟线，或本时段已不足 5 分钟。</p>';
  const issued=events.find(e=>e.id===p.id&&e.kind==='issued');
  const replaced=events.some(e=>e.minuteEnd===latest.end&&e.kind==='invalidated_early');
  const label=replaced?'原判断已失效，新判断已生成':issued?.minuteEnd===latest.end?'已生成预判':'继续跟踪';
  const trigger=latest.close>p.confirmAbove?'当前已站上观察价，复核下一根收盘':'等待完整收盘站上 '+money(p.confirmAbove);
  return '<span class="state'+(replaced?' updated':'')+'">'+label+'</span>'+
    '<dl class="conditions"><dt>原判断时间</dt><dd>'+minute(p.cutoff)+'</dd><dt>到期时间</dt><dd>'+minute(p.expiresAt)+
    '</dd><dt>五分钟方向</dt><dd>'+dir[p.direction]+'</dd><dt>到期价格区间</dt><dd>'+money(p.range[0])+'–'+money(p.range[1])+
    '</dd><dt>上方观察价</dt><dd>'+trigger+'</dd><dt>下方复核价</dt><dd>完整收盘跌破 '+money(p.reviewBelow)+'</dd></dl>'+
    '<p class="note">实验规则以最近价差与波动计算，尚未验证为交易策略。触及条件时先复核行情和持仓。</p>';
}
function render(){
  const latest=tape.bars.at(-1), active=tape.forecasts.find(p=>p.id===tape.active);
  byId('replayTime').textContent=latest?latest.date+' '+minute(latest.end)+' 北京时间':'等待数据';
  byId('minuteChart').innerHTML=chart(tape.bars,active,'replay:'+tape.symbol);
  restoreCandleSelections(byId('minuteChart'));
  byId('replayJudgment').innerHTML=showCase(active,latest,tape.events);
  const remaining=current.bars.length-index, m=tapeMetrics(tape);
  byId('replayMessage').textContent=remaining>0?'历史回放 · 已播放 '+index+'／'+current.bars.length+' 根':'这份历史样本已播放完。';
  byId('replaySource').textContent='来源 '+(current.provider==='tencent'?'腾讯':'东方财富')+' · 蓝色范围为预测带 · 所有时间为北京时间';
  byId('replayStep').disabled=remaining<=0;byId('replayToggle').disabled=remaining<=0;
  byId('replayHistory').innerHTML=tape.events.length?'<ol class="history">'+tape.events.slice(-10).reverse().map(e=>
    '<li><time>'+minute(e.minuteEnd)+'</time>'+esc(eventLabel[e.kind])+ (e.kind==='resolved'?' · 到期区间 '+(e.rangeHit?'命中':'未命中')+
      ' · 方向 '+(e.directionHit?'命中':'未命中'):'')+'</li>').join('')+'</ol>':'<p class="muted">暂无判断记录。</p>';
  byId('replayMetrics').innerHTML='<dl class="conditions"><dt>到期可核验</dt><dd>'+m.resolved+'／'+m.issued+
    '</dd><dt>提前失效</dt><dd>'+m.earlyInvalidated+'</dd><dt>断档未决</dt><dd>'+m.missing+'</dd><dt>方向命中</dt><dd>'+pct(m.directionHit)+
    '</dd><dt>区间命中</dt><dd>'+pct(m.rangeHit)+' · 同宽不变区间 '+pct(m.flatRangeHit)+'</dd><dt>平均价格误差</dt><dd>'+
    money(m.meanAbsoluteError)+' 元 · 当作不变 '+money(m.flatMeanAbsoluteError)+' 元</dd></dl><p class="note">只统计本次回放，没有真实下单。提前失效的原预测仍在到期时核验。</p>';
}
function step(){
  const b=current.bars[index];
  if(!b){pause();return}
  index++;
  tape=appendMinute(tape,b,b.end+3000);
  render();if(index>=current.bars.length)pause();
}
function reset(){
  pause();current=data.rows.find(r=>r.symbol===byId('replaySymbol').value);
  clearCandleSelection('replay:'+current.symbol);
  index=0;tape=newMinuteTape(current.symbol);render();
}
async function start(){
  const response=await fetch('./data/intraday-replay.json',{cache:'no-store'});
  if(!response.ok)throw Error('sample_unavailable');
  const value=await response.json();
  if(value?.schema!==1||value.mode!=='historical_replay'||!Array.isArray(value.rows))throw Error('sample_invalid');
  if(value.rows.length>12||!value.rows.length||value.rows.some(row=>
    !/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(row.symbol)||!['tencent','eastmoney'].includes(row.provider)||!Array.isArray(row.bars)||
    row.bars.length<21||row.bars.length>1500||row.bars.some((b,i)=>!validMinute(b)||i>0&&b.end<=row.bars[i-1].end)))throw Error('sample_unverified');
  data=value;
  const select=byId('replaySymbol');
  for(const row of value.rows){const option=document.createElement('option');option.value=row.symbol;option.textContent=(row.name||row.symbol)+' '+row.symbol;select.append(option)}
  select.onchange=reset;byId('replayStep').onclick=step;byId('replayReset').onclick=reset;
  byId('replayToggle').onclick=()=>{if(playing!==null){pause();return}byId('replayToggle').textContent='暂停';playing=setInterval(step,500)};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
  byId('replayControls').hidden=false;byId('replayView').hidden=false;reset();
}
let replayStarted=false;


const statusText={calendar_unknown:'交易日历未核验，已暂停盘中判断。',outside_session:'当前不在连续竞价时段，已暂停盘中判断。',
  request_failed:'行情请求失败，已暂停条件判断。',insufficient:'未取得可用的当日完整分钟线，已暂停条件判断。',delayed:'最新分钟线可能延迟，已暂停条件判断。',
  source_regression:'行情时间倒退，已保留上一份行情并暂停条件判断。',
  discontinuous:'本时段连续分钟不足，暂时无法判断。',revision:'来源修订了已见分钟，先暂停价格条件。',observed:'行情已核验，等待新的完整分钟线。'};
const emptyConditions='<p class="muted">当前无可核验的观察条件。</p>';
const live={timer:null, controller:null, seq:0, calendar:null, symbol:null, finalBarRequested:null, bars:[], seen:new Map(), corrected:new Set()};
function drawLive(mkt){
  const latest=live.bars.at(-1);
  const code=live.symbol?.slice(0,6);
  byId('liveTime').textContent=(code?code+' · ':'')+(latest?latest.date+' '+minute(latest.end)+' 北京时间 · '+money(latest.close)+' 元':'待取得');
  byId('liveChart').innerHTML=chart(live.bars,null,'live:'+live.symbol);
  restoreCandleSelections(byId('liveChart'));
  let state=mkt.state, levels=null;
  if(mkt.canJudge){
    levels=observedLevels(live.bars);
    if(live.bars.some(bar=>live.corrected.has(bar.end))){levels=null;state='revision'}
    else if(!levels)state='discontinuous';
  }
  byId('liveMessage').textContent=statusText[state]+(latest?(mkt.canJudge?' 行情时间 ':' 最后保留的行情时间 ')+minute(latest.end)+'。':'');
  byId('liveConditions').innerHTML=levels?'<dl class="conditions"><dt>上方观察价</dt><dd>'+
    (levels.confirmTouched?'本次完整收盘已站上 '+money(levels.confirmAbove):'等待完整收盘站上 '+money(levels.confirmAbove))+
    '</dd><dt>下方复核价</dt><dd>'+(levels.reviewTouched?'本次完整收盘已跌破 '+money(levels.reviewBelow):'完整收盘跌破 '+money(levels.reviewBelow)+' 时复核')+
    '</dd></dl><p class="live-quiet">观察价和复核价分别为之前 20 根完整分钟线的最高和最低。条件触及后需核对可成交性。</p>':emptyConditions;
}
function stopLive(message){
  if(live.timer!==null)clearInterval(live.timer);
  live.timer=null;live.seq++;
  live.controller?.abort();live.controller=null;
  byId('liveStop').disabled=true;byId('liveStart').disabled=false;
  if(message){byId('liveMessage').textContent=message;byId('liveConditions').innerHTML=emptyConditions}
}
async function refreshLive(force=false){
  if(!live.symbol||document.hidden||byId('liveMode').hidden)return;
  const now=Date.now(),latest=live.bars.at(-1);
  const phase=minuteFeedStatus({now,calendar:live.calendar,latest});
  const stopped=['outside_session','calendar_unknown'].includes(phase.state);
  const finalBar=phase.finalBarEnd;
  const fetchFinal=finalBar&&now>=finalBar+3000&&latest?.end!==finalBar&&live.finalBarRequested!==finalBar;
  if(stopped||phase.state==='delayed'||live.controller&&!phase.canJudge)drawLive(phase);
  if(live.controller||stopped&&!force&&!fetchFinal)return;
  if(fetchFinal)live.finalBarRequested=finalBar;
  const seq=live.seq,controller=new AbortController();live.controller=controller;
  const timeout=setTimeout(()=>controller.abort(),7000);
  try{
    const endpoint=minuteEndpoints(live.symbol);
    const response=await fetch(endpoint.tencent,{mode:'cors',credentials:'omit',cache:'no-store',signal:controller.signal});
    if(!response.ok)throw Error('minute_source_http');
    const payload=await response.json(),receipt=Date.now();
    const result=parseMinutePayload(payload,endpoint,'tencent',receipt);
    if(seq!==live.seq)return;
    const available=result.bars.filter(bar=>live.calendar?.sessions?.includes(bar.date));
    const newest=available.at(-1);
    const status=minuteFeedStatus({now:receipt,calendar:live.calendar,latest:newest});
    if(!newest){drawLive(status);return}
    if(latest&&newest.end<latest.end){drawLive({state:'source_regression',canJudge:false});return}
    // Keep an immutable comparison copy within the observation session. Corrections can invalidate level display.
    for(const bar of available){
      const previous=live.seen.get(bar.end);
      if(previous&&['open','high','low','close','volume'].some(key=>previous[key]!==bar[key]))live.corrected.add(bar.end);
      if(!previous)live.seen.set(bar.end,{...bar});
    }
    const last=available.slice(-260)[0]?.end??0;
    for(const end of live.seen.keys())if(end<last){live.seen.delete(end);live.corrected.delete(end)}
    live.bars=available.filter(bar=>bar.date===newest.date&&terminalMinute(bar.minute)===terminalMinute(newest.minute)).slice(-21);
    drawLive(status);
  }catch(error){
    if(seq===live.seq){
      const phase=minuteFeedStatus({now:Date.now(),calendar:live.calendar,latest,failed:true});
      drawLive(phase);
      if(phase.state==='outside_session')byId('liveMessage').textContent+=' 本次未取得最新分钟样本。';
    }
  }finally{clearTimeout(timeout);if(live.controller===controller)live.controller=null}
}
bindCandleInspector();
byId('liveForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const code=byId('liveCode').value.trim();
  if(!/^[036]\d{5}$/.test(code)){byId('liveMessage').textContent='请输入 6 位沪深 A 股股票代码。';return}
  stopLive();
  const seq=live.seq;
  live.symbol=code+(code.startsWith('6')?'.SS':'.SZ');clearCandleSelection('live:'+live.symbol);live.finalBarRequested=null;live.bars=[];live.seen=new Map();live.corrected=new Set();
  byId('liveStart').disabled=true;byId('liveStop').disabled=false;
  drawLive({state:'insufficient',canJudge:false});
  byId('liveMessage').textContent='正在读取 '+code+' 的交易日历与分钟行情。';
  try{
    const r=await fetch('./data/calendar.json',{cache:'no-store',signal:AbortSignal.timeout(6000)});
    if(!r.ok)throw Error('calendar');
    const calendar=await r.json();if(seq!==live.seq)return;
    live.calendar=calendar;
    await refreshLive(true);
    if(seq===live.seq)live.timer=setInterval(()=>refreshLive(),5000);
  }catch{if(seq===live.seq){drawLive({state:'calendar_unknown'});stopLive()}}
});
byId('liveStop').onclick=()=>stopLive('已暂停观察。点击开始可重新获取。');
byId('liveTab').onclick=()=>{
  pause();byId('liveMode').hidden=false;byId('replayMode').hidden=true;
  byId('liveTab').setAttribute('aria-pressed','true');byId('replayTab').setAttribute('aria-pressed','false');
};
byId('replayTab').onclick=()=>{
  stopLive('已暂停盘中观察。');
  byId('liveMode').hidden=true;byId('replayMode').hidden=false;
  byId('liveTab').setAttribute('aria-pressed','false');byId('replayTab').setAttribute('aria-pressed','true');
  if(!replayStarted){
    replayStarted=true;
    start().catch(()=>{replayStarted=false;byId('replayMessage').textContent='没有取得已核对的分钟样本，暂停回放。'});
  }
};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&(live.timer!==null||live.controller||byId('liveStart').disabled))stopLive('页面已切到后台，已暂停观察。');
});
