import {beijingDay,describeRecap,settledRecap} from './paper-recap.js?v=1';
const byId = id => document.getElementById(id);
const publicDemo = byId('sim-account')?.dataset.source === 'public-demo';
const inRoom = location.pathname.endsWith('/paper-room.html');
const five = inRoom && new URLSearchParams(location.search).get('book') !== 'wide';
const overview = document.createElement('p');
if (inRoom) {
  const section=byId('sim-account'), nav=document.createElement('div'), link=document.createElement('a');
  link.href=five?'./paper-room.html?book=wide#sim-account':'./paper-room.html#sim-account';
  link.textContent=five?'查看旧模拟盘 ↗':'返回精选五只模拟盘 ↗';
  nav.className='account-foot';nav.style.marginTop='16px';nav.append(link);
  overview.style.cssText='color:var(--muted);font-size:13px;line-height:1.7;margin:9px 0';
  section.querySelector('.account-head').after(overview);section.append(nav);
  if (five) {
    document.title=section.dataset.pair==='b'?'Allen · 早盘精选模拟盘':'Allen · 原精选模拟盘';
    // Keep the independent entry alerts visible, away from the S5 book and its valuation.
    const decision=byId('decision'), signals=byId('review-signals');
    section.after(decision,signals);
    decision.querySelector('.line span').textContent='原买前提醒 · 单独跟踪';
    byId('verdict').style.fontSize='1.3rem';
    signals.querySelector('summary').textContent='查看原买前提醒与核验状态';
  }
}
const money = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const clock = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});
const date = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'});
const amount = (cents, signed = false) => Number.isSafeInteger(cents)
  ? (signed && cents > 0 ? '+' : '') + money.format(cents / 100) : '—';
const fields = {'account-equity': 'equityCents', 'account-pnl': 'pnlCents', 'account-cash': 'cashCents', 'account-value': 'marketValueCents'};
let storyKey='';
function secondDayRecap(s,now) {
  const f=s.reviewFacts;
  const sold=f.fills.filter(v=>v.side==='sell'),gross=s.equityCents;
  const known=s.state==='closed'&&Number.isSafeInteger(gross);
  const open=known?s.pnlCents-f.realized:null;
  const parts=sold.reduce((n,v)=>n+v.realizedCents,0);
  if(parts!==f.realized)return null;
  return {date:s.session,title:s.session===beijingDay(now)?'我的收盘复盘':s.session.slice(5)+' 的收盘复盘',items:[
    ['我的执行','当日记下 '+sold.length+' 笔模拟卖出、'+f.entries+' 笔模拟买入，剩余 '+s.positions.length+' 只持仓。'],
    ['钱从哪里来','卖出已实现 '+amount(f.realized,true)+' 元。'+(known?'剩余持仓浮动 '+amount(open,true)+' 元。与上次收盘相比，总资产变化 '+amount(gross-f.prior,true)+' 元。':'收盘估值待核，未卖出部分不计为已实现。')],
    ['我的复盘',(sold.length?'卖出只按当时可核实的买盘计入。':'没有可核实的卖出，未按收盘价强制平仓。')+
        (f.entries?'新仓只从实际模拟买入后计盈亏。':'没有新买入回单，没成交的股票不计盈亏。')+
        '累计费用 '+amount(s.feesCents)+' 元。单个交易日不足以证明策略有效。']
  ]};
}
function renderReview(s){
  const section=byId('paper-review');
  if(!section)return;
  const now=Date.now(),today=beijingDay(now),china=new Date(now+8*3600000);
  const evening=china.getUTCHours()>=15||[0,6].includes(china.getUTCDay());
  const continuing=five&&s?.reviewFacts?.strategy==='S5-P2';
  const recap=evening?(continuing?(['closed','pending_close'].includes(s.state)?secondDayRecap(s,now):null):describeRecap(s,now)):null;
  if (five && recap && s?.state==='closed' && s.reviewFacts?.strategy==='S5-P1') {
    const n=s.positions.length, up=s.positions.filter(p=>p.shares*p.priceCents>p.grossCents+p.feeCents).length;
    const gross=s.pnlCents+s.feesCents;
    recap.items[recap.items.length-1]=['我的复盘',
      '持仓按模拟买价到收盘计算，扣费前合计 '+amount(gross,true)+' 元。扣买入费用后 '+up+' / '+n+' 笔浮盈。'+
      (s.reviewFacts.locked?'核对时有 '+s.reviewFacts.locked+' 只涨停无卖盘，保留现金。':'')+
      '盘中才切换到这组股票，切换前的涨跌和未买到的股票都不计入盈亏。'];
  }
  const signals=byId('review-signals'),decision=byId('decision');
  const account=byId('sim-account'),ledger=account.querySelector('.account-more'),holder=byId('closed-book');
  const details=byId('account-details'),values=account.querySelector('.account-values');
  const fold=s?.state==='closed'||Boolean(recap);
  if(fold&&values.parentNode!==holder)holder.append(values,details);
  else if(!fold&&values.parentNode===holder)ledger.before(values,details);
  byId('account-title').textContent=fold?'模拟账本':'AI 模拟盘';
  ledger.querySelector('summary').textContent=fold?'查看资产与逐笔成交':'账户明细';
  if(recap&&decision.parentNode!==signals)signals.append(decision);
  else if(!recap&&decision.parentNode===signals)signals.before(decision);
  section.hidden=signals.hidden=!recap;
  document.body.classList.toggle('recap-mode',Boolean(recap));
  if(!recap){storyKey='';return}
  const old=s.session!==recap.date?settledRecap(s):null;
  const key=JSON.stringify([recap,old]);if(key===storyKey)return;storyKey=key;
  byId('review-date').textContent=recap.date+(recap.date===today?' · 北京时间':' · 最近有记录的交易日');
  byId('review-date').dateTime=recap.date;
  byId('review-title').textContent=recap.title;
  byId('review-story').replaceChildren(...recap.items.map(([label,body])=>{
    const article=document.createElement('article'),h=document.createElement('h2'),p=document.createElement('p');
    h.textContent=label;p.textContent=body;article.append(h,p);return article;
  }));
  const prev=byId('review-previous');prev.hidden=!old;
  if(old){
    prev.querySelector('summary').textContent='回看 '+s.session+' 的模拟结算';
    prev.querySelector('p').textContent=(old.candidates!=null?'我当时观察 '+old.candidates+' 只。':'')+old.line+old.source+old.lesson;
  }
}

