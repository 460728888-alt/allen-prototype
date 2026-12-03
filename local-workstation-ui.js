const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const stamp=value=>Number.isFinite(Date.parse(value))?clock.format(new Date(value))+' 北京时间':'尚未记录';
const count=value=>Number.isSafeInteger(value)&&value>=0?String(value):'待核对';
const pct=value=>typeof value==='number'&&Number.isFinite(value)?(value*100).toFixed(2)+'%':'待核对';
const labels={met:'已满足',not_met:'未满足',unknown:'待核验',waiting:'观察中',observed:'已复核',paused:'暂停复核'};
const reasons={not_closed:'尚未完成收盘数据核验',unsafe_batch:'行情批次未通过核验',stale:'行情已过期',missing:'所需日线未完整取得',corporate_action:'观察区间存在公司行动，价格暂不可直接比较',unverified_basis:'价格口径待核验',daily_detail_unavailable:'完整日线档案暂不可读',not_due:'观察期限尚未结束'};
const reason=value=>reasons[value]||value||'等待下一次本地更新';

export function renderLocalConnection(connection){
 if(connection?.mode!=='local')return '';
 const connected=connection.connected===true;
 return '<div class="local-connection-copy"><strong>'+ (connected?'电脑记录已连接':'电脑记录连接中断')+'</strong><span>'+
  esc(connected?'最近同步 '+stamp(connection.lastSyncedAt):'保存暂时停用；已读取的记录仍可查看和导出。')+'</span></div>'+
  '<div class="local-actions"><button type="button" data-local-sync>同步记录</button><button type="button" data-page="local">本地工作台</button></div>';
}

function observation(row){
 const item=row.observation;
 if(!item)return '<p class="muted">尚未登记完整的后续观察。原判断不会根据后来的结果补写。</p>';
 const valid=item.state==='observed'&&typeof item.priceChange==='number'&&Number.isFinite(item.priceChange);
 return '<div class="local-outcome" data-local-outcome="'+esc(item.state)+'"><strong>第六步 · '+esc(valid?'五日观察已完成':labels[item.state]||'待核验')+'</strong>'+
  '<p>'+esc(item.entryDate||'入场观察日待核对')+' 至 '+esc(item.exitDate||'复核日待核对')+'</p>'+
  (valid?'<p class="local-price-change">原始价格变化 '+esc(pct(item.priceChange))+'</p><p class="muted">按留档后的规定时段观察，未扣费，非真实交易收益。</p>':'<p>'+esc(reason(item.reason))+'</p>')+'</div>';
}
function stepEvidence(step,historyOnly=false){
 const numeric=typeof step.value==='number'&&Number.isFinite(step.value)?'<span>核验值 '+esc(Number(step.value.toFixed(5)))+'</span>':'';
 return '<li data-local-step="'+esc(step.number)+'" data-step-state="'+esc(historyOnly?'paused':step.state)+'"><div><b>'+esc(step.number)+'. '+esc(step.label)+'</b><span class="local-step-label">'+esc((historyOnly?'留档：':'')+(labels[step.state]||'待核验'))+'</span></div>'+
  (step.formula?'<details><summary>条件依据</summary><p>'+esc(step.formula)+'</p>'+numeric+
   '<p class="muted">'+esc(step.windowFrom||'起始日待核对')+' 至 '+esc(step.windowThrough||'截止日待核对')+'</p></details>':'')+'</li>';
}
function rowMarkup(row,historyOnly){
 const paused=historyOnly||row.state!=='ok';
 const record=row.latestRecord,transition=row.latestTransition;
 return '<article class="card local-followup-card" data-local-symbol="'+esc(row.symbol)+'"><div class="local-row-heading"><div><h3>'+esc(row.name||row.symbol)+'</h3><span>'+esc(row.symbol)+'</span></div><b class="local-stage '+(paused?'is-paused':'')+'">'+esc(paused?'暂停当前判断':row.stage?.label||'阶段待核验')+'</b></div>'+
  '<p>'+esc(historyOnly?'以下保留上次扫描的依据；等待按当前股票池与行情重新扫描。':reason(row.reason||row.stage?.reason))+'</p>'+
  '<ol class="local-steps" aria-label="量价条件与后续验证">'+(Array.isArray(row.steps)?row.steps:[]).filter(step=>step.number<=5).map(step=>stepEvidence(step,historyOnly)).join('')+'</ol>'+
  (record?'<p class="muted">本条留档 '+esc(stamp(record.recordedAt))+' · 行情截止 '+esc(record.dataThrough||row.dataThrough||'待核对')+'</p>':'<p class="muted">暂无可用于后续验证的登记，未补造历史判断。</p>')+
  (transition?'<details class="local-transition"><summary>最近阶段变化</summary><p>'+esc(typeof transition.from==='object'?transition.from?.label:transition.from||'首次记录')+' → '+esc(typeof transition.to==='object'?transition.to?.label:transition.to||'待核验')+'</p><p>'+esc(reason(transition.reason))+'</p><small>'+esc(stamp(transition.recordedAt))+'</small></details>':'')+
  observation(row)+(row.lastCompletedObservation&&row.lastCompletedObservation!==row.observation&&row.observation?.state!=='observed'?'<details><summary>最近一条已完成的观察</summary>'+observation({...row,observation:row.lastCompletedObservation})+'</details>':'')+'<button type="button" class="link" data-stock="'+esc(row.symbol)+'">查看个股档案</button></article>';
}

