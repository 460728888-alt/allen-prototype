import {buyReminderView} from './buy-reminders.js';
import {calendarExpectation} from './lib/data-contract.js';
import {isCurrentReminderFeed,validBuyReminderFeed} from './buy-reminder-feed.js';

const seenPrefix='allen.buy-reminder.read.v1:';
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const price=value=>Number.isFinite(value)&&value>0?value.toFixed(2)+' 元':'待核对';
const tradeDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value??'')?value:'日期待核对';
const readable=feed=>validBuyReminderFeed(feed);
const stampOptions={timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'};
const stamp=new Intl.DateTimeFormat('zh-CN',stampOptions);
const archiveStamp=new Intl.DateTimeFormat('zh-CN',{...stampOptions,year:'numeric'});

function current(input){
 return !input.probeError&&isCurrentReminderFeed(input.feed,{market:input.market,status:input.status,
  opportunities:input.index,assessment:input.assessment,now:input.now});
}

// The site calendar includes verified future sessions only through its published end date.
function verifiedSessions(input){
 if(!input.assessment?.canJudge)return [];
 const check=calendarExpectation(input.calendar,input.now);
 return check.verified&&check.expected===input.assessment.expectedThrough?input.calendar.sessions:[];
}
function afterSessions(sessions,at,count){
 const index=sessions.indexOf(at);
 return index<0?null:sessions[index+count]||null;
}
// Price levels and receipts below come from the original ledger entry. A future
// calendar session can supply the earliest review date, never a completed close.
function originalLevels(row){
 return '<dl class="review-levels">'+
  '<div><dt>原突破价</dt><dd data-review-breakout>'+escape(price(row.breakout))+'</dd><dd class="review-level-note">收盘低于此价，中断守位</dd></div>'+
  '<div><dt>原失效价</dt><dd data-review-invalidation>'+escape(price(row.invalidation))+'</dd><dd class="review-level-note">收盘 ≤ 此价，结束观察</dd></div></dl>';
}

function receipt(row){
 const ratio=row.triggerVolume/row.priorAverageVolume;
 const volume=Number.isFinite(ratio)&&ratio>0?' · 成交量约为此前 20 日均量的 '+ratio.toFixed(2)+' 倍':'';
 const checks=row.checks;
 const rows=checks.map(check=>'<li data-review-check="'+escape(check.date)+'"><time datetime="'+escape(check.date)+'">'+
  escape(check.date)+'</time><span>守位收盘</span><strong>'+escape(price(check.close))+'</strong></li>').join('');
 return '<div class="review-receipt"><p><b>触发依据</b> '+escape(tradeDate(row.triggerDate))+
  ' 收盘 '+escape(price(row.triggerClose))+escape(volume)+'。</p>'+
  (rows?'<ol aria-label="已留档的守位收盘记录">'+rows+'</ol>':'<p>触发日之后，暂无已留档的守位收盘。</p>')+
  '<p class="review-origin">价格显示到分，核验使用留档数值。<br>取自本站收盘提醒档案 · 首次记录 '+escape(formatTime(row.firstSeenAt,archiveStamp))+'</p></div>';
}

function leadItem(row,group,sessions,read){
 const waiting=group==='tracking',held=row.checks.length,name=escape(row.name||row.symbol),id=escape(row.id);
 const due=waiting?afterSessions(sessions,row.triggerDate,3):afterSessions(sessions,row.confirmationDate,1);
 const next=waiting?'还需 '+(3-held)+' 个交易日的完整收盘都守住原突破价。'+
   (due?'最早 '+due+' 收盘后复核。':'最早复核日待交易日历确认。'):
   (due?'下一交易日 '+due:'下一交易日期待交易日历确认')+'，先核对现价和公告。跳空、跌停或停牌时可能无法按参考价成交。';
 const ack=waiting?'':read?'<span class="buy-reminder-read">已看过</span>':
  '<button class="buy-ack" type="button" data-ack-reminder="'+id+'">标为已看</button>';
 return '<article class="buy-reminder-item review-lead" data-review-lead data-review-id="'+id+'" data-buy-alert-symbol="'+
  escape(row.symbol)+'" data-buy-alert-state="'+group+'">'+
  '<div class="buy-item-heading review-issuer"><strong>'+name+'</strong><span>'+escape(row.symbol)+'</span>'+
  '<button class="review-original" type="button" data-stock="'+escape(row.symbol)+'" data-open-reminder="'+id+
  '" data-horizon-context="short" aria-label="查看'+name+'这条提醒的原始判断">原始判断 <span aria-hidden="true">→</span></button></div>'+
  originalLevels(row)+'<p class="review-next"><b data-review-held>已核实 '+held+'/3 次收盘</b> '+escape(next)+'</p>'+
  (ack?'<div class="buy-item-actions review-read-actions">'+ack+'</div>':'')+'</article>';
}

function reminderItem(row,group,sessions,interactive=true){
 const label={current:'放量突破，守位已确认',tracking:'已触发，等待守位',paused:'暂停复核',history:'过往记录'}[group];
 const name=escape(row.name||row.symbol),date=tradeDate(row.lastCheckedDate||row.confirmationDate||row.triggerDate);
 const key=escape(row.id);
 const confirmed=Boolean(row.confirmationDate);
 const ack=confirmed&&interactive?row.read?'<span class="buy-reminder-read">已看过</span>':
  '<button type="button" class="buy-ack" data-ack-reminder="'+key+'">标为已看</button>':'';
 let basis='触发日 '+tradeDate(row.triggerDate)+'，收盘 '+price(row.triggerClose)+'，原突破价 '+price(row.breakout)+'，成交量至少为此前 20 日均量的 1.5 倍。';
 if(confirmed)basis+=' 确认日 '+tradeDate(row.confirmationDate)+'，触发后连续 3 个交易日收盘守住。';
 else if(Number.isInteger(row.heldDays))basis+=' 已守住 '+row.heldDays+' / 3 个交易日。';
 const nextDay=group==='current'?afterSessions(sessions,row.confirmationDate,1):null;
 const reviewDate=group==='tracking'?afterSessions(sessions,row.triggerDate,3):null;
 const next=group==='current'?(nextDay?'下一交易日 '+nextDay:'下一交易日期待交易日历确认')+'，到可成交时点先核对实际报价和公告。跳空后重新评估，停牌或无法成交就等待。':
  group==='tracking'?(reviewDate?'最早 '+reviewDate+' 收盘后复核。':'最早复核日待交易日历确认。')+'连续完整收盘都守住才提醒。':row.displayReason;
 const dossier=interactive?'<button type="button" data-horizon-context="short" data-stock="'+escape(row.symbol)+'" data-open-reminder="'+key+'">看个股档案</button>':'';
 return '<article class="buy-reminder-item" data-buy-alert-symbol="'+escape(row.symbol)+'" data-buy-alert-state="'+group+'">'+
  '<div class="buy-item-heading"><strong>'+name+'</strong><span>'+escape(row.symbol)+'</span><b>'+escape(label)+'</b></div>'+
  (interactive?'<p>'+escape(basis)+'</p>':originalLevels(row))+
  '<p>'+escape(next||row.endReason||'等待下一批完整行情。')+'</p>'+
  (interactive?'<p>守位期间，任一完整收盘低于原突破价就中断确认。收盘 ≤ 原失效价 '+escape(price(row.invalidation))+
   ' 时，结束原结构观察。<small> 最近核对 '+escape(date)+'</small></p>':
   receipt(row)+'<small>最近核对 '+escape(date)+(confirmed?' · 三日守位首次确认于 '+escape(tradeDate(row.confirmationDate)):'')+'</small>')+
  (dossier||ack?'<div class="buy-item-actions">'+dossier+ack+'</div>':'')+'</article>';
}

function formatTime(value,formatter=stamp){
 const time=Date.parse(value);
 return Number.isFinite(time)?formatter.format(time)+' 北京时间':'待核对';
}

export function resolveReminderEvidence(input){
 const usable=current(input),valid=usable||readable(input.feed);
 const assessment=usable?input.assessment:{...input.assessment,canJudge:false};
 const view=buyReminderView(valid?input.feed.ledger:null,{market:input.market,assessment,index:input.index,
  calendar:input.calendar,now:input.now,news:input.news,acknowledged:{}});
 return {view,valid,usable,known:usable&&['ready','waiting'].includes(view.status)};
}

export function createBuyReminderPanel(){
 let writeError=false,historyLimit=12;
 function moreHistory(){historyLimit+=24}
 const ownsKey=key=>key===null||(typeof key==='string'&&key.startsWith(seenPrefix));
 function acknowledge(id){
  try{
   globalThis.localStorage.setItem(seenPrefix+id,'1');
   writeError=false;
  }catch{writeError=true}
 }
 function markup(input){
  return '<section id="buyReminders" class="buy-reminders" aria-label="短线买入条件提醒">'+content(input)+'</section>';
 }
 function dossier(input,id,symbol){
  const validation='<button type="button" class="review-validation" data-reminder-evidence>查看这条规则的验证记录 →</button>';
  const {view,known,valid}=resolveReminderEvidence(input);
  const groups=[[known?view.ready:[],'current'],[known?view.tracking:[],'tracking'],[view.paused,'paused'],[view.history,'history']];
  for(const [rows,group] of groups){
   const row=rows.find(item=>item.id===id&&item.symbol===symbol);
   if(row)return '<h2>这条买入条件提醒</h2>'+reminderItem(row,group,verifiedSessions(input),false)+
    '<small>固定提醒编号 '+escape(id)+' · 触发时的原价位已保留</small>'+validation;
  }
  return '<h2>这条买入条件提醒暂时无法核对</h2><p>'+escape(valid?'当前档案未能核实这个编号，先等待资料更新。':'提醒档案尚未取得。')+'</p>'+
   '<small>提醒编号 '+escape(id)+'</small>'+validation;
 }
 function content(input){
  const {view,valid,known}=resolveReminderEvidence(input);
  const all=[...view.ready,...view.tracking,...view.paused,...view.history];
  let unreadable=false;
  const marked=new Set();
  try{
   const storage=globalThis.localStorage;
   for(const row of all)if(row.confirmationDate&&storage.getItem(seenPrefix+row.id)==='1')marked.add(row.id);
  }catch{unreadable=true}
  const sessions=verifiedSessions(input);
  const card=(row,group)=>reminderItem({...row,read:marked.has(row.id)},group,sessions);
  const list=(rows,group)=>rows.map(row=>card(row,group)).join('');
  const drawer=(key,title,html)=>'<details data-buy-drawer="'+key+'"><summary>'+escape(title)+'</summary>'+html+'</details>';
  const tracking=known?[...view.tracking].sort((a,b)=>b.heldDays-a.heldDays||a.symbol.localeCompare(b.symbol)):[];
  const ready=known?[...view.ready].sort((a,b)=>Number(marked.has(a.id))-Number(marked.has(b.id))||
   String(b.confirmationDate).localeCompare(String(a.confirmationDate))||a.symbol.localeCompare(b.symbol)||a.id.localeCompare(b.id)):[];
  const pausedToday=known?view.paused.find(row=>row.confirmationDate===input.assessment?.expectedThrough):null;
  const waitingLead=known&&!ready.length&&!pausedToday?tracking[0]:null;
  let verdict,detail;
  if(!known){
   verdict='暂时无法判断买入条件';
   detail=input.probeError||(!input.assessment?.canJudge?input.assessment?.message:
    !valid?'提醒文件尚未取得。':'提醒和当前行情尚未同步。')||view.message;
  }else if(ready.length){
   verdict='放量突破已守三日，先复核';
   detail=ready.length>1?'共 '+ready.length+' 只，未读优先，同一确认日按股票代码排列。':'';
  }else if(pausedToday){
   verdict='价格条件已到，先复核风险';
   detail=(pausedToday.name||pausedToday.symbol)+' · '+(pausedToday.displayReason||'个股风险待核对。');
  }else if(waitingLead){
   verdict='先等守位确认';
   detail='';
  }else{
   verdict='本次先等，没有新的买入条件提醒';
   detail=view.paused.length?'另有 '+view.paused.length+' 条暂停，原因可展开查看。':'本次可核验范围内，还没有完成放量突破和随后 3 日守位的股票。';
  }
  const timestamp=known?'收盘 '+tradeDate(input.feed?.dataThrough)+' · 更新 '+formatTime(input.feed?.generatedAt):
   valid?'上次提醒数据 '+tradeDate(input.feed.dataThrough):'';
  const recent=[...view.history].sort((a,b)=>String(b.lastCheckedDate).localeCompare(String(a.lastCheckedDate))||String(b.triggerDate).localeCompare(String(a.triggerDate)));
  const primary=ready[0]||waitingLead;
  const primaryGroup=waitingLead?'tracking':'current';
  const trailing=waitingLead?tracking.slice(1):tracking;
  const remaining=ready.length>1?drawer('others','其余 '+(ready.length-1)+' 只已确认股票',list(ready.slice(1),'current')):'';
  const history=recent.length?list(recent.slice(0,historyLimit),'history')+
   (recent.length>historyLimit?'<button type="button" class="buy-more" data-buy-history-more>继续查看以前记录</button>':''):'<p>目前没有已结束的提醒记录。</p>';
  const settled=recent.filter(row=>row.confirmationDate&&!marked.has(row.id)).length;
  const unread=ready.filter(row=>!marked.has(row.id)).length;
  return '<div class="buy-reminder-summary" data-buy-verdict-state="'+(ready.length?'ready':known?'waiting':'unavailable')+'">'+
   '<div><div class="buy-reminder-kicker">短线买入条件提醒</div><h2 id="buyReminderVerdict" tabindex="-1" role="status">'+escape(verdict)+'</h2>'+
   (detail?'<p>'+escape(detail)+'</p>':'')+'</div><small>'+escape(timestamp)+(ready.length?' · '+unread+' 条未读':'')+'</small></div>'+
   (primary?leadItem(primary,primaryGroup,sessions,marked.has(primary.id)):'')+remaining+
   (tracking.length?drawer('tracking',waitingLead?(trailing.length?'守位依据及其余 '+trailing.length+' 只':'查看触发依据'):'等待确认 · '+tracking.length+' 只',
     (waitingLead?receipt(waitingLead):'')+list(trailing,'tracking')):'')+
   (view.paused.length?drawer('paused','暂停复核 · '+view.paused.length+' 条',list(view.paused,'paused')):'')+
   '<details id="buyReminderHistory" data-buy-drawer="history"><summary>提醒记录'+(recent.length?' · '+recent.length+' 条':'')+(settled?' · '+settled+' 条确认未读':'')+'</summary>'+
   '<p>收盘更新任务会留存公开条件记录，关闭网页后也可以回来查看。已读标记保存在本机。</p>'+history+'</details>'+
   (writeError||unreadable?'<p class="buy-reminder-error" role="status">本机已读记录无法保存或读取，请检查浏览器存储权限。</p>':'');
 }
 function capture(panel){
  if(!panel)return null;
  const expanded=[...panel.querySelectorAll('details[open]')].map(node=>node.dataset.buyDrawer);
  const active=panel.contains(document.activeElement)?document.activeElement:null;
  const focus=active?.matches('summary')?{drawer:active.closest('details').dataset.buyDrawer}:
   active?.dataset.ackReminder?{id:active.dataset.ackReminder}:active?.dataset.openReminder?{recordId:active.dataset.openReminder}:active?.dataset.stock?{symbol:active.dataset.stock}:
   active?.hasAttribute('data-buy-history-more')?{more:true}:null;
  return {expanded,focus};
 }
 function restore(panel,previous){
  if(!panel||!previous)return;
  const {expanded,focus}=previous;
  for(const node of panel.querySelectorAll('details'))if(expanded.includes(node.dataset.buyDrawer))node.open=true;
  if(focus){
   const el=focus.drawer?[...panel.querySelectorAll('details')].find(node=>node.dataset.buyDrawer===focus.drawer)?.querySelector('summary'):
    focus.recordId?[...panel.querySelectorAll('[data-open-reminder]')].find(node=>node.dataset.openReminder===focus.recordId):
    focus.symbol?[...panel.querySelectorAll('[data-stock]')].find(node=>node.dataset.stock===focus.symbol):
    focus.more?panel.querySelector('[data-buy-history-more]'):
    [...panel.querySelectorAll('[data-ack-reminder]')].find(node=>node.dataset.ackReminder===focus.id);
   (el||panel.querySelector('#buyReminderVerdict'))?.focus({preventScroll:true});
  }
 }
 function update(panel,input){
  const html=content(input);
  if(panel._buyReminderHtml===html)return;
  const previous=capture(panel);
  panel.innerHTML=html;panel._buyReminderHtml=html;
  restore(panel,previous);
 }
 return {markup,update,dossier,readable,current,ownsKey,acknowledge,moreHistory,capture,restore};
}
