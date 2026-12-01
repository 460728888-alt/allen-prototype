import fs from 'node:fs';
import {collectOfficialFilings} from '../official-filing-source.js';
const symbols = ['600036.SS', '600519.SS', '688981.SS', '000858.SZ', '300750.SZ', '301029.SZ'];
const bundles = {};
for (const symbol of symbols) {
  const b = JSON.parse(fs.readFileSync(new URL('../data/research/' + symbol + '.json', import.meta.url), 'utf8'));
  if (b.symbol === symbol) bundles[symbol] = b;
}
const resultOfficial = collectOfficialFilings(bundles, symbols, {deadline: Date.now() + 40000});
async function thirdPartyIndex(symbol) {
  const report = bundles[symbol]?.financial?.reports?.[0];
  const date = report?.noticeDate;
  if (!date) return {state:'not_requested'};
  const query = new URLSearchParams({sr:'-1', page_size:'30', page_index:'1', ann_type:'A',
    client_source:'web',f_node:'0',s_node:'0',stock_list:symbol.slice(0,6),begin_time:date,end_time:date});
  const response = await fetch('https://np-anotice-stock.eastmoney.com/api/security/ann?'+query,
    {signal:AbortSignal.timeout(6000),headers:{Accept:'application/json','User-Agent':'Mozilla/5.0 AllenPersonalResearch/1',
      Referer:'https://data.eastmoney.com/'}});
  if (!response.ok) throw Error('http_'+response.status);
  const payload = (await response.json()).data;
  if (!Array.isArray(payload?.list)) throw Error('announcement_format');
  const matched = payload.list.filter(x=>x.codes?.some(c=>String(c.stock_code)===symbol.slice(0,6)
    && String(c.market_code)===(symbol.endsWith('.SS')?'1':'0'))).slice(0,8).map(x=>({
      article:x.art_code, title:x.title_ch||x.title, day:x.notice_date, displayTime:x.display_time
    }));
  return {state:'received', total:payload.total_hits, returned:payload.list.length, matched};
}
const alternate = Promise.allSettled(symbols.map(thirdPartyIndex));
const coverage = await resultOfficial;
const mirrors = Object.fromEntries((await alternate).map((out,i)=>[symbols[i],out.status==='fulfilled'?out.value:
  {state:'failed', reason:out.reason?.cause?.code||out.reason?.name||'unknown'}]));
const result = {coverage, mirrors, bySymbol: Object.fromEntries(symbols.map(symbol => [symbol, bundles[symbol]?.financial?.reports.slice(0, 2).map(r =>
  ({period: r.reportDate, notice: r.noticeDate, state: r.officialFilingState, filing: r.officialFiling}))]))};
fs.mkdirSync('official-filing-evidence', {recursive: false});
fs.writeFileSync('official-filing-evidence/probe.json', JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
console.log('OFFICIAL_FILING_PROBE ' + JSON.stringify(result));
