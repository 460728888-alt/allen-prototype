import {calendarExpectation} from './lib/data-contract.js';
import {validBuyReminderFeed} from './buy-reminder-feed.js';
import {publicReviewLink} from './public-review-link.js';

const el = id => document.getElementById(id);
async function load(name) {
  const r = await fetch('./data/'+name+'.json',{cache:'no-cache',signal:AbortSignal.timeout(8000)});
  if (!r.ok) throw Error('Market publication unavailable');
  return r.json();
}
let busy = false;
async function update() {
  if (document.hidden || busy) return;
  busy = true;
  try {
    const [calendar,status,feed] = await Promise.all(['calendar','status','buy-reminders'].map(load));
    const now = new Date(), day = calendarExpectation(calendar,now);
    if (!day.verified || day.expected!==status.dataThrough || !['ok','partial'].includes(status.state) ||
        !validBuyReminderFeed(feed) || feed.dataThrough!==day.expected || feed.marketGeneratedAt!==status.generatedAt ||
        Date.parse(feed.generatedAt)>now.getTime()+5000) throw Error('Batch unavailable');
    const rows = feed.current;
    el('phase').textContent = '收盘数据 '+day.expected;
    el('decision').dataset.state = rows.length?'watch':'empty';
    el('verdict').textContent = rows.length ? (rows.length===1?'观察'+rows[0].name:rows.length+' 只待观察') : '先观望';
    el('reason').textContent = rows.length ? '等公告和盘中价格确认后再考虑入场。' : '本轮收盘筛选暂无已确认的入场标的。';
    el('stock-list').replaceChildren(...rows.map(row=>{
      const a=document.createElement('a');
      a.href=publicReviewLink(new URL('./research.html',location.href),'dossier',row.symbol,row.id);
      a.textContent=row.name+' · 突破价 '+row.breakout.toFixed(2)+' 元 · 失效价 '+row.invalidation.toFixed(2)+' 元 ↗';
      const p=document.createElement('p');p.append(a);return p;
    }));
    el('picks').hidden = !rows.length;
  } catch {
    el('phase').textContent = '';
    el('verdict').textContent = '等数据核验';
    el('reason').textContent = '行情或买前记录尚未核实，暂缓入场。';
    el('picks').hidden = true;
    el('decision').dataset.state = 'unavailable';
  } finally { busy=false; }
}
setInterval(update,60000);
document.addEventListener('visibilitychange',update);
update();
