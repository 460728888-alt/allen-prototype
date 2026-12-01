import { chooseOfficialFiling, filingKind, officialFilingSymbol, officialIssuerDirectory, validDay } from './official-filing.js';

const base = 'https://www.cninfo.com.cn', supported = state => ['matched', 'ambiguous', 'date_disagreement', 'not_matched', 'failed', 'not_requested'].includes(state);
const shiftDay = (day, offset) => new Date(Date.parse(day + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const todayShanghai = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

async function request(path, { fetchImpl, clock, deadline }, form = null) {
  const time = deadline - clock();
  if (!(time > 0)) throw Error('time_budget');
  let response;
  try { response = await fetchImpl(base + path, {
    method: form ? 'POST' : 'GET', signal: AbortSignal.timeout(Math.max(1, Math.min(time, form ? 6000 : 11000))),
    headers: {
      Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 AllenPublicResearch/1',
      Referer: 'https://www.cninfo.com.cn/new/commonUrl/pageOfSearch?url=disclosure/list/search',
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Origin: base,
        'X-Requested-With': 'XMLHttpRequest' } : {}),
    }, ...(form ? { body: new URLSearchParams(form) } : {}),
  });
  } catch (error) { throw Error('network_' + (error.cause?.code || error.name || 'unknown')); }
  if (!response.ok) throw Error('http_' + response.status);
  const payload = await response.json();
  return { payload, observedAt: new Date(clock()).toISOString() };
}

function reportLookup(symbol, orgId, report, clock) {
  const sh = symbol.endsWith('.SS'), kind = filingKind(report.reportDate), date = report.noticeDate;
  if (!kind || !validDay(date) || date <= report.reportDate) return null;
  const start = shiftDay(date, -3), end = shiftDay(date, 3), now = todayShanghai(clock());
  if (date > now) return null;
  return {
    pageNum: '1', pageSize: '50', column: sh ? 'sse' : 'szse', tabName: 'fulltext', plate: '',
    stock: symbol.slice(0, 6) + ',' + orgId, searchkey: '', secid: '', category: kind.category,
    trade: '', seDate: start + '~' + (end > now ? now : end), sortName: '', sortType: '', isHLtitle: 'false',
  };
}

export async function collectOfficialFilings(bundles, symbols, options) {
  const { deadline, clock = Date.now, fetchImpl = globalThis.fetch } = options;
  const scope = { provider: '巨潮资讯', selectedSymbols: 0, withMatched: 0, requestedReports: 0,
    states: {}, errors: [], matchedReports: [], reportLimitPerSymbol: 2, checkedBody: false };
  const selected = [...new Set(symbols)].filter(symbol => officialFilingSymbol(symbol)
    && bundles[symbol]?.symbol === symbol && bundles[symbol].financial?.reports?.length).slice(0, 16);
  scope.selectedSymbols = selected.length;
  if (!selected.length) return scope;
  const counts = (symbol, report, result, error = null) => {
    const state = supported(result.state) ? result.state : 'failed';
    report.officialFilingState = state;
    if (state === 'matched') {
      report.officialFiling = result.filing;
      scope.matchedReports.push({symbol, reportDate: report.reportDate, id: result.filing.id});
    }
    scope.states[state] = (scope.states[state] || 0) + 1;
    if (error) scope.errors.push({ symbol, reportDate: report.reportDate, code: String(error.message).slice(0, 120) });
  };
  const settings = { fetchImpl, deadline, clock };
  let directory;
  try {
    const { payload } = await request('/new/data/szse_stock.json', settings);
    directory = officialIssuerDirectory(payload, selected);
  } catch (error) {
    for (const symbol of selected) for (const report of bundles[symbol].financial.reports.slice(0, 2)) counts(symbol, report, { state: 'failed' }, error);
    return scope;
  }
  let next = 0;
  async function worker() {
    while (next < selected.length) {
      const symbol = selected[next++], orgId = directory.get(symbol);
      let matched = false;
      for (const report of bundles[symbol].financial.reports.slice(0, 2)) {
        const form = orgId ? reportLookup(symbol, orgId, report, clock) : null;
        if (!orgId || !form) { counts(symbol, report, { state: 'failed' }, Error(orgId ? 'invalid_report_date' : 'issuer_id_not_verified')); continue; }
        if (clock() >= deadline) { counts(symbol, report, { state: 'not_requested' }); continue; }
        try {
          scope.requestedReports++;
          const { payload, observedAt } = await request('/new/hisAnnouncement/query', settings, form);
          if (!Array.isArray(payload?.announcements) && !(payload?.announcements === null && payload?.totalRecordNum === 0)) throw Error('disclosure_search_format');
          if (payload.hasMore !== false && !(typeof payload.totalRecordNum === 'number'
            && payload.totalRecordNum <= (payload.announcements?.length ?? 0))) throw Error('disclosure_search_incomplete');
          const result = chooseOfficialFiling(payload.announcements ?? [], {
            symbol, orgId, observedAt, reportDate: report.reportDate, noticeDate: report.noticeDate,
          });
          counts(symbol, report, result);
          if (result.state === 'matched') matched = true;
        } catch (error) { counts(symbol, report, { state: 'failed' }, error); }
      }
      if (matched) scope.withMatched++;
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, selected.length) }, worker));
  scope.matchedReports.sort((a,b)=>a.symbol.localeCompare(b.symbol)||b.reportDate.localeCompare(a.reportDate));
  return scope;
}
