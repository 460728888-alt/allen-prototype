// Honor the audited release without rewriting its raw quotes or archived user records.
export const dailySourceReview = Object.freeze({
  dataThrough: '2026-12-01',
  marketGeneratedAt: '2026-12-01T07:35:17.868Z',
  exchange: 'SZ',
  comparedThrough: '2026-11-27',
  samples: 18,
  checkedDaysPerStock: 20,
  shanghaiMatches: 6,
  shenzhenMismatches: 12,
  missedByOriginalChecks: 6,
  runUrl: 'https://github.com/460728888-alt/allen-prototype/actions/runs/46780739768'
});
const message = '深市行情批次的开盘价与独立来源不一致，当前判断暂停。';

export function reviewQuote(stock) {
  const review = dailySourceReview;
  if (typeof stock?.symbol !== 'string' || !stock.symbol.endsWith('.' + review.exchange) || stock.generatedAt !== review.marketGeneratedAt
      || stock.dataThrough !== review.dataThrough || typeof stock.source?.provider !== 'string' || !stock.source.provider.startsWith('Yahoo Finance / ')) return stock;
  const data = stock.data || {};
  if (data.sourceIntegrity?.state === 'quarantined' || !['ok','insufficient'].includes(data.state)) return stock;
  return {...stock, levels:null, structure:null, profile:null, observation:false, data:{
    ...data, state:'insufficient', complete:false,
    reasons:[...new Set([...(Array.isArray(data.reasons) ? data.reasons : []), message])],
    sourceIntegrity:{state:'quarantined', code:'independent_open_disagreement', comparedThrough:review.comparedThrough}
  }};
}

export function reviewPublishedQuotes(status, market) {
  if (!['ok','partial'].includes(status?.state) || status.generatedAt !== dailySourceReview.marketGeneratedAt
      || market?.generatedAt !== status.generatedAt || market.dataThrough !== dailySourceReview.dataThrough
      || status.dataThrough !== market.dataThrough || !Array.isArray(market.stocks)) return {status,market};
  const failures = [];
  let tagged = 0;
  const stocks = market.stocks.map(stock => {
    const reviewed = reviewQuote(stock);
    if (reviewed === stock) return stock;
    tagged++;
    if (stock.data?.state === 'ok') failures.push({symbol:stock.symbol,state:'insufficient',code:'independent_open_disagreement',message});
    return reviewed;
  });
  if (!tagged) return {status,market};
  const usable = stocks.filter(stock => stock?.data?.state === 'ok').length;
  return {
    market:{...market,stocks},
    status:{...status,state:usable ? 'partial' : 'failed',integrityReviewed:true,
      coverage:{...status.coverage,usable,insufficient:stocks.filter(stock => stock?.data?.state === 'insufficient').length,
        observations:stocks.filter(stock => stock?.data?.state === 'ok' && stock.observation === true).length},
      failures:[...(status.failures || []),...failures],
      sourceFailures:[...(status.sourceFailures || []),{source:'独立行情对照',code:'independent_open_disagreement',message}],
      message:message+' 本次另有 '+failures.length+' 只原可判断股票暂停筛选。'}
  };
}
