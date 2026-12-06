const container = document.querySelector('#health');
const checked = document.querySelector('#checked');
const refresh = document.querySelector('#refresh');
const dateTime = value => {
  if (!value || !Number.isFinite(Date.parse(value))) return '不可用';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(value));
};

function card(title, lines, attention = false) {
  const section = document.createElement('section');
  section.className = 'health-card';
  const heading = document.createElement('h2');
  heading.textContent = title;
  section.append(heading);
  for (const [index, line] of lines.entries()) {
    const paragraph = document.createElement('p');
    if (index === 0) paragraph.className = 'health-state' + (attention ? ' attention' : '');
    paragraph.textContent = line;
    section.append(paragraph);
  }
  return section;
}

function directionCard(study) {
  const title='五日涨跌方向 · 60% 目标';
  if(!study) return card(title,['等待当前行情批次完成验证']);
  const m=study.matched, live=study.live;
  const pct=(hits,rows)=>rows?(100*hits/rows).toFixed(2)+'%':'待核算';
  return card(title,[
    '同一批历史样本命中率 '+pct(m.hits,m.rows)+'，命中 '+m.hits.toLocaleString()+' / '+m.rows.toLocaleString()+' 条非平盘样本',
    '上一版 '+pct(study.originalHits,m.rows)+'，加入量价与市场宽度 '+pct(m.fixedHits,m.rows)+'，再按已揭晓结果校正 '+pct(m.hits,m.rows),
    '同期对照 · 上一版训练期多数方向 '+pct(study.originalMajority,m.rows)+'，始终看跌 '+pct(m.rows-m.up,m.rows)+'，始终看涨 '+pct(m.up,m.rows),
    '实际上涨时判断正确 '+pct(m.upHits,m.up)+'，实际下跌时判断正确 '+pct(m.hits-m.upHits,m.rows-m.up),
    '预测上涨 '+m.upCalls.toLocaleString()+' 次，其中五日后实际上涨 '+m.upHits.toLocaleString()+' 次（'+pct(m.upHits,m.upCalls)+'）。',
    ...study.periods.map(p=>p.start+' 至 '+p.end+' · '+pct(p.hits,p.rows)+'，训练期多数方向 '+pct(p.majorityHits,p.rows)),
    '早期行情覆盖当前股票池 '+study.archived+' / '+study.requested+' 只。历史测试使用当前股票池和复权数据。',
    ...(study.frozen?['前瞻封存 '+study.frozen.stocks+' 只，目标收盘日 '+study.frozen.due]:[]),
    live.batches?'前瞻累计 '+live.batches+' 批，方向命中 '+live.hits+' / '+live.rows+' 条非平盘样本（'+pct(live.hits,live.rows)+'），同期多数方向基准 '+pct(live.benchmarkHits,live.rows)+'，缺少可比收盘 '+live.unscored+' 条。':'前瞻验证尚无到期成绩。',
  ],m.hits/m.rows<.6);
}

