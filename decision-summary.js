const finite = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const money = value => value.toFixed(2) + ' 元';
const component = (research, id) => Array.isArray(research.components)
  ? research.components.find(part => part?.id === id)?.value : null;

const periodActions = {
  short:'先观察，等收盘确认',
  medium:'继续观察走势',
  long:'继续跟踪财报'
};

export function describePeriod(item, blocked) {
  if (blocked || !Number.isInteger(item.candidateCount)) {
    return {action:'暂不判断', name:null, detail:blocked ? '等数据更新' : '资料未齐'};
  }
  if (item.candidateCount === 0) return {action:'暂无符合条件', name:null, detail:'这期可以先等'};
  if (!item.top?.symbol || !Object.hasOwn(periodActions, item.id)) {
    return {action:'暂不判断', name:null, detail:'结果待核对'};
  }
  return {action:periodActions[item.id], name:item.top.name || item.top.symbol, detail:null};
}

export function describeCandidate(row, horizon) {
  const {stock, research, stage} = row || {};
  if (!stock?.symbol || research?.state !== 'ok' || (stock.data?.state && stock.data.state !== 'ok')) {
    return {action:'暂停判断', reason:'这只股票的数据需要重新核对。', wait:'等完整行情更新。', stop:'资料不足，先保留原记录。'};
  }

  const original = {
    action:'继续观察',
    reason:research.reason || '已有资料可以复核。',
    wait:research.confirmation || '等待补齐确认条件。',
    stop:research.invalidation || '失效条件待核对。',
    evidence:Array.isArray(research.support) ? research.support[0] : null
  };
  if (research.reviewCandidate !== true) return {
    ...original, action:'先跳过', wait:'当前条件未达到关注门槛，等下次更新再看。'
  };

  if (horizon === 'short') {
    const levels = stock.levels;
    const stop = levels?.invalidation ?? levels?.stop;
    if (levels?.state === 'ok' && levels.dataThrough === stock.dataThrough
      && positive(levels.breakout) && positive(stop)) {
      const triggered = stage?.id === 'trigger';
      return {
        ...original,
        reason:'先前上涨和回调已经达到观察条件。',
        action:triggered ? '条件刚触及，继续等' : '先观察，等收盘确认',
        wait:triggered
          ? '价量条件已触及。再看接下来 1–3 个交易日能否守住 '+money(levels.breakout)+'。'
          : '等收盘达到 '+money(levels.breakout)+'，且当天成交量至少为前 20 个交易日平均的 1.5 倍。达到后还要看接下来 1–3 日能否守住。',
        stop:'若收盘在 '+money(stop)+'或以下，就放下这条机会。'
      };
    }
    return {...original, action:'先观察，等收盘确认'};
  }
  if (horizon === 'medium') {
    const trend = component(research, 'trend');
    return {
      ...original, action:'继续观察走势', reason:'收盘价和 20 日均价均高于 60 日均价。',
      wait:'接着看收盘能否保持在 60 日均价上方，并留意 20 日均价是否仍高于 60 日均价。',
      stop:positive(trend?.ma60)
        ? '若收盘跌到 60 日均价下方（本次 '+money(trend.ma60)+'），或 20 日均价不再高于 60 日均价，就重新判断。'
        : '若收盘跌到 60 日均价下方，或两条均价的关系转弱，就重新判断。'
    };
  }
  if (horizon === 'long') {
    const revenue = component(research, 'revenueGrowth'), profit = component(research, 'profitGrowth');
    return {
      ...original, action:'继续跟踪财报', reason:'近期财报显示有盈利，长期价格达到观察条件。',
      wait:'关注下一份财报，核对公司是否继续盈利，以及价格趋势是否保持。',
      stop:'如果后续财报不再盈利，或原有长期价格条件转弱，就重新判断。',
      evidence:research.reportDate&&finite(revenue)&&finite(profit)
        ? '报告期 '+research.reportDate+'，营收同比 '+revenue.toFixed(1)+'%，净利润同比 '+profit.toFixed(1)+'%。'
        : original.evidence
    };
  }
  return original;
}
