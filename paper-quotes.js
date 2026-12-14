import {minuteEndpoints} from './intraday-source.js?v=2';

let book, checkedAt = 0, lastQuoteRequest = 0;
const marks = new Map();
function saveMark(symbol, priceCents, quoteAt) {
  const time = Date.parse(quoteAt);
  const old = marks.get(symbol);
  if (Number.isSafeInteger(priceCents) && priceCents > 0 && Number.isFinite(time) &&
      (!old || time >= Date.parse(old.quoteAt))) marks.set(symbol,{priceCents,quoteAt});
}
function phase(session, now) {
  const interval = (h,m) => Date.parse(session+'T'+h+':'+m+':00+08:00');
  if (now < interval('09','30')) return '盘前';
  if (now < interval('11','30')) return '交易中';
  if (now < interval('13','00')) return '午间休市';
  if (now < interval('15','00')) return '交易中';
  return '收盘待核价';
}
async function quote(p, session, signal) {
  const ep = minuteEndpoints(p.symbol,true);
  const r = await fetch(ep.tencent+'&_='+Date.now(),{signal,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'});
  if (!r.ok) throw Error('Quote unavailable');
  const payload = await r.json();
  const q = payload?.data?.[ep.raw]?.qt?.[ep.raw];
  if (payload.code !== 0 || q?.[2] !== ep.code) throw Error('Quote identity mismatch');
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(q[30]);
  if (!m || m.slice(1,4).join('-') !== session || +m[5]>59 || +m[6]>59) throw Error('Quote date mismatch');
  const minute = +m[4]*60 + +m[5];
  const ts = Date.parse(session+'T'+m.slice(4).join(':')+'+08:00');
  const price = Number(q[3]);
  if (!Number.isFinite(ts) || ts>Date.now()+5000 || minute<570 || minute>900 || (minute>690 && minute<780) ||
      !/^\d+(\.\d{1,3})?$/.test(String(q[3])) || !(price>0)) throw Error('Invalid simulated mark');
  saveMark(p.symbol, Math.round(price*100), new Date(ts).toISOString());
}
export async function loadPublicPaper(signal, force, preview, five=false) {
  const expected = five ? 'S5-P1' : null;
  if (book && (book.reviewFacts?.strategy === 'S5-P1') !== five) {
    book = null; checkedAt = 0; lastQuoteRequest = 0; marks.clear();
  }
  let ledgerFailed = false;
  if (!book || force || Date.now()-checkedAt >= 60000) {
    try {
      const file = five ? './paper-five.json' : './paper-demo.json';
      const r = await fetch(file+'?minute='+Math.floor(Date.now()/60000),{signal,cache:'no-store'});
      if (!r.ok) throw Error('Simulation unavailable');
      const next = await r.json();
      if (next.kind !== 'allen-paper-demo-v1' || next.initialCents !== 5000000 ||
          !/^\d{4}-\d\d-\d\d$/.test(next.session) || !Array.isArray(next.positions) ||
          !['running','pending_close','closed'].includes(next.state)) throw Error('Invalid simulation');
      if (five && (next.reviewFacts?.strategy !== expected || next.positions.length > 5 ||
          new Set(next.positions.map(p => p.symbol)).size !== next.positions.length ||
          !next.positions.every(p => [p.shares,p.askCents,p.feeCents,p.grossCents].every(Number.isSafeInteger) &&
             p.shares>0 && p.askCents>0 && p.grossCents===p.shares*p.askCents && p.feeCents===Math.ceil(p.grossCents/1000) &&
             p.grossCents+p.feeCents<=1000000) ||
          next.positions.reduce((a,p)=>a+p.grossCents+p.feeCents,next.cashCents)!==next.initialCents ||
          next.positions.reduce((a,p)=>a+p.feeCents,0)!==next.feesCents)) throw Error('Invalid S5 book');
      if (book?.session !== next.session) { marks.clear(); lastQuoteRequest = 0; }
      if (!book || book.session !== next.session || Date.parse(next.asOf) >= Date.parse(book.asOf)) book = next;
      checkedAt = Date.now();
    } catch (error) { if (!book) throw error; ledgerFailed = true; }
  }
  if (book.state === 'closed' || (five && book.state === 'pending_close')) return book;
  const market = phase(book.session, Date.now());
  for (const p of book.positions) saveMark(p.symbol,p.priceCents,p.quoteAt);
  function estimate() {
    const positions = book.positions.map(p => ({...p,...marks.get(p.symbol)}));
    const complete = positions.every(p => Number.isSafeInteger(p.priceCents) && p.priceCents>0);
    const mv = complete ? positions.reduce((total,p) => total+p.priceCents*p.shares,0) : null;
    const equity = mv === null ? null : book.cashCents + mv;
    const fresh = positions.length>0 && positions.every(p => p.quoteAt && Date.now()-Date.parse(p.quoteAt)<=90000);
    const label = market === '交易中' ? (fresh ? '盘中报价' : '等待最新报价') : market;
    return {...book, positions, marketValueCents:mv, equityCents:equity, pnlCents:equity===null?null:equity-book.initialCents,
      displayState: ledgerFailed ? label+' · 成交同步待核验' : label};
  }
  preview(estimate());
  // Outside the session, fetch at most the last same-session print; never mark this account with a later trading day's price.
  const now = Date.now();
  const canRequest = market !== '盘前' && now < Date.parse(book.session+'T15:30:00+08:00');
  if (canRequest && (market === '交易中' || force || now-lastQuoteRequest >= 60000)) {
    lastQuoteRequest = now;
    await Promise.allSettled(book.positions.map(p => quote(p,book.session,signal)));
  }
  return estimate();
}
