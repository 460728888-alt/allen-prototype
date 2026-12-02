import {coverageStrip} from './research-visuals.js';

const fields = [
  ['targetRequested','计划请求'], ['requested','实际请求'], ['returned','收到行情'],
  ['failed','请求失败'], ['insufficient','数据不足'], ['stale','行情过期'], ['notRequested','未请求']
];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;

function conflictingCounts(coverage,assessment) {
  const keys=['usable','poolSize',...fields.map(([key])=>key)];
  if (keys.some(key=>coverage[key]!=null && count(coverage[key])===null)) return true;
  const exceeds=(smaller,larger)=>Number.isInteger(coverage[smaller]) && Number.isInteger(coverage[larger]) && coverage[smaller]>coverage[larger];
  if (['usable','requested','returned','notRequested','failed','insufficient','stale'].some(key=>exceeds(key,'poolSize'))) return true;
  if (['usable','returned','failed'].some(key=>exceeds(key,'requested'))) return true;
  if (['usable','insufficient','stale'].some(key=>exceeds(key,'returned'))) return true;
  if (['requested','poolSize','notRequested'].every(key=>count(coverage[key])!==null) &&
      coverage.poolSize-coverage.requested!==coverage.notRequested) return true;
  return assessment?.canJudge===true && (coverage.usable===0 || coverage.poolSize===0);
}

function sourceAlert(status) {
  const rows=Array.isArray(status?.sourceFailures)?status.sourceFailures:[];
  const row=rows.find(entry=>entry?.code==='repeated_open_batch');
  if (!row || !date(row.date) || !date(row.oldDate) || row.date!==status.dataThrough ||
      row.oldDate>=row.date || !['SZ','SH','SS'].includes(row.exchange) ||
      count(row.sampleCount)===null || !row.sampleCount || count(row.matchCount)===null ||
      row.matchCount>row.sampleCount) return null;
  const exchange=row.exchange==='SZ'?'深市':'沪市';
  const info=count(row.paused)!==null && row.paused<=row.matchCount
    ? '本次新增暂停判断 '+row.paused+' 只。' : '受影响的股票等待复核。';
  return exchange+'行情来源复核发现，'+row.sampleCount+' 只对照样本中有 '+row.matchCount+
    ' 只的开盘价与 '+row.oldDate+' 一致。'+info;
}

function display(key,value) {
  return '<span data-scope-count="'+key+'">'+(value===null?'未核验':value)+'</span>';
}

// Coverage records count stock symbols. Separate issue counts and HTTP retries are not additive.
export function renderMarketScope(assessment,status) {
  const readable=['ok','partial'].includes(status?.state);
  const mismatch=assessment?.batchMismatch===true ||
    (readable && date(assessment?.dataThrough) && date(status?.dataThrough) && assessment.dataThrough!==status.dataThrough);
  const hasAttempt=readable || status?.state==='failed';
  const coverage=mismatch||!hasAttempt?{}:(assessment?.coverage??status?.coverage??{});
  const usable=count(coverage.usable), pool=count(coverage.poolSize);
  let mode='unverified';
  if (!mismatch && conflictingCounts(coverage,assessment)) mode='inconsistent';
  else if (!mismatch && status?.state==='failed') mode='attempt';
  else if (!mismatch && readable && assessment?.state==='stale') mode='stale';
  else if (!mismatch && readable && assessment?.canJudge===true && pool>0 && usable!==null) mode='current';

  const reported=mode==='current'||mode==='stale'||mode==='attempt';
  const label={current:'可判断',stale:'上次快照可判断',attempt:'本次取得可判断行情',unverified:'可判断数量',inconsistent:'可判断数量'}[mode];
  const figure=mode==='current'?coverageStrip(coverage):'';
  const issue=reported ? fields.slice(3).find(([key])=>count(coverage[key])>0) : null;
  const note=issue?' <small class="market-scope-issue" data-scope-issue="'+issue[0]+'">'+issue[1]+' '+coverage[issue[0]]+' 只</small>':'';
  const summary='<span class="market-scope-summary" data-market-scope data-mode="'+mode+'">'+figure+
    label+' '+display('usable',reported?usable:null)+' <span class="market-scope-denominator">／ 股票池 '+
    display('poolSize',mode==='inconsistent'?null:pool)+'</span>'+note+'</span>';
  const counters=fields.map(([key,title])=>'<div><dt>'+title+'</dt><dd>'+display(key,count(coverage[key]))+'</dd></div>').join('');
  const notes={
    inconsistent:'发布计数不一致，可判断覆盖率待核对。以下为任务上报的单项计数。',
    unverified:mismatch?'行情与覆盖统计批次不一致，已暂停展示这些计数。':'本批可判断范围待核验。缺少的计数显示为未核验。',
    attempt:'以下是本次获取任务的记录，无法完成当前研究判断。',
    stale:'以下为旧快照生成时的计数，等待新的完整收盘行情。'
  };
  const details='<div class="market-scope-breakdown">'+
    (notes[mode]?'<p class="market-scope-caution">'+notes[mode]+'</p>':'')+
    '<dl class="market-scope-counts" aria-label="本批获取过程，单位为只">'+counters+'</dl>'+
    '<p class="market-scope-note">按股票只数统计。收到行情后还要核验日期和完整日线。星图另列其入图样本数，同一只股票可能有多条异常原因。</p></div>';
  return {summary,details,batchAlert:mismatch?null:sourceAlert(status)};
}