function renderPositions(positions, closed) {
  const container = byId('account-positions');
  container.replaceChildren();
  if (!positions.length) {
    container.textContent = '尚无模拟成交';
    return;
  }
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const title of ['股票', '股数', '买入价', closed ? '收盘价' : '最近价', '净盈亏']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    head.append(th);
  }
  const body = table.createTBody();
  for (const p of positions) {
    const row = body.insertRow();
    const stock = row.insertCell();
    stock.textContent = p.name;
    const ticker = document.createElement('small');
    ticker.textContent = p.symbol.split('.')[0];
    stock.append(ticker);
    row.insertCell().textContent = String(p.shares);
    row.insertCell().textContent = amount(p.askCents);
    const price = row.insertCell();
    price.textContent = amount(p.priceCents);
    if (!closed && p.quoteAt) {
      const tick = document.createElement('time');
      tick.dateTime = p.quoteAt;
      tick.textContent = clock.format(new Date(p.quoteAt));
      price.append(tick);
    }
    const net = Number.isSafeInteger(p.priceCents) ? p.priceCents * p.shares - p.grossCents - p.feeCents : null;
    row.insertCell().textContent = amount(net, true);
  }
  container.append(table);
}

// Client-side exercise on published synthetic fills only. The typed number stays on the page.
const estimateBox=document.createElement('div');
let estimateKey='';
function fullExit(p,unit) {
  const gross=unit*p.shares;
  return gross-Math.ceil(gross/1000)-Math.ceil(gross/2000)-p.grossCents-p.feeCents;
}
function exitFloor(p) {
  let px=p.askCents;
  while(fullExit(p,px)<0)px++;
  return px;
}
function renderWorksheet(s) {
  if(!five)return;
  if(!s||s.reviewFacts?.strategy!=='S5-P1'||!s.positions.length){
    estimateBox.hidden=true;estimateBox.replaceChildren();estimateKey='';return;
  }
  if(!estimateBox.isConnected)byId('sim-account').querySelector('.account-more').before(estimateBox);
  estimateBox.hidden=false;
  const key=JSON.stringify([s.state,s.session,s.positions.map(p=>[p.symbol,p.shares,p.askCents,p.feeCents])]);
  if(estimateKey===key)return;
  estimateKey=key;estimateBox.replaceChildren();
  const make=(parent,tag,t)=>{const el=document.createElement(tag);el.textContent=t;parent.append(el);return el};
  const body=make(estimateBox,'details','');body.style.cssText='margin:12px 0;border-block:1px solid var(--rule);padding:12px 0';
  body.open=publicDemo&&s.state==='closed';
  const settled=s.state==='closed';
  const summary=make(body,'summary',settled?'收盘持仓 · 未卖出':'模拟持仓与费用');summary.style.cssText='font-weight:650;color:var(--ink);cursor:pointer';
  if(settled){
    const balance=make(body,'p','总资产 '+amount(s.equityCents)+' 元　浮动盈亏 '+amount(s.pnlCents,true)+' 元');
    balance.style.cssText='font-weight:650;margin:10px 0;font-size:15px';
  }
  const table=make(body,'table','');table.style.cssText='width:100%;margin-top:8px;font-variant-numeric:tabular-nums';
  const titles=table.createTHead().insertRow();
  for(const title of (settled?['股票 / 股数','买入','收盘','账面盈亏']:['模拟仓','股数','买入','买入费用']))make(titles,'th',title).scope='col';
  const rows=table.createTBody();
  for(const p of s.positions){
    const row=rows.insertRow();
    if(settled){
      const name=row.insertCell();name.textContent=p.name;make(name,'small',p.shares+' 股');
      row.insertCell().textContent=amount(p.askCents);row.insertCell().textContent=amount(p.priceCents);
      const pnl=p.priceCents*p.shares-p.grossCents-p.feeCents;
      const mark=row.insertCell();mark.textContent=amount(pnl,true);
      mark.style.cssText='font-weight:600;color:'+(pnl<0?'#087357':pnl>0?'#a43422':'var(--ink)');
    }else for(const v of [p.name,p.shares,amount(p.askCents),amount(p.feeCents)])row.insertCell().textContent=String(v);
  }
  const noteStyle='color:var(--muted);font-size:12px;line-height:1.7;margin:8px 0';
  const costNote=make(body,'p','已计买入费 '+amount(s.feesCents)+' 元。持仓尚未卖出，未计未来卖出费用。');
  costNote.style.cssText=noteStyle;
  const calc=make(body,'details','');calc.style.cssText='margin-top:12px;padding:5px 0';
  make(calc,'summary','查保本价或手动试算卖出盈亏');
  const form=make(calc,'div','');form.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:12px 0 4px';
  const list=make(form,'select','');list.setAttribute('aria-label','选择模拟持仓');
  s.positions.forEach((p,i)=>{make(list,'option',p.name).value=String(i)});
  const label=make(form,'label','假设卖价 ');
  const input=make(label,'input','');input.type='number';input.min='0.01';input.max='99999.99';input.step='0.01';input.inputMode='decimal';input.placeholder='自己填价';
  input.autocomplete='off';input.setAttribute('aria-label','假设卖出价，单位元');
  label.append(' 元');
  for(const e of [list,input])e.style.cssText='border:1px solid var(--rule);font:inherit;color:var(--ink);border-radius:6px;background:white;padding:7px 8px;max-width:115px';
  const floor=make(calc,'p','');floor.style.cssText=noteStyle;
  const result=make(calc,'div','');result.setAttribute('role','status');result.style.cssText='font-size:14px;font-weight:650;line-height:1.65';
  const describe=()=>{
    const p=s.positions[list.selectedIndex];const value=input.value;
    if(!value){result.textContent='';return}
    if(!p||!/^\d{1,5}(?:\.\d{1,2})?$/.test(value)||Number(value)<=0){result.textContent='请填写正数，最多两位小数。';return}
    const unit=Math.round(100*Number(value)),n=fullExit(p,unit);
    result.textContent=unit===exitFloor(p)?
      '恰好是保本档。按分取整后余 '+amount(n)+' 元，未卖出。':
      '试算 '+p.shares+' 股按 '+amount(unit)+' 元全部卖出，预计净损益 '+amount(n,true)+' 元，未成交。';
  };
  const reset=()=>{const p=s.positions[list.selectedIndex];input.value='';result.textContent='';
    floor.textContent=p.name+'双边保本价 '+amount(exitFloor(p))+' 元，仅表示收回成本的最低分价。';};
  list.addEventListener('change',reset);input.addEventListener('input',describe);reset();
  const note=make(calc,'p','试算卖费按 0.10% 和 0.05% 两项分别向上取分，不校验可成交性。未记入卖款，不会下单。');
  note.style.cssText=noteStyle;
  if(!publicDemo){
    const a=make(body,'a','按每只股票的历史走势看价格空间 ↗');a.href='./next-five.html#nf-range';
  }else{
    const hint=make(body,'p','个股上行与回落空间在授权设备的「精选与板块」页查看。');hint.style.cssText=noteStyle;
  }
}
const fillsView=document.createElement('div');
let fillsKey='';
function showFills(s) {
  if(!five||!publicDemo||s?.reviewFacts?.strategy!=='S5-P2'){
    fillsView.hidden=true;fillsKey='';return;
  }
  const f=s.reviewFacts,key=JSON.stringify([f,s.asOf,s.state]);
  if(key===fillsKey)return;
  fillsKey=key;
  if(!fillsView.isConnected)byId('sim-account').querySelector('.account-more').before(fillsView);
  fillsView.hidden=false;fillsView.replaceChildren();
  const add=(parent,tag,text)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;parent.append(el);return el};
  const title=add(fillsView,'h3','模拟买卖回单 · '+f.fills.length+' 笔');
  title.style.cssText='font-size:16px;margin:20px 0 10px';
  if(f.fills.length){
    const list=add(fillsView,'table');list.style.cssText='width:100%;font-variant-numeric:tabular-nums';
    const head=list.createTHead().insertRow();
    for(const name of ['股票','方向 / 股','成交价','卖出盈亏'])add(head,'th',name);
    const body=list.createTBody();
    for(const x of [...f.fills].reverse()){
      const tr=body.insertRow(),buy=x.side==='buy';
      const symbol=tr.insertCell();symbol.textContent=x.name;add(symbol,'small',clock.format(new Date(x.at)));
      const dir=tr.insertCell();dir.textContent=(buy?'买 ':'卖 ')+x.shares;
      const price=tr.insertCell();price.textContent=amount(x.priceCents);add(price,'small','费 '+amount(x.feeCents+x.taxCents));
      tr.insertCell().textContent=buy?'—':amount(x.realizedCents,true);
    }
  } else add(fillsView,'p','本日还没有核实的新成交。');
  const foot=add(fillsView,'p','截至 '+clock.format(new Date(s.asOf))+' 的模拟回单。买入只计支出，卖出盈亏已扣相应买卖费用。报价更新本身不会产生成交。');
  foot.style.cssText='margin:10px 0 15px;color:var(--muted);font-size:13px;line-height:1.65';
}
function render(snapshot) {
  if (five) document.dispatchEvent(new CustomEvent('paper-account-view',{detail:snapshot}));
  renderReview(snapshot);
  renderWorksheet(snapshot);
  showFills(snapshot);
  if (inRoom) {
    byId('account-title').textContent=five?'A 盘 · 原精选':'旧模拟盘 · 对照';
    const facts=snapshot?.reviewFacts;
    if (!five) overview.textContent='旧策略继续单独记账，资金和盈亏不并入精选五只。';
    else if(facts?.strategy==='S5-P2'){
      const known=Number.isSafeInteger(snapshot.pnlCents);
      overview.textContent='沿用同一笔 5 万元。卖出已实现 '+amount(facts.realized,true)+' 元'+
        (known?'，持仓浮动 '+amount(snapshot.pnlCents-facts.realized,true)+' 元。':'，剩余持仓估值待核。')+
        '现金 '+amount(snapshot.cashCents)+' 元。仅模拟。';
    } else if (snapshot) {
      const time=facts.firstFill?clock.format(new Date(facts.firstFill)):'待核';
      const blocked=facts.locked?'其中 '+facts.locked+' 只涨停无卖盘。':'';
      overview.textContent='S5-P1 · '+time+' 起模拟成交 '+snapshot.positions.length+' / 5 只。'+blocked+
        '截至本期收盘未卖出。12 月 15 日模拟买卖将沿用这笔资金。'+
        (publicDemo?'成交后显示回单，未成交的条件与名单只在授权设备查看。':'');
    } else overview.textContent='精选账本待核。';
  }
  for (const [id, field] of Object.entries(fields)) byId(id).textContent = amount(snapshot?.[field], field === 'pnlCents');
  byId('account-details').hidden = !snapshot;
  byId('account-date').textContent = '';
  if (!snapshot) {
    byId('account-state').textContent = '尚未建立模拟账户';
    return;
  }
  const closed = snapshot.state === 'closed';
  const delayed = snapshot.positions.some(p => !p.quoteAt || Date.now()-Date.parse(p.quoteAt)>90000);
  const asOf = snapshot.asOf && new Date(snapshot.asOf);
  const renewed=snapshot.reviewFacts?.strategy==='S5-P2';
  const empty = snapshot.state === 'running' && snapshot.positions.length === 0;
  let status = snapshot.displayState ?? (closed ? '已收盘结算' :
    snapshot.state === 'pending_close' ? '等待收盘核价' : snapshot.equityCents === null || delayed ? '等待最新报价' : '模拟中');
  // An empty simulated book has no position quote to wait for. Keep sync and session warnings.
  if (empty && status === '模拟中') status = '空仓';
  if (empty) status = status.replace(/^等待最新报价/, '空仓');
  byId('account-state').textContent = snapshot.session + ' · ' + status;
  renderPositions(snapshot.positions, closed);
  if (renewed && !snapshot.positions.length) {
    byId('account-positions').textContent='目前没有持仓。已卖出的记录保留在模拟买卖回单中。';
  } else if (empty && asOf && Number.isFinite(asOf.getTime()) && beijingDay(asOf.getTime()) === snapshot.session) {
    byId('account-positions').textContent = (publicDemo ? '公开账本' : '本机账本') +
      '截至 ' + clock.format(asOf) + '，暂无模拟成交，资金仍为现金。';
  }
  byId('account-holdings-label').textContent = '模拟持仓 · ' + snapshot.positions.length + ' 只';
  byId('account-costs').textContent = '初始资金 ' + amount(snapshot.initialCents) + ' 元 · 累计成交费用 ' + amount(snapshot.feesCents) + ' 元';
  byId('account-date').textContent = asOf && Number.isFinite(asOf.getTime()) ? (closed ? '结算于 ' : publicDemo ? '成交记录截至 ' : '账本更新于 ') + date.format(asOf) + ' ' + clock.format(asOf) + '（北京）' : '等待首次行情核验';
}

