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
  const title='量价与市场宽度 · 五日涨跌方向';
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

function crossmarketCard(data) {
  const {crossmarketStudy:study,marginStudy:margin,stockMarginStudy:stockMargin,adaptiveStudy:adaptive}=data;
  const title='五日方向组合 · 60% 目标';
  if(!study) return card(title,['等待当前行情批次完成检验']);
  const latest=[['宏观市场状态',data.regimeStudy],['收益分布',data.distributionStudy],['境内 ETF 强弱',data.fundStudy],['按方向命中选权重',data.hitStudy]];
  const versions=[['跨市场',study],['市场两融',margin],['个股两融',stockMargin],['滚动校准',adaptive],
    ['联动分组',data.peerStudy],['指数盘面',data.flowStudy],['双周期在线',data.onlineStudy],['时序神经网络',data.sequenceStudy],...latest,['统一市场敞口（锁定复验）',data.exposureStudy],['财报校准',data.filingStudy],['相似盘面分组',data.transitionStudy],['市场宽度路径',data.pathStudy],['股指期货价差',data.curveStudy],
    ['个股相对强弱',data.rankStudy],['指数长期趋势',data.trendStudy],['分组学习排序',data.boostStudy],['市场方向投票',data.voteStudy],['日历与市场宽度',data.calendarStudy]];
  const pct=(a,n)=>n?(a*100/n).toFixed(2)+'%':'—';
  const m=study.methods.ensemble;
  const upgrades=latest.filter(([,v])=>v?.methods.ensemble.rows===m.rows);
  const passed=upgrades.filter(([,v])=>v.methods.ensemble.hits>=Math.ceil(.6*m.rows)).map(([name])=>name);
  const progress=upgrades.length ? '首批 '+upgrades.length+' 组宏观模型已复核，原三段达到 60% 需要命中 '+Math.ceil(.6*m.rows).toLocaleString()+' 次。'+
    (passed.length ? passed.join('、')+' 达标。' : '这批组合均低于该门槛。') : '宏观组合等待完成回测。';
  const boost=data.boostStudy?.transitionComparison,vote=data.voteStudy?.transitionComparison;
  const previous=boost&&vote&&boost.matched.ensemble.rows===vote.matched.ensemble.rows
    ? '在相同的 '+boost.matchedPeriods+' 个历史窗口，分组学习排序的五日方向命中率为 '+pct(boost.matched.ensemble.hits,boost.matched.ensemble.rows)+
      '，市场方向投票为 '+pct(vote.matched.ensemble.hits,vote.matched.ensemble.rows)+'。'
    : progress;
  let current=previous;
  if(data.jointValidation?.models?.rank){
    const j=data.jointValidation;
    const labels={calendar:'日历与市场宽度',peer:'股票联动与财报',neural:'神经网络',analog:'市场相似日',calibration:'方向信号校准'};
    const candidates=Object.entries(labels).map(([key,name])=>({name,hits:j.models[key]?.hits,rows:j.rows}));
    if(data.stablePeer?.common) candidates.push({name:'股票联动与财报第二版',...data.stablePeer.common});
    for(const c of data.temporalComparisons??[]){
      if(c.model==='temporal-multihorizon-breadth-v1'){
        const common=c.groups.find(v=>v.group==='common');
        if(common) candidates.push({name:'多周期时序网络',...common});
      }
    }
    const cadence=data.cadenceSummary?.groups?.common;
    if(cadence?.windows===18){
      for(const [key,name] of [['daily','每日重训'],['weekly','每五日重训']]){
        if(cadence[key]) candidates.push({name,...cadence[key]});
      }
    }
    const best=candidates.filter(c=>c.rows===j.rows&&Number.isInteger(c.hits)).sort((a,b)=>b.hits-a.hits)[0];
    if(best) current='相同 '+j.windows+' 个历史窗口共 '+j.rows.toLocaleString()+' 条记录。原模型命中 '+pct(j.models.rank.hits,j.rows)+
      '，本轮已完成检验的候选中，'+best.name+' 最高，为 '+pct(best.hits,j.rows)+'。';
    if(data.researchForward?.length&&data.researchForward.every(r=>r.rows===0)){
      current+='新研究模型的收盘预测尚无到期的五日成绩。';
    }
  }
  const item=card(title,[
    current,
    '原测试样本 '+m.rows.toLocaleString()+' 条，上一版命中 '+pct(study.priorHits,m.rows)+'。同期恒跌 '+pct(m.rows-m.up,m.rows)+'，恒涨 '+pct(m.up,m.rows)+'。',
    '2012 至 2023 年历史行情覆盖 '+study.archived+' / '+study.requested+' 只股票。以下结果基于当前股票池和历史复权价。',
  ]);
  if(data.exposureStudy){
    const note=document.createElement('p'),a=data.exposureStudy.methods.ensemble;
    const extra=data.exposureStudy.periods.filter(p=>p.start.startsWith('2013-10')||p.start.startsWith('2025-12'));
    const history=data.exposureStudy.periods.reduce((sum,p)=>({hits:sum.hits+p.hits,rows:sum.rows+p.rows}),{hits:0,rows:0});
    note.textContent='统一市场敞口候选逐股复验 '+a.hits.toLocaleString()+' / '+a.rows.toLocaleString()+'（'+pct(a.hits,a.rows)+'），看涨时命中 '+pct(a.upHits,a.upCalls)+'。该候选在查看原测试集后单独锁定。'+
      '其余 '+data.exposureStudy.periods.length+' 个历史窗口合计 '+pct(history.hits,history.rows)+'。'+
      extra.map(p=>p.start+' 至 '+p.end+' 复核 '+pct(p.hits,p.rows)+'。').join('');
    item.append(note);
  }
  item.classList.add('model-comparison');
  item.id='model-accuracy';
  const portfolio=document.createElement('a');
  portfolio.href='./#sim-account';
  portfolio.textContent='交易首页 · 查看模拟账户';
  item.append(portfolio);
  function table(caption,headers,rows){
    const el=document.createElement('table');
    el.createCaption().textContent=caption;
    const head=el.createTHead().insertRow();
    for(const label of headers){const th=document.createElement('th');th.scope='col';th.textContent=label;head.append(th)}
    const body=el.createTBody();
    for(const cells of rows){
      const tr=body.insertRow();
      const th=document.createElement('th');th.scope='row';th.textContent=cells[0];tr.append(th);
      for(const value of cells.slice(1)) tr.insertCell().textContent=value;
    }
    const wrap=document.createElement('div');wrap.className='model-table';wrap.append(el);return wrap;
  }
  const historical=data.calendarStudy?.historicalPrecision;
  if(historical?.rows){
    const note=document.createElement('p');
    const paired=data.calendarForward;
    note.textContent='日历与市场宽度模型在 '+historical.periods+' 个共同历史窗口命中 '+pct(historical.hits,historical.rows)
      +'，原模型 '+pct(historical.hits-historical.netHits,historical.rows)+'。'
      +(paired?.rows?'两者共同到期的前瞻样本 '+paired.rows.toLocaleString()+' 条。':'前瞻预测尚无共同到期成绩。');
    item.append(note);
  }
  if(data.transferSummary?.length){
    item.append(table('池外股票检验 · 按 2023 年年报持仓选样',['ETF','有评分 / 入选股票','有效样本','原模型','新模型'],data.transferSummary.map(c=>{
      const p=c.precision;
      return [c.name,p.scoredStocks+' / '+p.requestedStocks,p.rows.toLocaleString(),pct(p.hits-p.netHits,p.rows),pct(p.hits,p.rows)];
    })));
    const p=document.createElement('p'),cohort=data.transferSummary[0];
    p.textContent='预测日期 '+cohort.from+' 至 '+cohort.through+'，另有 '+(cohort.pending?.length??0)+' 个日期待五日收盘。';
    item.append(p);
  }
  if(data.neuralProgress){
    const g=data.neuralProgress,note=document.createElement('p');
    const state=({training:'训练中',complete:'已结束',time_limit:'已到时间上限',failed:'运行中断'})[g.state]||'等待核实';
    note.textContent='神经网络候选'+state+'，已复算 '+g.completedRefits+' / '+g.totalRefits+' 组。'
      +(g.state==='complete'&&g.score?.rows?'全部历史窗口命中 '+pct(g.score.hits,g.score.rows)+'。':'');
    item.append(note);
  }
  if(data.boltProgress||data.peerProgress){
    const note=document.createElement('p');
    const bolt=data.boltProgress,peer=data.peerProgress;
    const stages={training:'训练中',preparing:'正在准备数据',complete:'已结束',time_limit:'已到时间上限',failed:'运行中断'};
    const lines=[];
    if(bolt){
      lines.push('Chronos 五日方向微调'+(stages[bolt.state]||'等待核实')+'，完成 '+bolt.completed+' / '+bolt.total+' 组。');
      if(bolt.recent) lines.push('近期三个窗口命中 '+pct(bolt.recent.hits,bolt.recent.rows)+'，同样本对照 '+pct(bolt.recent.hits-bolt.recent.netHits,bolt.recent.rows)+'。');
      if(bolt.additional) lines.push('其余五个窗口命中 '+pct(bolt.additional.hits,bolt.additional.rows)+'。');
    }
    if(peer){
      lines.push('股票联动与财报模型'+(stages[peer.state]||'等待核实')+'，已完成 '+peer.completed+' 轮，每轮 '+peer.folds+' 组。');
      if(peer.common) lines.push('完整模型在共同历史窗口命中 '+pct(peer.common.hits,peer.common.rows)+'。');
      if(peer.recent) lines.push('近期三个窗口命中 '+pct(peer.recent.hits,peer.recent.rows)+'，同期日历模型为 '+pct(peer.recent.hits-peer.recent.netHits,peer.recent.rows)+'。');
    }
    note.textContent=lines.join('');
    item.append(note);
  }

  if(data.recoverySummary){
    const r=data.recoverySummary,note=document.createElement('p');
    note.textContent='直接比较两家行情源的复权数据，缺失股票通过 '+r.accepted+' / '+r.enrolled+' 只，已知股票对照通过 '+r.passed+' / '+r.controls+' 只。';
    item.append(note);
  }
  if(data.factorSummary){
    const r=data.factorSummary,note=document.createElement('p');
    note.textContent='用腾讯原始收盘价和新浪已生效复权因子重新计算，再与 BaoStock 核对，缺失股票通过 '+r.accepted+' / '+r.enrolled+' 只，已知股票对照通过 '+r.passed+' / '+r.controls+' 只。';
    item.append(note);
  }
  if(data.recoveredModels?.length){
    item.append(table('补入核验行情后 · 历年披露股票池',['模型','新增股票','有效样本','对应对照','候选','新增样本命中率'],
      data.recoveredModels.map(r=>[r.model==='calendar-breadth-bag-v1'?'日历与市场宽度':'神经网络',r.added,r.precision.rows.toLocaleString(),
        pct(r.precision.hits-r.precision.netHits,r.precision.rows),pct(r.precision.hits,r.precision.rows),
        r.newEquities?pct(r.newEquities.hits,r.newEquities.rows):'—'])));
  }
  if(data.researchForward?.some(r=>r.rows)){
    const models=['peer-disclosure-bag-v1','neural-breadth-shrink-v1','stable-peer-disclosure-v2'];
    const labels=['股票联动与财报','神经网络','股票联动与财报第二版'];
    item.append(table('研究模型 · 收盘封存后的五日实测',['模型','已结算批次','共同有效记录','方向命中率'],
      data.researchForward.flatMap((r,i)=>r.rows?[[labels[i],r.batches,r.rows.toLocaleString(),pct(r.hits[models[i]],r.rows)]]:[])));
  }
  if(data.expandedTransfer){
    const headers=['股票池','有行情 / 入选股票','有效记录','原模型','日历模型'];
    if(data.stableTransfer) headers.push('联动与财报第二版');
    item.append(table('补齐行情后 · 未参与训练的 ETF 股票池',headers,
      Object.entries(data.expandedTransfer).map(([name,v])=>{
        const base=v.metrics.overall;
        const cells=[name,v.covered+' / '+v.selected,base.rows.toLocaleString(),pct(base.hits-base.netHits,base.rows),pct(base.hits,base.rows)];
        if(data.stableTransfer){
          const test=data.stableTransfer[name]?.precision;
          cells.push(test?.rows===base.rows&&test.hits-test.netHits===base.hits?pct(test.hits,test.rows):'—');
        }
        return cells;
      })));
  }
  if(data.temporalComparisons?.length){
    const details=document.createElement('details'),title=document.createElement('summary');
    title.textContent='市场相似日与多周期神经网络的验证结果';
    details.append(title);
    const groups={common:'共同 18 个历史窗口',recent:'近期三个窗口',annual:'按历年披露重建的股票池'};
    details.append(table('以日历与市场宽度模型为对照',['候选','验证样本','有效记录','对照','候选命中率'],
      data.temporalComparisons.flatMap(m=>m.groups.map(g=>[m.model==='market-analog-pressure-v1'?'市场相似日':'多周期时序网络',
        groups[g.group],g.rows.toLocaleString(),pct(g.hits-g.netHits,g.rows),pct(g.hits,g.rows)]))));
    item.append(details);
  }
  if(data.jointValidation){
    const j=data.jointValidation,details=document.createElement('details'),title=document.createElement('summary');
    title.textContent='五个候选模型与原模型的共同样本比较';
    details.append(title);
    const labels={rank:'原模型',calendar:'日历与市场宽度',peer:'股票联动与财报',neural:'神经网络',analog:'市场相似日',calibration:'方向信号校准'};
    details.append(table(j.origins.toLocaleString()+' 个预测日 · '+j.rows.toLocaleString()+' 条记录',
      ['模型','方向命中率','看涨时命中率','相对原模型的同时 95% 区间（百分点）'],
      Object.entries(j.models).map(([name,m])=>[labels[name]??name,pct(m.hits,j.rows),pct(m.upHits,m.upCalls),
        m.simultaneousDelta?.map(v=>(100*v).toFixed(2)).join(' 至 ')??'基准'])));
    const note=document.createElement('p');note.textContent='区间按预测日期分块抽样，同时比较表中的五个候选。其他试过的模型未计入这项校正。';
    details.append(note);item.append(details);
  }
  if(data.stablePeer){
    const s=data.stablePeer,note=document.createElement('p'),parts=[];
    if(s.common) parts.push('共同历史窗口 '+pct(s.common.hits,s.common.rows));
    if(s.recent) parts.push('近期三个窗口 '+pct(s.recent.hits,s.recent.rows));
    parts.push('通过跨线程逐股复算的窗口 '+s.crossRuntime+' / 2');
    note.textContent='股票联动与财报模型第二版在'+parts.join('，')+'。';item.append(note);
  }
  if(data.freshStudies?.length){
    item.append(table('新增测试期的五日方向命中率',['模型及测试期','有效样本','对照模型','新模型','恒涨','恒跌'],data.freshStudies.map(r=>{
      const p=r.precision;
      const label=({'conditional-stock-rank-v1':'个股相对强弱','index-trend-rank-v1':'指数长期趋势','purged-lambdarank-v1':'分组学习排序','matured-market-vote-v1':'市场方向投票','calendar-breadth-bag-v1':'日历与市场宽度'})[r.version]??r.version;
      return [label+' · '+r.from+' 至 '+r.through,p.rows.toLocaleString(),pct(p.hits-p.netHits,p.rows),pct(p.hits,p.rows),pct(r.up,p.rows),pct(p.rows-r.up,p.rows)];
    })));
  }
  if(data.cadenceSummary){
    const c=data.cadenceSummary,note=document.createElement('p');
    const rows=Object.entries(c.groups??{}).filter(([,g])=>g.windows===g.planned&&g.daily?.rows&&g.weekly?.rows)
      .map(([label,g])=>[label==='common'?'共同历史窗口':'近期三个窗口',g.daily.rows.toLocaleString(),
        pct(g.daily.hits-g.daily.netHits,g.daily.rows),pct(g.weekly.hits,g.weekly.rows),pct(g.daily.hits,g.daily.rows)]);
    note.textContent='重训频率对照已复算 '+c.completed+' / '+(c.total??'—')+' 个预测日期。';
    item.append(note);
    if(rows.length) item.append(table('同一模型的重训间隔',['测试期','有效样本','35 日','5 日','每日'],rows));
  }
  if(data.vintageSummary?.length){
    item.append(table('2013 年年报股票池 · 后续十个年度的独立检验',['模型','有行情 / 入选股票','有效样本','原模型','新模型'],
      data.vintageSummary.map(v=>[v.model==='calendar-breadth-bag-v1'?'日历与市场宽度':'神经网络',
        v.archived+' / '+v.selected,v.precision.rows.toLocaleString(),
        pct(v.precision.hits-v.precision.netHits,v.precision.rows),pct(v.precision.hits,v.precision.rows)])));
  }
  if(data.disclosedSummary?.length){
    const names={'calendar-breadth-bag-v1':'日历与市场宽度','neural-breadth-shrink-v1':'神经网络','calendar-daily':'每日重训'};
    item.append(table('按各年已披露持仓重建股票池 · 五日方向检验',['模型','预测日期数','可评分 / 股票日期','对应对照','候选'],
      data.disclosedSummary.map(v=>[names[v.model],v.dates.toLocaleString(),v.precision.rows.toLocaleString()+' / '+v.coverage.possible.toLocaleString(),
        pct(v.precision.hits-v.precision.netHits,v.precision.rows),pct(v.precision.hits,v.precision.rows)])));
    const note=document.createElement('p');
    note.textContent='股票名单在各年基金年报公开后更新。可评分记录要求行情完整，且五日涨跌幅非零。每日重训与同一个模型每 35 个预测日重训的结果比较。';
    item.append(note);
  }
  if(data.recentComparison?.length){
    item.append(table('近期新增日期 · 两个模型逐股对照',['预测日期','有效样本','原模型','分组学习排序','市场方向投票','恒涨','恒跌'],
      data.recentComparison.map(r=>[r.from+' 至 '+r.through,r.rows.toLocaleString(),pct(r.control,r.rows),pct(r.boost,r.rows),
        pct(r.vote,r.rows),pct(r.up,r.rows),pct(r.rows-r.up,r.rows)])));
  }
  const forward=data.learnedForward;
  if(forward?.rows){
    item.append(table('封存后到期 · 五日方向实测',['共同样本','原模型','分组学习排序','市场方向投票','恒涨','恒跌'],
      [[forward.rows.toLocaleString(),...['conditional-stock-rank-v1','purged-lambdarank-v1','matured-market-vote-v1'].map(id=>pct(forward.hits[id],forward.rows)),
        pct(forward.up,forward.rows),pct(forward.rows-forward.up,forward.rows)]]));
  }else if(data.boostStudy?.frozen&&data.voteStudy?.frozen){
    const note=document.createElement('p');
    note.textContent='两组候选的本批预测已封存，目标收盘日为 '+data.voteStudy.frozen.due+'。当前还没有共同到期的可计分样本。';
    item.append(note);
  }
  if(data.boostStudy?.ordering){
    const result=data.boostStudy.ordering, note=document.createElement('p');
    note.textContent='在相同的 '+result.origins.toLocaleString()+' 个历史交易日起点，分组学习把后来上涨的股票排在下跌股票前面的得分为 '+pct(result.primary,1)+'，原排序模型为 '+pct(result.control,1)+'。';
    item.append(note);
  }
  const ranking=data.rankStudy?.transitionComparison?.ranking;
  if(ranking){
    const line=document.createElement('p'),live=data.rankStudy.live?.ranking,interval=data.rankStudy.ordering?.deltaInterval;
    line.textContent='在同一天配对一只后来上涨的股票和一只下跌的股票，个股相对强弱模型把上涨股票排在前面的得分为 '+
      pct(ranking.primary,1)+'，对照为 '+pct(ranking.control,1)+'。按 '+ranking.origins.toLocaleString()+' 个起点等权统计，同分各计半次。'+
      (interval?'按连续交易日分块估算，差值的 95% 区间为 '+interval.map(x=>(100*x).toFixed(2)).join(' 至 ')+' 个百分点。':'')+
      (live?'到期前瞻样本的排序得分为 '+pct(live.primary,1)+'。':'前瞻排序等待到期核算。');
    item.append(line);
  }
  item.append(table('相同股票和日期的测试结果',['组合','方向命中','看涨时命中','前瞻已核算'],versions.map(([name,v])=>{
    if(!v)return [name,'待检验','—','—'];
    const a=v.methods.ensemble;
    return [name,pct(a.hits,a.rows),pct(a.upHits,a.upCalls),v.live.batches?pct(v.live.hits,v.live.rows):'尚未到期'];
  })));
  const filing=data.filingStudy, comparison=filing?.filingComparison;
  if(comparison){
    const steps=[['旧版 · 每窗口训练一次',comparison.previous],['旧版 · 每 35 个起点重训',comparison.matched.exposure_control],
      ['统一训练与预测的市场敞口',comparison.matched.unit_residuals],['叠加已到期样本校准',comparison.matched.past_calibration],
      ['叠加已披露财报',comparison.matched.financial_calibration]];
    const transition=data.transitionStudy?.transitionComparison;
    if(transition) steps.push(['相似盘面 · 市场整体',transition.matched.observed_market],['相似盘面 · 按个股分组',transition.matched.observed_groups]);
    const path=data.pathStudy?.transitionComparison;
    if(path) steps.push(['市场宽度路径 · 固定组合',path.matched.ensemble]);
    const curve=data.curveStudy?.transitionComparison;
    if(curve) steps.push(['加入股指期货价差',curve.matched.ensemble]);
    if(data.rankStudy) steps.push(['同日价格与量能排序',data.rankStudy.transitionComparison.matched.relative_rank],
      ['加入个股市场敏感度',data.rankStudy.transitionComparison.matched.ensemble]);
    if(data.trendStudy) steps.push(['加入指数长期趋势',data.trendStudy.transitionComparison.matched.ensemble]);
    if(data.boostStudy) steps.push(['分组学习排序',data.boostStudy.transitionComparison.matched.boost_rank],
      ['分组学习排序加市场校准',data.boostStudy.transitionComparison.matched.ensemble]);
    if(data.voteStudy) steps.push(['全市场方向投票',data.voteStudy.transitionComparison.matched.global_vote],
      ['按市况调整方向投票',data.voteStudy.transitionComparison.matched.ensemble]);
    item.append(table(comparison.matchedPeriods+' 个历史窗口 · '+comparison.matchedOrigins.toLocaleString()+' 个预测起点',
      ['训练方法','命中数 / 样本数','方向命中','看涨时命中'],steps.map(([name,r])=>[name,r.hits.toLocaleString()+' / '+r.rows.toLocaleString(),pct(r.hits,r.rows),pct(r.upHits,r.upCalls)])));
    const note=document.createElement('p');
    note.textContent='财报取公告、更新和入库三者最晚日期。历史可预测样本中 '+pct(comparison.matchedFilingSupport,comparison.forecastable)+
      ' 有可用财报，缺少财报的股票也参与预测。';
    item.append(note);
    item.append(table('新增历史短窗',['预测起点','财报校准','相似盘面分组','市场宽度路径','股指期货价差'],comparison.extraPeriods.map(p=>{
      const other=transition?.extraPeriods.find(q=>q.start===p.start);
      const move=path?.extraPeriods.find(q=>q.start===p.start);
      const futures=curve?.extraPeriods.find(q=>q.start===p.start);
      return [p.start+' 至 '+p.end,pct(p.hits,p.rows),other?pct(other.hits,other.rows):'待检验',move?pct(move.hits,move.rows):'待检验',futures?pct(futures.hits,futures.rows):'待检验'];
    })));
    for(const [name,model] of [['财报校准',filing],['相似盘面分组',data.transitionStudy]]){
      const ci=model?.historicalPrecision;
      if(!ci)continue;
      const line=document.createElement('p');
      line.textContent=name+'在 '+ci.periods+' 个窗口中有 '+ci.better+' 个超过旧模型，'+ci.atTarget+' 个达到 60%。按每个窗口十个起点分块估算，合计命中率的 95% 区间为 '+
        ci.rateInterval.map(x=>pct(x,1)).join(' 至 ')+'。';
      item.append(line);
    }
  }
  const early=data.earlyPathStudy;
  if(early){
    item.append(table('2009–2011 年独立历史复核',['预测年份','有效样本','相似盘面分组','市场宽度路径','恒涨','恒跌'],
      early.years.map(p=>[p.start.slice(0,4),p.primary.rows.toLocaleString(),pct(p.control.hits,p.control.rows),
        pct(p.primary.hits,p.primary.rows),pct(p.primary.up,p.primary.rows),pct(p.primary.rows-p.primary.up,p.primary.rows)])));
    const note=document.createElement('p');
    note.textContent='按当前股票池回溯，有 '+early.archived+' 只能取得早期数据，'+early.later+' 只在测试期后上市，'+
      early.unresolved+' 只缺少可核实档案。三个年度共 '+early.origins+' 个预测起点，市场宽度路径模型合计命中 '+pct(early.precision.hits,early.precision.rows)+'。';item.append(note);
  }
  const challenge=data.curveChallenge;
  if(challenge){
    item.append(table('股指期货价差的新增测试期',['预测起点','有效样本','市场宽度路径','加入期货数据'],challenge.years.map(p=>[
      p.start+' 至 '+p.end,p.primary.rows.toLocaleString(),pct(p.control.hits,p.control.rows),pct(p.primary.hits,p.primary.rows)])));
    const audit=data.curveStudy?.futuresData;
    if(audit){
      const note=document.createElement('p');
      note.textContent='中金所 IF 合约行情覆盖 '+audit.first+' 至 '+audit.last+'，共 '+audit.sessions.toLocaleString()+' 个交易日。期货数据滞后一个交易日。';
      item.append(note);
    }
  }
  if(stockMargin){
    const coverage=document.createElement('p');
    coverage.textContent='当前 '+stockMargin.requested+' 只股票中，'+stockMargin.stockMarginCoverage+' 只有可用的滞后个股融资余额占比。其余股票也计入方向检验。';
    item.append(coverage);
  }
  for(const paired of [data.pairedDirectionScores,data.expandedDirectionScores,data.macroDirectionScores,data.filingDirectionScores,data.transitionDirectionScores,data.pathDirectionScores,data.curveDirectionScores,data.rankDirectionScores,data.trendDirectionScores,data.boostDirectionScores,data.voteDirectionScores].filter(s=>s?.batches)){
    const versionsById={'crossmarket-nested-v1':'跨市场','crossmarket-margin-v1':'市场两融','stock-margin-nested-v1':'个股两融','crossmarket-adaptive-v1':'滚动校准',
      'price-peer-regime-v1':'联动分组','index-session-pressure-v1':'指数盘面','online-two-horizon-v1':'双周期在线','temporal-stock-market-v1':'时序神经网络',
      'macro-regime-pooling-v1':'宏观市场状态','macro-return-distribution-v1':'收益分布','domestic-fund-leadership-v1':'境内 ETF 强弱','macro-direction-selection-v1':'按方向命中选权重',
      'fixed-market-exposure-v1':'统一市场敞口（锁定复验）','filing-calibration-v1':'财报校准','breadth-transition-v1':'相似盘面分组','breadth-path-mixture-v1':'市场宽度路径','if-curve-breadth-v1':'股指期货价差',
      'conditional-stock-rank-v1':'个股相对强弱','index-trend-rank-v1':'指数长期趋势','purged-lambdarank-v1':'分组学习排序','matured-market-vote-v1':'市场方向投票'};
    const line=document.createElement('p');
    line.textContent='前瞻同股票同起点对照 · '+paired.batches+' 批，'+paired.rows+' 条可评分非平盘样本，'+
      Object.entries(paired.hits).map(([id,h])=>versionsById[id]+' '+pct(h,paired.rows)).join('，')+
      '。恒跌 '+pct(paired.rows-paired.up,paired.rows)+'，恒涨 '+pct(paired.up,paired.rows)+'；平盘 '+paired.flat+' 条，缺少可比数据 '+paired.unpaired+' 条。';
    item.append(line);
  }
  const details=document.createElement('details');
  details.open=document.querySelector('.model-comparison details')?.open||false;
  const summary=document.createElement('summary');summary.textContent='查看候选模型、各测试期和封存记录';details.append(summary);
  const names={domestic_ridge:'境内岭回归',cross_ridge:'跨市场岭回归',market_tree:'市场提升树',analogue:'相似行情',stock_tree:'个股分类树',
    stock_prior:'个股历史涨跌',market_prior:'市场历史涨跌与个股偏离',online_fast:'短期加权回归',online_slow:'长期加权回归',
    online_analogue:'滚动相似行情',online_short:'一日辅助判断',online_prior:'近期上涨比例',
    sequence_market:'市场序列',sequence_relative:'市场与个股偏离',sequence_direct:'联合序列分类',
    state_domestic:'境内市场状态',state_global:'跨资产市场状态',state_relative:'跨资产与个股修正',seasonal:'日历效应',
    state_funds:'ETF 市场状态',funds_relative:'ETF 与个股修正',dist_unconditional:'历史收益分布',dist_domestic:'境内条件分布',
    dist_global:'跨资产条件分布',dist_market:'跨资产分布与共同市场敞口',up_control:'恒涨对照',down_control:'恒跌对照',
    exposure_control:'相同重训频率的敞口对照',unit_residuals:'统一残差敞口',past_calibration:'已到期样本校准',financial_calibration:'加入已披露财报',
    observed_market:'相似盘面整体上涨比例',observed_groups:'相似盘面内个股分组',transition_control:'上轮相似盘面复验',
    regime_market:'普涨与普跌概率',regime_groups:'市场状态下的个股分组',relative_rank:'同日量价排序',risk_rank:'个股市场敏感度与排序',
    rank_control:'已锁定的个股排序对照',trend_market:'指数长期走势',trend_rank:'长期走势调整后的方向',boost_rank:'分组学习排序',calibrated_rank:'排序与市场校准',global_vote:'全市场投票',regime_vote:'按市况投票',ensemble:'最终模型'};
  const headers=['模型',...versions.map(([n])=>n)];
  details.append(table('候选模型命中率',headers,Object.entries(names).map(([key,name])=>[name,...versions.map(([,v])=>v?.methods[key]?pct(v.methods[key].hits,v.methods[key].rows):'—')])));
  details.append(table('原三个测试段',['预测起点',...headers.slice(1),'恒跌'],
    study.folds.map((p,i)=>[p.start+' 至 '+p.end,...versions.map(([,v])=>v?.folds[i]?pct(v.folds[i].hits,v.folds[i].rows):'—'),pct(p.rows-p.up,p.rows)])));
  const periods=new Map();
  for(const [,v] of versions) for(const p of v?.periods||[]) periods.set(p.start,p);
  details.append(table('另外复核的历史时期',['预测起点',...headers.slice(1),'恒跌'],Array.from(periods.values()).sort((a,b)=>a.start.localeCompare(b.start)).map(p=>[p.start+' 至 '+p.end,
    ...versions.map(([,v])=>{const q=v?.periods.find(r=>r.start===p.start);return q?pct(q.hits,q.rows):'—'}),pct(p.rows-p.up,p.rows)])));
  for(const [name,v] of versions){
    if(!v) continue;
    const a=v.methods.ensemble,line=document.createElement('p');
    line.textContent=name+'命中 '+a.hits.toLocaleString()+' / '+a.rows.toLocaleString()+'，看涨命中 '+a.upHits.toLocaleString()+' / '+a.upCalls.toLocaleString()+
      '。按连续十个预测日重采样的 95% 区间 '+v.interval.map(x=>pct(x,1)).join(' 至 ')+'。'+
      (v.frozen?'已封存 '+v.frozen.stocks+' 只，目标收盘日 '+v.frozen.due+'。':'本批次尚无封存记录。')+
      (v.live.batches?'到期命中 '+v.live.hits+' / '+v.live.rows+'，缺少可比收盘 '+v.live.unscored+' 条。':'');
    details.append(line);
  }
  item.append(details);
  return item;
}

let updating = false;
let nextUpdate;
let initialScroll=true;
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
      crossmarketCard(data),directionCard(data.directionStudy),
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
    if(initialScroll && location.hash==='#model-accuracy'){
      document.getElementById('model-accuracy')?.scrollIntoView();
    }
    initialScroll=false;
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
