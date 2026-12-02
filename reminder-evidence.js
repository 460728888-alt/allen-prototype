import {resolveReminderEvidence} from './buy-reminder-ui.js';

const escape = value => String(value).replace(/[&<>"']/g, ch =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[ch]));
const stat = (key,n) => '<b data-reminder-stat="'+key+'">'+n+'</b>';
const actions = '<div class="row"><button type="button" class="link" data-reminder-home>返回买前提醒</button>'+
  '<a href="./data/buy-reminders.json" target="_blank" rel="noopener noreferrer">查看公开提醒档案 ↗</a></div>';

function panel(state,body) {
  return '<section id="reminderEvidence" class="card compact" tabindex="-1" aria-labelledby="reminderEvidenceTitle" data-reminder-evidence-state="'+state+'">'+
    '<h2 id="reminderEvidenceTitle">三日守位提醒验证</h2>'+body+actions+'</section>';
}

function fileDate(feed) {
  const d=feed?.dataThrough;
  return typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0,10)===d ? d : null;
}

function archivedCounts(records) {
  const confirmed=records.filter(row=>row.confirmationDate!==null).length;
  const ended=records.filter(row=>row.state==='ended');
  const expired=records.filter(row=>row.state==='expired').length;
  const reasons=new Map();
  for(const row of ended)reasons.set(row.endReason,(reasons.get(row.endReason)||0)+1);
  const items=[...reasons].map(([reason,n])=>'<li>'+escape(reason)+' '+n+' 条</li>').join('');
  return '<p>已登记 '+stat('registered',records.length)+' 个原始编号，其中 '+stat('ever-confirmed',confirmed)+' 个曾完成三日守位。</p>'+
    '<details><summary>看终止与归档记录</summary><p>已终止 '+stat('ended',ended.length)+' 条，核验窗口结束归档 '+stat('expired',expired)+' 条。曾确认的记录也可能已归档。</p>'+
    (items?'<ul>'+items+'</ul>':'')+'</details>';
}

export function renderReminderEvidence(input={}) {
  const {feed}=input;
  const now=input.now??new Date(), date=fileDate(feed);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || Date.parse(feed?.generatedAt)>now.getTime()+5000) {
    return panel('unavailable','<p>档案时间待核验。'+(date?'文件标注截止 '+date+'。':'')+'暂不统计提醒结果。</p>');
  }
  const {valid,known,view}=resolveReminderEvidence({...input,now});
  if(!valid) {
    const cutoff=date?'文件标注截止 '+date+'，其记录尚未通过校验。':'未取得可核验的提醒档案或截止日期。';
    return panel('unavailable','<p>'+cutoff+'暂不统计提醒结果。</p>');
  }
  const coverage=feed.state==='partial'?'本批仅部分行情可核验。':'统计范围限于已发布的提醒记录。';
  const dates='<p class="muted">档案截止 <time datetime="'+date+'">'+date+'</time>。'+coverage+'</p>';
  const historical=archivedCounts(feed.ledger.records);
  const current=known
    ? '<p>本批等待守位 '+stat('tracking',view.tracking.length)+' 条，暂停复核 '+stat('paused',view.paused.length)+' 条。</p>'+
      '<p>本批有效价格确认 '+stat('price-confirmed',feed.current.length)+' 条，结合最新行情和公告可提醒 '+stat('ready',view.ready.length)+' 条。</p>'
    : '<p class="warning">当前收盘批次未能核对。以上为档案内累计记录，本批的等待、暂停和可提醒数量待核验。</p>';
  const rule='<p>放量突破后，接下来三个交易日的完整收盘都须守住原突破价。完整收盘触及或低于原失效价会终止，行情或公告待核对时暂停提醒。</p>'+
    '<p class="muted">每个编号对应一只股票的一次触发。守位确认记录价格条件，档案没有实际买卖和费用，尚无这套提醒的交易胜率。</p>';
  return panel(known?'current':'archive',dates+historical+current+rule);
}