let loading = false, fiveSettledDay = '';
let lastReceipt='';
async function refresh(force = false) {
  if (!force && five && fiveSettledDay===beijingDay(Date.now())) {
    // The two receipts are published separately. A may settle first.
    document.dispatchEvent(new Event('paper-second-tick'));
    return;
  }
  if (loading) return;
  loading = true;
  const button = byId('account-refresh');
  button.disabled = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    if (publicDemo || five) {
      const {loadPublicPaper} = await import('./paper-quotes.js?v=5');
      const snapshot=await loadPublicPaper(controller.signal, force === true, render, five, five && !publicDemo);
      render(snapshot);
      if (five) {
        // A previous session's close must never suppress the next trading day's receipts.
        fiveSettledDay=snapshot.state==='closed'?snapshot.session:'';
        if(!publicDemo&&snapshot.asOf!==lastReceipt){
          if(lastReceipt)document.dispatchEvent(new Event('paper-receipt-changed'));
          lastReceipt=snapshot.asOf;
        }
      }
    } else {
      const reply = await fetch('./workstation/paper-account', {cache: 'no-store', signal: controller.signal});
      if (!reply.ok) throw Error(String(reply.status));
      render(await reply.json());
    }
  } catch {
    render(null);
    byId('account-state').textContent = '暂时无法读取账户，请刷新重试';
  } finally {
    clearTimeout(timer);
    button.disabled = false;
    loading = false;
  }
}
if (!publicDemo || !byId('market-home').hidden) {
  byId('account-refresh').addEventListener('click', () => refresh(true));
  window.addEventListener('pageshow', () => refresh());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  refresh();
}
