const priceFields = new Set(['open', 'high', 'low', 'close']);
const states = ['match', 'mismatch', 'request_failed', 'unverified'];
const fieldLabels = {open:'开盘', high:'最高', low:'最低', close:'收盘'};
const stateLabels = {match:'日线四价已对价', mismatch:'两来源有差异', request_failed:'第二来源请求失败', unverified:'第二来源待核验'};

export function candidatePriceLabel(stock) {
  return stateLabels[stock?.priceAudit?.state] || '单一来源 · 待独立核价';
}

export function carryCandidatePriceAudit(canonical, stock) {
  const audit = canonical?.priceAudit;
  if (!audit || canonical.symbol !== stock?.symbol || canonical.generatedAt !== stock.generatedAt || canonical.dataThrough !== stock.dataThrough) return stock;
  if (audit.state !== 'mismatch') return {...stock, priceAudit:audit};
  return {...stock, priceAudit:audit, levels:null, profile:null, structure:null, observation:false,
    data:{...stock.data, state:'insufficient', complete:false,
      reasons:[...new Set([...(Array.isArray(stock.data?.reasons) ? stock.data.reasons : []), audit.reason])],
      sourceIntegrity:{state:'quarantined', code:'independent_candidate_ohlc_mismatch'}}};
}

export function applyCandidatePriceAudit(status, market, index, now = new Date()) {
  const unchanged = {status, market, audit:null};
  const source = index?.dailyPriceCheck;
  const time = Date.parse(source?.checkedAt), generated = Date.parse(market?.generatedAt);
  if (!['ok','partial'].includes(status?.state) || !Array.isArray(market?.stocks) || !['ok','partial'].includes(index?.state)
      || source?.schema !== 1 || source.source !== 'Tencent' || status.generatedAt !== market.generatedAt
      || source.marketGeneratedAt !== market.generatedAt || index.marketGeneratedAt !== market.generatedAt
      || source.priceDataThrough !== market.dataThrough || index.priceDataThrough !== market.dataThrough
      || status.dataThrough !== market.dataThrough || !market.dataThrough
      || !Number.isFinite(generated) || !Number.isFinite(time) || time < generated || time > now.getTime()+5000
      || !source.rows || Array.isArray(source.rows) || Object.entries(source.rows).length > 18) return unchanged;

  const counters = Object.fromEntries(states.map(state => [state, 0])), failures = [];
  const stocks = market.stocks.map(stock => {
    const row = source.rows[stock?.symbol];
    if (!row || stock.data?.state !== 'ok' || stock.dataThrough !== market.dataThrough ||
        !states.includes(row.state) || (row.date != null && row.date !== market.dataThrough)) return stock;
    const fields = Array.isArray(row.fields) ? [...new Set(row.fields.filter(field => priceFields.has(field)))] : [];
    if ((row.state === 'match' || row.state === 'mismatch') && row.date !== market.dataThrough) return stock;
    if (row.state === 'mismatch' && !fields.length) return stock;
    counters[row.state]++;
    const reason = row.state === 'mismatch' ?
      '当天'+fields.map(field => fieldLabels[field]).join('、')+'与腾讯日线不一致，已暂停该股当前判断。' :
      stateLabels[row.state];
    const priceAudit = {state:row.state, reason, date:market.dataThrough, checkedAt:source.checkedAt, fields};
    if (row.state === 'mismatch') failures.push({symbol:stock.symbol, state:'insufficient', code:'independent_candidate_ohlc_mismatch', message:reason});
    return carryCandidatePriceAudit({...stock, priceAudit}, stock);
  });
  const audit = {date:market.dataThrough, checkedAt:source.checkedAt, ...counters, sampled:Object.values(counters).reduce((a,b)=>a+b,0)};
  if (!audit.sampled) return unchanged;
  if (!failures.length) return {status, market:{...market, stocks}, audit};

  const usable = stocks.filter(stock => stock?.data?.state === 'ok').length;
  return {market:{...market, stocks}, audit, status:{
    ...status, state:usable ? 'partial' : 'failed',
    coverage:{...status.coverage, usable, insufficient:stocks.filter(stock => stock?.data?.state === 'insufficient').length,
      observations:stocks.filter(stock => stock?.data?.state === 'ok' && stock.observation === true).length},
    failures:[...(status.failures || []), ...failures],
    sourceFailures:[...(status.sourceFailures || []), {source:'重点候选独立核价', code:'independent_candidate_ohlc_mismatch',
      message:'已暂停 '+failures.length+' 只日线四价与第二来源不一致的候选。'}]
  }};
}
