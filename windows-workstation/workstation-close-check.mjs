import {readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const prices = ['open', 'close', 'high', 'low'];
const read = async file => JSON.parse(await readFile(file, 'utf8'));

export function compareClose(detail, market, body) {
  if (!/^(6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(detail.symbol) ||
      detail.dataThrough !== market.dataThrough || detail.generatedAt !== market.generatedAt ||
      detail.data?.complete !== true || detail.data?.state !== 'ok' ||
      detail.currency !== 'CNY' || detail.data.priceBasis !== 'judgment_day_raw') return 'invalid_detail';
  const bar = detail.history?.at(-1);
  if (bar?.date !== market.dataThrough || bar.complete !== true || bar.missingSession ||
      bar.scaleFactor !== 1 || !prices.every(k => Number.isFinite(bar[k]) && bar[k] > 0) ||
      !Number.isSafeInteger(bar.volume) || bar.volume <= 0) return 'invalid_detail';
  const ticker = (detail.symbol.endsWith('.SS') ? 'sh' : 'sz') + detail.symbol.slice(0, 6);
  const days = body?.data?.[ticker]?.day;
  if (body?.code !== 0 || !Array.isArray(days)) return 'unverified';
  const matches = days.filter(row => Array.isArray(row) && row[0] === bar.date);
  if (matches.length !== 1) return 'unverified';
  const fields = matches[0].slice(1, 6);
  if (fields.length !== 5 || !fields.every(x => typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x) && Number(x) > 0)) return 'unverified';
  const [open, close, high, low, lots] = fields.map(Number);
  if (low > Math.min(open, close) || high < Math.max(open, close) || !Number.isSafeInteger(lots)) return 'unverified';
  if (!prices.every((k, i) => Math.round(bar[k] * 100) === Math.round(Number(fields[i]) * 100))) return 'price_mismatch';
  // Tencent publishes whole lots. Allow up to one lot of reporting precision.
  return Math.abs(bar.volume - lots * 100) < 100 ? 'match' : 'volume_mismatch';
}

export function confirmStarVolume(detail, tencent, sina) {
  if (!/^688\d{3}\.SS$/.test(detail.symbol) || !Array.isArray(sina)) return false;
  const bar = detail.history.at(-1);
  const rows = sina.filter(row => row?.day === bar.date);
  const qq = tencent?.data?.['sh' + detail.symbol.slice(0,6)]?.day?.filter(row => row[0] === bar.date);
  if (qq?.length !== 1 || Number(qq[0][5]) !== bar.volume || rows.length !== 1) return false;
  const row = rows[0];
  return /^\d+$/.test(row.volume) && Number(row.volume) === bar.volume &&
    prices.every(k => /^\d+(?:\.\d+)?$/.test(row[k]) && Math.round(Number(row[k]) * 100) === Math.round(bar[k] * 100));
}

async function check(directory) {
  const market = await read(join(directory, 'market.json'));
  const status = await read(join(directory, 'status.json'));
  if (!market.dataThrough || market.generatedAt !== status.generatedAt || market.dataThrough !== status.expectedThrough) {
    throw Error('Market snapshot is not current');
  }
  const eligible = market.stocks.filter(s => s.data.state === 'ok');
  const counts = {match:0, price_mismatch:0, volume_mismatch:0, unverified:0, invalid_detail:0, request_failed:0};
  const checked = new Date().toISOString();
  let starConfirmed = 0;
  let next = 0;
  async function worker() {
    while (next < eligible.length) {
      const stock = eligible[next++];
      if (!/^(6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(stock.symbol)) throw Error('Invalid stock symbol');
      const file = join(directory, 'stocks', stock.symbol + '.json');
      const detail = await read(file);
      const ticker = (stock.symbol.endsWith('.SS') ? 'sh' : 'sz') + stock.symbol.slice(0, 6);
      const url = new URL('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get');
      url.searchParams.set('param', [ticker,'day',market.dataThrough,market.dataThrough,1,''].join(','));
      let outcome = 'request_failed';
      let source = 'Tencent';
      for (let attempt = 0; attempt < 2 && outcome === 'request_failed'; attempt++) {
        try {
          const res = await fetch(url, {headers:{Referer:'https://finance.qq.com/'}, signal:AbortSignal.timeout(5000)});
          if (res.status === 429) break;
          if (res.ok) {
            const body = await res.json();
            outcome = detail.symbol === stock.symbol ? compareClose(detail, market, body) : 'invalid_detail';
            if (outcome === 'volume_mismatch' && /^688\d{3}\.SS$/.test(stock.symbol)) {
              const sinaUrl = new URL('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData');
              sinaUrl.search = new URLSearchParams({symbol:ticker, scale:'240', ma:'no', datalen:'6'});
              const sina = await fetch(sinaUrl, {headers:{Referer:'https://finance.sina.com.cn/'},signal:AbortSignal.timeout(6000)});
              if (sina.ok && confirmStarVolume(detail, body, await sina.json())) {
                outcome = 'match';
                source = 'Tencent + Sina';
                starConfirmed++;
              }
            }
          }
        } catch { /* Transient network failures are recorded and excluded. */ }
      }
      counts[outcome]++;
      const evidence = {source, date:market.dataThrough, state:outcome, checkedAt:checked,
        volumeCheck:source === 'Tencent + Sina' ? 'shares_exact_both_sources' : 'whole_lots_within_one_lot'};
      stock.source = {...stock.source, closingCheck:evidence};
      detail.source = stock.source;
      if (outcome !== 'match') {
        const message = '收盘四价或成交量未通过腾讯日线复核（' + outcome + '）';
        const data = {...stock.data, state:'insufficient', complete:false, reasons:[...stock.data.reasons, message],
          sourceIntegrity:{state:'quarantined',code:'closing_' + outcome}};
        const fields = {data,levels:null,structure:null,profile:null,observation:false,stage:'暂停核验'};
        Object.assign(stock, fields);
        Object.assign(detail, fields);
        status.failures.push({symbol:stock.symbol,state:'insufficient',code:'closing_' + outcome,message});
      }
      await writeFile(file, JSON.stringify(detail) + '\n');
    }
  }
  await Promise.all(Array.from({length:Math.min(6, eligible.length)}, worker));
  const unmatched = eligible.length - counts.match;
  status.coverage.usable = counts.match;
  status.coverage.insufficient += unmatched;
  status.coverage.observations = market.stocks.filter(s => s.data.state === 'ok' && s.observation).length;
  if (unmatched) status.state = counts.match ? 'partial' : 'failed';
  status.closingCheck = {source:'Tencent',date:market.dataThrough,checkedAt:checked,eligible:eligible.length,counts,starConfirmed};
  console.log(JSON.stringify(status.closingCheck));
  if (!counts.match) throw Error('No independently checked closing quotes');
  await writeFile(join(directory,'market.json'), JSON.stringify(market) + '\n');
  await writeFile(join(directory,'status.json'), JSON.stringify(status) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await check(process.argv[2]);