let updating = false;
let nextUpdate;
async function update() {
  if (updating) return;
  updating = true;
  clearTimeout(nextUpdate);
  let delay = 60000;
  refresh.disabled = true;
  checked.textContent = '正在检查本机服务…';
  try {
    const response = await fetch('./workstation/health', {cache: 'no-store'});
    if (!response.ok) throw new Error('状态接口暂不可用');
    const data = await response.json();
    const m = data.market, c = data.calendar, n = data.news, b = data.backup, a = data.audit, l = data.lightgbmAudit;
    const forward=data.forwardStudy;
    const calendarRemaining = c.validThrough ? Date.parse(c.validThrough + 'T23:59:59+08:00') - Date.now() : -1;
    const calendarExpiring = calendarRemaining <= 30 * 86400000;
    const backupAge = b.lastModifiedAt ? Date.now() - Date.parse(b.lastModifiedAt) : Infinity;
    const newsAge = n.generatedAt ? Date.now() - Date.parse(n.generatedAt) : Infinity;
    const close = m.closingCheck, build = m.lastBuild;
    const sync = data.publicReminders;
    const entry=data.entryMonitor;
    const entryStale=!entry || Date.now()-Date.parse(entry.checkedAt)>180000;
    const entryStates={closed:'休市或非监控时段',checked:'正在监控',data_unverified:'行情或个股公告待核验',
      awaiting_close:'等待当日收盘数据',calendar_unverified:'交易日历待核验',batch_changed:'正在切换行情批次',
      quotes_unverified:'候选股盘中报价暂不可核验',partial_quotes:'部分候选股报价暂不可核验'};
    const freshComparison = sync && Date.now() - Date.parse(sync.checkedAt) < 20 * 60000 &&
      sync.state === 'match' && Date.parse(sync.validUntil) > Date.now();
    if (freshComparison) delay = Math.max(250, Math.min(delay, Date.parse(sync.validUntil) - Date.now() + 50));
    const syncLabel = {public_unavailable:'公开提醒缺失或已过期',local_unavailable:'本机提醒待核验',
      different:'本机与公开提醒有差异',read_failed:'公开提醒读取失败',calendar_unavailable:'交易日历待核验',match:'上次一致，需重新核验'};
    container.replaceChildren(
      card('行情数据', [
        m.current ? (m.state === 'ok' ? '已更新' : '已更新，部分股票不可判断') : m.batchConsistent ? '未更新到预期交易日' : '行情批次不可用或不一致',
        '数据截止：' + (m.dataThrough || '不可用') + '，预期：' + (c.expectedThrough || '不可用'),
        '可用 ' + (m.usable ?? '—') + ' / ' + (m.requested ?? '—') + '，数据不足 ' + (m.insufficient ?? '—'),
        ...(m.insufficientReasons || []).map(({reason,count}) => count + ' 只 · ' + reason),
        '生成时间：' + dateTime(m.generatedAt),
        close ? '收盘四价及成交量复核通过 ' + close.counts.match + ' 只，其中科创板三源核量 ' + (close.starConfirmed ?? 0) + ' 只。' : '当前批次尚无全池收盘复核。',
        ...(build?.state === 'failed' ? ['新批次在 ' + build.step + ' 步骤失败，正在显示上次完整发布。'] :
            build?.state === 'stalled' ? ['新批次长时间没有进展，正在显示上次完整发布。'] :
            build?.state === 'building' ? ['新批次构建中，正在显示上次完整发布。'] : []),
      ], !m.current || m.state !== 'ok'),
      card('交易日历', [
        c.verified ? (calendarExpiring ? '当前有效，即将到期' : '有效') : '不可核验，行情更新将暂停',
        '有效期至：' + (c.validThrough || '不可用'),
        ...(c.renewal ? [c.renewal.year + ' 年日历 · ' + ({waiting:'等待沪深两所年度公告',
          verified:'两所公告已交叉核验',check_failed:'本次核验失败，行情任务会重试'}[c.renewal.state] || '待核验'),
          '最近核查日期 ' + c.renewal.checkedOn] : []),
      ], !c.verified || calendarExpiring),
      card('公告采集', [
        n.state === 'ok' ? '正常' : n.state === 'partial' ? '部分覆盖' : '不可用',
        '上次采集：' + dateTime(n.generatedAt) + '，事件数：' + (n.events ?? '—'),
      ], n.state !== 'ok' || newsAge > 24 * 3600000),
      card('ChatGPT 买前提醒', [
        freshComparison ? '本机与公开提醒一致' : syncLabel[sync?.state] || '尚未核验',
        '核对时间：' + dateTime(sync?.checkedAt),
        ...(sync?.publicAsOf ? ['当前读到的公开文件生成于 ' + dateTime(sync.publicAsOf) + '，来源为 ' +
          ({windows:'Windows 工作站',github:'GitHub 公告任务'}[sync.publicProducer] || '未知来源')] : []),
        ...(sync?.publicValidUntil ? ['公开核验有效至 ' + dateTime(sync.publicValidUntil)] : []),
        ...(freshComparison ? ['两端核对通过的提醒共 ' + sync.publicReadyCount + ' 条'] : []),
        sync?.publisherConfigured ? '本机已配置定时发布凭据' : '本机定时发布尚未授权，GitHub 公告任务独立运行',
      ], !freshComparison),
      card('入场监控与消息', [
        entryStale ? '监控心跳待核查' : entryStates[entry.state] || '待核查',
        '最近一次本机检查 ' + dateTime(entry?.checkedAt),
        ...(Number.isInteger(entry?.candidates) ? ['收盘及公告核验通过的候选 ' + entry.candidates + ' 只'] : []),
        ...(entry?.banner==='MUTED' ? ['Windows 通知横幅已关闭'] : entry?.banner==='FAILED' ? ['Windows 横幅送达失败'] : []),
        ...(entry?.recent?.length ? entry.recent.map(e=>'历史提醒 · '+dateTime(e.firstSeen)+' · '+e.title+'。'+e.body) : ['暂无历史触发记录']),
      ], entryStale || ['data_unverified','calendar_unverified','quotes_unverified'].includes(entry?.state)),
      card('每日备份', [
        backupAge <= 36 * 3600000 && backupAge >= -300000 ? (b.verifiedAt ? '隔离恢复验证通过' : '近期已生成，恢复待核验') : '备份缺失或超过 36 小时',
        '最近备份：' + dateTime(b.lastModifiedAt),
        '最近一份的恢复验证：' + dateTime(b.verifiedAt),
        data.personalArchive?.available ? (data.personalArchive.unreadable ? '部分旧浏览器文件待核查，原件已保留。' : '个人版本数据库已就绪') : '个人版本数据库暂不可用',
        '工作站磁盘剩余 ' + (data.freeBytes / 1024 ** 3).toFixed(1) + ' GiB',
        '备份保存在本机，手机记录需要联网才能传回。',
      ], !b.verifiedAt || backupAge > 36 * 3600000 || backupAge < -300000 || data.freeBytes < 10 * 1024 ** 3),
      card('Chronos 验证', a ? [
        (a.stocks ? a.stocks + ' 只股票，' : '') + a.observations + ' 条研究样本，数据截止 ' + a.dataThrough,
        '五日价格误差 · 原版 ' + Number(a.modelError).toFixed(2) + '%' +
          (a.fiveDay?'，新版 '+a.fiveDay.revised_error.toFixed(2)+'%':'')+'，持平基准 '+Number(a.baselineError).toFixed(2)+'%',
        Number.isFinite(a.intervalCoverage) ? '80% 区间实际覆盖 · 原版 ' + (a.intervalCoverage*100).toFixed(1) + '%'+
          (a.fiveDay?'，新版 '+(a.fiveDay.revised_covered*100).toFixed(1)+'%':'') : '价格区间覆盖率待验证',
        ...(a.fiveDay?['平均区间宽度占起点价格 · 原版 '+a.fiveDay.raw_width.toFixed(2)+'%，新版 '+a.fiveDay.revised_width.toFixed(2)+'%']:[]),
        (a.currentBatch ? '当前行情批次' : '历史行情批次') + '，验证时间：' + dateTime(a.createdAt),
        '样本有限，历史时点数据和模型训练截止日期仍需核实。',
      ] : ['尚无验证报告']),
      directionCard(data.directionStudy),
      card('LightGBM 验证', l ? [
        l.stocks + ' 只股票，' + l.observations + ' 条时间外样本',
        '模型误差 ' + Number(l.modelError).toFixed(2) + ' 个百分点，基准误差 ' + Number(l.baselineError).toFixed(2) + ' 个百分点',
        ...(l.directionRows ? ['五日涨跌方向 · 新版 '+(100*l.directionHits/l.directionRows).toFixed(2)+'%，旧版 '+
          (100*l.oldHits/l.directionRows).toFixed(2)+'%，训练期多数方向 '+(100*l.majorityHits/l.directionRows).toFixed(2)+'%',
          '统计 '+l.directionRows.toLocaleString('zh-CN')+' 条非平盘样本。收益点估计在 '+l.cashFolds+'/'+l.foldCount+' 个测试段采用持平预测。'] : []),
        ...(forward?['前瞻登记 · '+dateTime(forward.asOf)+' 已封存 '+forward.stocks+' 只预测，目标收盘日 '+forward.due,
          forward.latestScore?'最近到期 '+forward.latestScore.due+'，方向命中 '+forward.latestScore.hits+' / '+forward.latestScore.nonflat+' 条非平盘样本，'+forward.latestScore.unscored+' 只缺少可比收盘。':'尚无到期实测结果。']:[]),
        (l.currentBatch ? '当前行情批次' : '历史行情批次') + '，数据截止：' + l.dataThrough + '，验证时间：' + dateTime(l.createdAt),
        '使用当前股票池及复权数据，尚未构成历史时点交易回测。',
      ] : ['尚无验证报告'], l && l.modelError >= l.baselineError)
    );
    checked.textContent = '检查时间：' + dateTime(data.checkedAt) + '（北京时间）';
  } catch (error) {
    checked.textContent = error.message;
    container.replaceChildren();
  } finally {
    updating = false;
    refresh.disabled = false;
    if (!document.hidden) nextUpdate = setTimeout(update,delay);
  }
}
refresh.addEventListener('click', update);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(nextUpdate);
  else void update();
});
void update();