export function renderLocalWorkstation({connection,personal,assessment,marketGeneratedAt,limit=12}={}){
 if(connection?.mode!=='local')return '<section class="card"><h1>本地工作台尚未连接</h1><p>从电脑上的本地启动入口打开后，可查看电脑记录及本地任务。</p></section>';
 const status=connection.status||{},refresh=status.refresh||{},backups=status.backups||{},followup=connection.followup;
 const summary=followup?.summary,rows=Array.isArray(summary?.rows)?summary.rows:[],counts=summary?.counts||{};
 const personalChanged=Number.isSafeInteger(followup?.personalRevision)&&Number.isSafeInteger(connection.revision)&&followup.personalRevision!==connection.revision;
 const historyOnly=personalChanged||!assessment?.canJudge||summary?.assessment?.expectedThrough!==assessment.expectedThrough||
  Boolean(summary?.marketGeneratedAt&&marketGeneratedAt&&summary.marketGeneratedAt!==marketGeneratedAt);
 const refreshState={running:'正在更新',ok:'更新已完成',success:'更新已完成',succeeded:'更新已完成',partial:'部分资料已更新',failed:'更新失败',error:'更新失败',skipped:'本次未更新'}[refresh.state]||'尚未运行';
 const pendingRows=rows.filter(row=>row.observation?.state==='waiting');
 return '<section class="local-workstation" aria-labelledby="localWorkspaceTitle"><div class="local-workspace-heading"><div><div class="eyebrow">LOCAL WORKSPACE / DAILY FOLLOW-UP</div><h1 id="localWorkspaceTitle">我的本地工作台</h1><p>股票池、持仓、笔记和研究保存在这台电脑。日线与公开资料由本地更新任务取得。</p></div><span class="local-mode-badge">'+esc(connection.connected?'电脑存储已连接':'连接中断 · 保存暂停')+'</span></div>'+
  '<div class="local-stats"><article class="card"><h2>我的记录</h2><strong>'+count(personal?.watchlist?.length)+' <small>只跟踪股票</small></strong><p>'+count(personal?.research?.length)+' 条独立研究 · '+count(personal?.portfolio?.length)+' 条持仓记录</p><p class="muted">同步 '+esc(stamp(connection.lastSyncedAt))+'</p></article>'+
  '<article class="card"><h2>本地数据更新</h2><strong>'+esc(refreshState)+'</strong><p>最近成功 '+esc(stamp(refresh.lastSuccessAt))+'</p>'+(refresh.error?'<p class="warning">'+esc(refresh.error)+'</p>':'')+'<p class="muted">行情截止 '+esc(assessment?.dataThrough||summary?.assessment?.dataThrough||'待核对')+'</p></article>'+
  '<article class="card"><h2>备份与恢复</h2><strong>'+count(backups.count)+' <small>份自动或手动备份</small></strong><p>最近备份 '+esc(stamp(backups.latestAt))+'</p>'+(backups.error?'<p class="warning">'+esc(backups.error)+'</p>':'')+'<button type="button" data-local-backup '+(!connection.connected?'disabled':'')+'>立即备份电脑记录</button></article></div>'+
  '<section class="card local-migration"><h2>记录同步与迁移</h2><p>打开原网站，先导出个人备份，再到“股票池与跟踪”合并导入。只合并通过校验的记录，发生冲突时停止导入。</p><div class="local-actions"><button type="button" data-local-sync>同步电脑记录</button><button type="button" data-page="library">导入或导出备份</button><button type="button" data-local-import-browser '+(!connection.connected?'disabled':'')+'>合并本浏览器已有记录到电脑</button></div><p class="muted">“本浏览器已有记录”只读取当前网址在此浏览器的旧记录；不同网址的记录需通过备份文件迁移。原浏览器记录会保留。</p></section>'+
  '<section class="local-followup-heading"><h2>六步持续跟踪与复盘</h2><p>前五步保留当时依据，第六步记录后续五个交易日的价格观察。研究分不作为上涨概率。</p>'+
  (summary?'<p class="local-followup-counts">跟踪 '+count(counts.tracked)+' · 暂停 '+count(counts.paused)+' · 本次新增变化 '+count(counts.transitionsAdded)+' · 等待复核 '+count(counts.waiting)+' · 已完成观察 '+count(counts.observed)+'</p><p class="muted">最近扫描 '+esc(stamp(summary.generatedAt))+'</p>':'<p class="muted">尚未产生本地跟踪结果。先加入股票池并运行本地更新；历史判断不会事后补造。</p>')+
  (historyOnly&&summary?'<p class="warning">'+(personalChanged?'个人记录已更新，等待按当前股票池重新扫描。':'当前数据未与上次扫描对齐。')+'以下展示留档情况，暂停当前条件判断。</p>':'')+
  (connection.followupError?'<p class="warning">'+esc(connection.followupError)+'</p>':'')+'</section>'+
  (pendingRows.length?'<aside class="card local-due"><h3>等待到期复核</h3><p>'+pendingRows.slice(0,6).map(row=>esc(row.name||row.symbol)+'：'+esc(row.observation.exitDate||'日期待核对')).join('；')+'</p><small>复核日是预先规定的观察期限，不代表预计上涨日期。</small></aside>':'')+
  '<div class="local-followup-grid">'+rows.slice(0,limit).map(row=>rowMarkup(row,historyOnly)).join('')+'</div>'+
  (rows.length>limit?'<div class="local-show-more"><p>显示 '+limit+' / '+rows.length+' 只</p><button type="button" data-local-more>继续显示</button></div>':'')+'</section>';
}
