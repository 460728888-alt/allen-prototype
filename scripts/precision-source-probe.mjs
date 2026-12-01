// Read-only check of independent, raw-price daily bars for a few known examples.
const codes = ['300750.SZ', '002384.SZ', '600276.SS', '000858.SZ'];
const through = '2026-12-01', from = '2026-11-25';
const csvDay = /^\d{4}-\d{2}-\d{2}$/;
const knownYahoo = { '300750.SZ': {open: 206, high: 222.96, low: 214.60, close: 220},
  '002384.SZ': {open: 72.55, high: 90.99, low: 86, close: 88.19}};
const host = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get';

function positiveNumber(input) {
  if (typeof input !== 'number' && (typeof input !== 'string' || !input.trim())) return null;
  const value = Number(input);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function checkBars(rows, fields) {
  if (!Array.isArray(rows) || !rows.length) throw Error('requested_unadjusted_day_field_missing');
  const seen = new Set(), values = [];
  for (const raw of rows) {
    if (!Array.isArray(raw) || !csvDay.test(raw[0])) throw Error('malformed_raw_daily_row');
    const date = raw[0];
    if (date < from || date > through) continue;
    if (seen.has(date)) throw Error('duplicate_session');
    seen.add(date);
    const [open, close, high, low] = fields.map(index => positiveNumber(raw[index]));
    if ([open, close, high, low].some(x => x === null) || high < Math.max(open, close, low)
        || low > Math.min(open, close, high)) throw Error('invalid_raw_ohlc');
    values.push({ date, open, high, low, close });
  }
  const last = values.find(row => row.date === through);
  if (!last) throw Error('requested_session_not_found');
  return { last, validRows: values.length };
}

async function get(url, referer) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: {
    'User-Agent': 'Mozilla/5.0 AllenPublicResearch/1', Accept: '*/*', Referer: referer,
  } });
  if (!r.ok) throw Error('HTTP ' + r.status);
  return r.text();
}

async function tencent(symbol) {
  const code = symbol.endsWith('.SS') ? 'sh' + symbol.slice(0, 6) : 'sz' + symbol.slice(0, 6);
  const varName = 'allen_raw_kline';
  const query = new URLSearchParams({ _var: varName, param: [code, 'day', from, through, '30', ''].join(','),
    r: '0.8205512681390605' });
  const raw = (await get(host + '?' + query, 'https://gu.qq.com/')).trim();
  const body = JSON.parse(raw.startsWith(varName + '=') ? raw.slice(varName.length + 1).replace(/;$/, '') : raw);
  if (body.code !== 0 || !body.data?.[code]) throw Error('provider_symbol_or_status_not_verified');
  return { key: 'day', scale: 'raw', ...checkBars(body.data[code].day, [1, 2, 3, 4]) };
}

async function eastmoney(symbol) {
  const code = symbol.slice(0, 6), secid = (symbol.endsWith('.SS') ? '1.' : '0.') + code;
  const query = new URLSearchParams({ secid, klt: '101', fqt: '0', beg: from.replaceAll('-', ''),
    end: through.replaceAll('-', ''), lmt: '30', fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57', rtntype: '6' });
  const json = JSON.parse(await get('https://push2his.eastmoney.com/api/qt/stock/kline/get?' + query, 'https://quote.eastmoney.com/'));
  const d = json.data;
  if (json.rc !== 0 || d?.code !== code || Number(d.market) !== Number(secid[0]) || !Array.isArray(d.klines))
    throw Error('provider_symbol_or_status_not_verified');
  return { key: 'fqt=0', scale: 'raw', ...checkBars(d.klines.map(x => x.split(',')), [1, 2, 3, 4]) };
}

function rawDiff(a, b) {
  return ['open', 'high', 'low', 'close'].every(key => Math.abs(a[key] - b[key]) <= .005);
}

const results = await Promise.all(codes.map(async symbol => {
  const sources = { tencent, eastmoney }, names = Object.keys(sources);
  const fetched = await Promise.allSettled(names.map(name => sources[name](symbol)));
  const bySource = Object.fromEntries(fetched.map((r, i) => [names[i],
    r.status === 'fulfilled' ? { state: 'valid_raw_sample', ...r.value } : { state: 'not_verified', reason: String(r.reason?.message || r.reason).slice(0, 140) }]));
  const quote = knownYahoo[symbol] ?? null;
  return { symbol, date: through, bySource, frozenYahooInvalid: quote,
    independentAgreement: bySource.tencent.last && bySource.eastmoney.last
      ? rawDiff(bySource.tencent.last, bySource.eastmoney.last) : null };
}));
console.log('OPEN_SOURCE_DATA_PROBE ' + JSON.stringify(results));
