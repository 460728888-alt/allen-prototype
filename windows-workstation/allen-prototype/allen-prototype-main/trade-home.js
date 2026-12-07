import {tradePlan} from './trade-plan.js';
import {publicReviewLink} from './public-review-link.js';

const el = id => document.getElementById(id);
const format = options => new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',...options});
const editionDate = format({year:'numeric',month:'long',day:'numeric',weekday:'long'});
const weekday = format({weekday:'short'}), clock = format({hour:'2-digit',minute:'2-digit',hour12:false});
const phaseText = {open:'交易时段',before:'开盘前',lunch:'午间休市',auction:'收盘集合竞价',after:'今日已收盘',holiday:'今日休市',unknown:'交易日历待核验'};
const price = new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:3});
const shortDate = day => day.slice(5).replace('-','.');
const node = (tag,label,cls) => {
  const item = document.createElement(tag);
  if (label != null) item.textContent = label;
  if (cls) item.className = cls;
  return item;
};

function stockCard(row,day) {
  const live = Boolean(row.quoteAt);
  const card = node('article',null,'stock-card'+(live?' live':''));
  const head = node('div',null,'stock-heading'), info = node('div',null,'stock-info');
  info.append(node('h3',row.name),node('small',row.symbol),node('span',live?'盘中已触发':'收盘已确认','stock-state'));
  const link = node('a','查看个股档案 ↗');
  link.href = publicReviewLink(new URL('./research.html',location.href),'dossier',row.symbol,row.id);
  head.append(info,link);
  const levels = node('dl',null,'price-pair');
  for (const [label,value] of [['突破价',row.breakout],['失效价',row.invalidation]]) {
    const pair = node('div');
    pair.append(node('dt',label),node('dd',price.format(value)));
    levels.append(pair);
  }
  const when = live ? clock.format(Date.parse(row.quoteAt))+' 最新成交 '+price.format(row.price)+' 元，完整分钟收盘 '+price.format(row.minuteClose)+' 元。'
    : (day ? shortDate(day)+' 盘中' : '交易日历更新后')+'，等最新成交价和完整分钟收盘价都达到 '+price.format(row.breakout)+' 元。';
  card.append(head,levels,node('p',when));
  return card;
}

function guidance(plan) {
  if (plan.state === 'unavailable') return [
    ['等数据核验','工作站还无法核对同一批行情、公告和买前记录。恢复后这里会自动更新。'],
    ['查看原因','打开运行状态可查看行情日期、数据源和提醒任务的最近结果。','./local-health.html','查看运行状态']];
  if (plan.rows.length) return [
    ['入场前','只在确认后的下一个交易日核对盘中信号。出现“盘中已触发”后，先查看券商当前卖一价，再决定是否提交限价委托。'],
    ['放弃本次机会','盘中价格跌回突破价下方就继续等。完整收盘触及失效价，结束本次跟踪。']];
  return [
    ['等下一次收盘更新','放量突破后，连续三个交易日收盘守住原突破价，并通过个股公告核验，股票才会进入首页名单。'],
    ['有名单再看盘中','在确认后的下一个交易日，等最新成交价和一根完整分钟线的收盘价都达到突破价，再核对当时的卖一报价。']];
}

