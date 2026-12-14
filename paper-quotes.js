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
// Replay the already confirmed synthetic trades. No order entry, market picks or credentials.
export function replayPaper(previous) {
  const next=previous.continuation;
  if (!next) return previous;
  const check=ok=>{if(!ok)throw Error('Invalid paper ledger')};
  const integer=Number.isSafeInteger;
  const localDay=t=>new Date(Date.parse(t)+28800000).toISOString().slice(0,10);
  const asOf=Date.parse(next.asOf);
  check(previous.state==='closed'&&previous.reviewFacts?.strategy==='S5-P1'&&previous.session==='2026-12-14'&&
    previous.equityCents===4933000&&previous.cashCents===1097800&&previous.feesCents===3900&&
    previous.positions.length===4&&next.version==='S5-P2'&&next.session==='2026-12-15'&&
    Number.isFinite(asOf)&&localDay(next.asOf)===next.session&&asOf<=Date.now()+5000&&
    ['running','pending_close','closed'].includes(next.state)&&Array.isArray(next.fills)&&Array.isArray(next.marks));
  const original=new Map(previous.positions.map(p=>[p.symbol,p]));
  const active=new Map(previous.positions.map(p=>[p.symbol,{...p}]));
  const bought=new Set();
  let cash=previous.cashCents,fees=previous.feesCents,realized=0,last=Date.parse(previous.asOf);
  for(const f of next.fills) {
    const n=f.shares,px=f.priceCents,gross=n*px,buy=f.side==='buy',t=Date.parse(f.at);
    check([n,px,gross,f.feeCents,f.taxCents].every(integer)&&n>0&&px>0&&
      (buy||f.side==='sell')&&typeof f.name==='string'&&f.name.length>0&&f.name.length<=16&&
      /^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(f.symbol)&&
      localDay(f.at)===next.session&&last<=t&&t<=asOf&&
      f.feeCents===Math.ceil(gross/1000)&&f.taxCents===(buy?0:Math.ceil(gross/2000)));
    const charge=f.feeCents+f.taxCents;
    if(buy) {
      check(!original.has(f.symbol)&&!bought.has(f.symbol)&&gross+charge<=1000000&&active.size<5&&
        f.realizedCents===null&&(f.symbol.startsWith('688')?n>=200:n%100===0));
      bought.add(f.symbol);
      active.set(f.symbol,{symbol:f.symbol,name:f.name,shares:n,askCents:px,grossCents:gross,feeCents:charge});
      cash-=gross+charge;
    } else {
      const p=active.get(f.symbol),base=original.get(f.symbol);
      check(base&&p&&p.name===f.name&&n<=p.shares&&(n%100===0||n===p.shares));
      const left=p.shares-n,restFee=Math.ceil(base.feeCents*left/base.shares);
      const gain=gross-charge-n*p.askCents-(p.feeCents-restFee);
      check(f.realizedCents===gain);
      realized+=gain;cash+=gross-charge;
      if(left)active.set(f.symbol,{...p,shares:left,grossCents:left*p.askCents,feeCents:restFee});
      else active.delete(f.symbol);
    }
    last=t;fees+=charge;check(cash>=0);
  }
  check(cash===next.cashCents&&fees===next.feesCents&&realized===next.realizedCents&&
    active.size===next.marks.length&&new Set(next.marks.map(m=>m.symbol)).size===active.size);
  const positions=next.marks.map(m=>{
    const p=active.get(m.symbol);
    check(p&&m.shares===p.shares&&(m.priceCents===null||integer(m.priceCents)&&m.priceCents>0));
    return {...p,priceCents:m.priceCents,quoteAt:m.priceCents?next.asOf:null};
  });
  const complete=positions.every(p=>integer(p.priceCents));
  const mv=complete?positions.reduce((a,p)=>a+p.shares*p.priceCents,0):null;
  const nav=complete?cash+mv:null;
  check((next.state!=='closed'||complete)&&nav===next.equityCents&&
    positions.reduce((a,p)=>a+p.grossCents+p.feeCents,cash)===previous.initialCents+realized);
  return {session:next.session,state:next.state,asOf:next.asOf,initialCents:previous.initialCents,positions,
    reviewFacts:{strategy:next.version,prior:previous.equityCents,fills:next.fills,realized,entries:bought.size},
    feesCents:fees,cashCents:cash,marketValueCents:mv,equityCents:nav,pnlCents:nav===null?null:nav-previous.initialCents};
}
export async function loadPublicPaper(signal, force, preview, five=false, localLedger=false) {
  const expected = five ? 'S5-P1' : null;
  if (book && ['S5-P1','S5-P2'].includes(book.reviewFacts?.strategy) !== five) {
    book = null; checkedAt = 0; lastQuoteRequest = 0; marks.clear();
  }
  let ledgerFailed = false;
  if (!book || force || Date.now()-checkedAt >= 60000) {
    try {
      const file = five ? (localLedger?'./paper-five-current.json':'./paper-five.json') : './paper-demo.json';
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
      const updated=five?replayPaper(next):next;
      if (book && five && (book.session>updated.session || Date.parse(book.asOf)>Date.parse(updated.asOf))) throw Error('Stale simulation');
      if (five&&book?.reviewFacts?.strategy==='S5-P2'&&book.session===updated.session) {
        const old=book.reviewFacts.fills, events=updated.reviewFacts.fills;
        if (old.length>events.length||JSON.stringify(old)!==JSON.stringify(events.slice(0,old.length))) throw Error('Ledger history changed');
      }
      if (book?.session !== updated.session) { marks.clear(); lastQuoteRequest = 0; }
      if (!book || book.session !== updated.session || Date.parse(updated.asOf) >= Date.parse(book.asOf)) book = updated;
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
