const form = document.querySelector('#forecast');
const status = document.querySelector('#status');
const result = document.querySelector('#result');
const button = form.querySelector('button');

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  const symbol = new FormData(form).get('symbol');
  const field = form.elements.namedItem('symbol');
  button.disabled = true;
  field.disabled = true;
  result.replaceChildren();
  document.querySelector('#study').hidden=true;
  document.querySelector('#rawHeading').hidden=true;
  status.textContent = '正在本机计算…';
  try {
    const url = './workstation/chronos?symbol=' + encodeURIComponent(symbol);
    const deadline = performance.now() + 120000;
    let response;
    for (;;) {
      response = await fetch(url, {cache:'no-store'});
      if (response.status !== 429) break;
      if (performance.now() >= deadline) throw Error('已等待两分钟，模型仍在处理其他预测。请稍后再试。');
      status.textContent = '另一项预测正在运行。' + symbol + ' 将在模型空闲后自动重试…';
      const seconds = Number(response.headers.get('Retry-After')) || 3;
      await new Promise(done => setTimeout(done,Math.max(1, Math.min(10,seconds))*1000));
      status.textContent = '正在等待本机计算 ' + symbol + '…';
    }
    if (response.status === 404) throw Error('本机尚无该股票的日线档案。');
    if (response.status === 422) throw Error('该股票的交易日线未通过完整性或新鲜度检查，已暂停预测。');
    if (!response.ok) throw Error('本机模型暂不可用。');
    const forecast = await response.json();
    const five=forecast.fiveDayStudy, tree=forecast.lightgbmFive;
    document.querySelector('#chronosStudy').textContent=five?'Chronos 调整后中位数 '+five.medianPrice+' 元，研究区间 '+five.q10+'–'+five.q90+' 元。':'五日调整版需要连续 200 个交易日。';
    document.querySelector('#treeStudy').textContent=tree?'LightGBM 方向模型判断'+({up:'上涨',down:'下跌',flat:'持平'}[tree.direction])+
      (tree.weight===0?'。独立的收益预测采用持平基准。':'。收益模型估计 '+tree.expectedReturnPct+'%。'):'当前行情批次的 LightGBM 模型尚未就绪。';
    document.querySelector('#study').hidden=false;
    const rank=forecast.stockRank,rankLine=document.querySelector('#stockRank');
    rankLine.hidden=!rank;
    rankLine.textContent=rank?'个股相对强弱排名 '+(rank.first===rank.last?'第 '+rank.first+' 名':'并列第 '+rank.first+' 名（至第 '+rank.last+' 名）')+
      ' / '+rank.stocks.toLocaleString()+' 只。预测起点 '+rank.origin+'，目标收盘 '+rank.due+'。':'';
    document.querySelector('#breadthStudy').textContent=forecast.breadthDirection?
      '量价与市场宽度实验模型判断'+({up:'上涨',down:'下跌'}[forecast.breadthDirection])+'。60% 命中率目标正在验证。':
      '本批次尚无该股票的量价与市场宽度预测。';
    document.querySelector('#crossStudy').textContent=forecast.crossmarketDirection?
      '跨市场组合实验判断'+({up:'上涨',down:'下跌'}[forecast.crossmarketDirection])+'。'+
      (forecast.marginDirection?'加入两融数据后判断'+({up:'上涨',down:'下跌'}[forecast.marginDirection])+'。':'')+
      (forecast.stockMarginDirection?'再加个股两融后判断'+({up:'上涨',down:'下跌'}[forecast.stockMarginDirection])+'。':'')+
      (forecast.adaptiveDirection?'滚动校准判断'+({up:'上涨',down:'下跌'}[forecast.adaptiveDirection])+'。':'')+
      [['联动分组',forecast.peerDirection],['指数盘面',forecast.flowDirection],['双周期在线',forecast.onlineDirection],['时序神经网络',forecast.sequenceDirection],
       ['宏观市场状态',forecast.regimeDirection],['收益分布',forecast.distributionDirection],['境内 ETF 强弱',forecast.fundDirection],['按方向命中选权重',forecast.hitDirection],
       ['统一市场敞口（研究候选）',forecast.exposureDirection],['财报校准',forecast.filingDirection],['相似盘面分组',forecast.transitionDirection],['市场宽度路径',forecast.pathDirection],['股指期货价差',forecast.curveDirection],
       ['个股相对强弱',forecast.rankDirection],['指数长期趋势',forecast.trendDirection],['分组学习排序',forecast.boostDirection],['市场方向投票',forecast.voteDirection],['日历与市场宽度（盘前已封存）',forecast.calendarDirection]]
        .filter(([,value])=>value).map(([name,value])=>name+'判断'+({up:'上涨',down:'下跌'}[value])+'。').join('')+
      '各模型的历史成绩和前瞻核验可在下方查看。':
      '本批次尚无该股票的跨市场组合预测。';
    document.querySelector('#rawHeading').hidden=false;
    status.textContent = forecast.symbol + ' · 数据截止 ' + forecast.dataThrough + ' · ' + forecast.model
      + (forecast.device === 'cuda' ? ' · GPU（CUDA）' : ' · CPU');
    for (const row of forecast.horizons) {
      const item = document.createElement('li');
      item.textContent = row.days + ' 日中位数 ' + row.medianPrice + ' 元，分位区间 ' + row.lowPrice + '–' + row.highPrice + ' 元';
      result.append(item);
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
    field.disabled = false;
  }
});