let displayKey = '';
let modelWatch=null;
function render(plan,now) {
  const {state,rows,session} = plan;
  const today = new Date(now);
  if (el('today')) {
    el('today').textContent = editionDate.format(today);
    el('today').dateTime = session.date || today.toISOString();
  }
  const key = JSON.stringify([plan,modelWatch]);
  if (key === displayKey) return;
  displayKey = key;
  const live = rows.filter(r => r.quoteAt).length;
  const titles = {
    live:live === 1 ? rows[0]?.name+'，盘中已触发' : live+' 只盘中已触发', watch:rows.length === 1 ? '关注'+rows[0].name : rows.length+' 只待盘中确认',
    empty:'今天先等。',unavailable:'等数据核验。',finished:'等收盘更新。'
  };
  el('decision').dataset.state = state;
  el('phase').textContent = phaseText[session.phase];
  el('verdict').textContent = titles[state];
  el('reason').textContent = state === 'live' ? live+' 只通过盘中核验，先看下方价格，再核对当前报价。' :
    state === 'watch' ? '已通过收盘和公告核验。等盘中价格确认后，再考虑入场。' :
    state === 'unavailable' ? '行情或公告的有效性尚未确认，暂缓入场。' :
    state === 'finished' ? '本次名单的盘中复核时段已结束，收盘后重新筛选。' :
    plan.waitingChecks ? '有股票留下收盘确认记录，目前还没有通过全部买前核验的标的。' :
    '本次覆盖的股票中，没有符合全部买前条件的标的。';
  if(state==='empty'&&modelWatch?.count&&modelWatch.origin===session.through&&modelWatch.entry===session.next){
    el('verdict').textContent=modelWatch.live?'观察股盘中条件已触发。':modelWatch.count+' 只进入盘前观察。';
    el('reason').textContent=modelWatch.live?'先核对卖一价和失效价。':'等价格、量能和公告核验后再考虑入场。';
  }
  if (el('watch-link')) el('watch-link').hidden = !(state==='empty' && modelWatch?.count && modelWatch.origin===session.through && modelWatch.entry===session.next);
  const next = state === 'unavailable' ? session.through : session.next;
  if (el('cal-label')) {
  el('cal-label').textContent = state === 'unavailable' ? '待核验收盘日' : rows.length ? '盘中复核日' : '收盘复核日';
  el('cal-day').textContent = next ? shortDate(next) : '—';
  el('cal-note').textContent = next ? weekday.format(new Date(next+'T12:00:00+08:00'))+
    (state === 'unavailable' ? ' · 等工作站更新' : rows.length ? ' · 交易时段' : ' · 收盘更新后') : '等待日历更新';
  }
  el('picks').hidden = !rows.length;
  const list = el('stock-list');
  const expanded = list.querySelector('details')?.open;
  list.replaceChildren(...rows.slice(0,3).map(row => stockCard(row,next)));
  if (rows.length > 3) {
    const more = node('details'), summary = node('summary','展开其余 '+(rows.length-3)+' 只');
    more.open = Boolean(expanded);
    more.append(summary,...rows.slice(3).map(row => stockCard(row,next)));
    list.append(more);
  }
  el('guidance')?.replaceChildren(...guidance(plan).map(([title,body,url,label]) => {
    const row = node('div',null,'guide-row'), p = node('p',body);
    if (url) { const a = node('a',label+' ↗'); a.href = url; p.append(' ',a); }
    row.append(node('h3',title),p);
    return row;
  }));
  const stamp = ['行情截至 '+session.through,
    Number.isInteger(plan.coverage) ? '收盘核价 '+plan.coverage.toLocaleString('zh-CN')+' 只' : null,
    plan.newsAt ? '公告核验 '+clock.format(Date.parse(plan.newsAt)) : null];
  el('sources')?.replaceChildren(...(state === 'unavailable' ? ['核验未完成','自动重试中'] : stamp.filter(Boolean)).map(s => node('span',s)));
}

const sources = {calendar:'./data/calendar.json', status:'./data/status.json', daily:'./data/buy-reminders.json',
  notice:'./data/local-buy-review-notices.json', monitor:'./workstation/entry-alerts'};
let data = {}, revision = 0, pollTimer, paintTimer, lastFull = 0;
async function read(url) {
  const res = await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(6500)});
  if (!res.ok) throw Error('HTTP '+res.status);
  return res.json();
}
function paint() {
  if (document.hidden) return;
  const now = Date.now();
  try {render(tradePlan(data,now),now);}
  catch {render(tradePlan({},now),now);}
}
document.addEventListener('watch-plan-view',event=>{modelWatch=event.detail;paint()});
async function refresh(force = false) {
  if (document.hidden) return;
  clearTimeout(pollTimer);
  const id = ++revision, now = Date.now();
  const full = force || now-lastFull >= 30000 || !lastFull;
  const files = full ? Object.entries(sources) : [['monitor',sources.monitor]];
  if (el('refresh')) el('refresh').disabled = true;
  const results = await Promise.allSettled(files.map(([,url]) => read(url)));
  if (id !== revision || document.hidden) return;
  files.forEach(([name],i) => { data[name] = results[i].status === 'fulfilled' ? results[i].value : null; });
  if (full) lastFull = now;
  paint();
  if (el('refresh')) el('refresh').disabled = false;
  const eligible = data.notice?.ready?.length;
  pollTimer = setTimeout(refresh,eligible ? 5000 : 30000);
}
function resume() {
  clearInterval(paintTimer);
  if (document.hidden) {++revision; clearTimeout(pollTimer); return;}
  data.monitor = null;
  paint();
  // Revoke a time-limited quote even between requests or during a network outage.
  paintTimer = setInterval(paint,1000);
  void refresh(true);
}
el('refresh')?.addEventListener('click',() => void refresh(true));
document.addEventListener('visibilitychange',resume);
window.addEventListener('pageshow',event => {if (event.persisted) resume();});
paintTimer = setInterval(() => {if (lastFull) paint();},1000);
void refresh(true);
