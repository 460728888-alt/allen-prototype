export const INTRADAY_VERSION = 'minute-band-rc1';
export const HORIZON_MINUTES = 5;
const PERIODS = [[9*60+31, 11*60+30], [13*60+1, 14*60+57]];
const avg = values => values.reduce((a,b)=>a+b,0)/values.length;
const finitePositive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
export const terminalMinute = n => PERIODS.findIndex(([first,last]) => n >= first && n <= last);
export const minuteAt = n => [Math.floor(n/60),n%60].map(v=>String(v).padStart(2,'0')).join(':');
export const timeAt = (date, minute) => Date.parse(date+'T'+minuteAt(minute)+':00+08:00');
const symbolOK = symbol => typeof symbol === 'string' && /^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(symbol);

export function validMinute(bar) {
  return bar && day(bar.date) && Number.isSafeInteger(bar.minute) && terminalMinute(bar.minute) >= 0
    && bar.end === timeAt(bar.date,bar.minute)
    && ['open','high','low','close','volume'].every(name=>finitePositive(bar[name]))
    && bar.high >= Math.max(bar.open, bar.close, bar.low) && bar.low <= Math.min(bar.open, bar.close, bar.high);
}

export function chinaMinute(now) {
  const local=new Date(now+8*3600000);
  return {date:local.toISOString().slice(0,10),minute:local.getUTCHours()*60+local.getUTCMinutes()};
}

export function minuteFeedStatus({now,calendar,latest,failed=false}) {
  if(!Number.isFinite(now)||!calendar?.source||!Array.isArray(calendar.sessions))return {state:'calendar_unknown',canJudge:false};
  const here=chinaMinute(now);
  if(!calendar.validFrom||!calendar.validThrough||here.date<calendar.validFrom||here.date>calendar.validThrough)return {state:'calendar_unknown',canJudge:false};
  const session=terminalMinute(here.minute);
  if(!calendar.sessions.includes(here.date)||session<0)return {state:'outside_session',canJudge:false};
  // The final candle may arrive after the continuous session has already ended.
  if(here.minute===PERIODS[session][1])return {state:'outside_session',canJudge:false,finalBarEnd:timeAt(here.date,here.minute)};
  if(failed)return {state:'request_failed',canJudge:false};
  if(!validMinute(latest)||latest.date!==here.date||latest.end+3000>now)return {state:'insufficient',canJudge:false};
  const delay=now-latest.end;
  if(delay>90000||terminalMinute(latest.minute)!==session)return {state:'delayed',canJudge:false,delayMs:delay};
  return {state:'observed',canJudge:true,delayMs:delay};
}

function plan(previous, bar) {
  const avgRange=avg(previous.map((r,i)=>{
    const prior=previous[i-1]?.close??r.open;
    return Math.max(r.high-r.low,Math.abs(r.high-prior),Math.abs(r.low-prior));
  }));
  const width=Math.max(.02,avgRange*2.15),limit=width*.1;
  const drift=Math.max(-limit,Math.min(limit,(bar.close-previous.at(-5).close)/5));
  const mid=Math.max(.01,bar.close+drift*HORIZON_MINUTES),move=mid-bar.close,deadZone=Math.max(.005,width*.1);
  const lower=Math.max(.01,mid-width), upper=mid+width;
  return {range:[lower,upper],mid,width, deadZone,
    direction:move>deadZone?'up':move< -deadZone?'down':'flat',
    confirmAbove:Math.max(...previous.map(r=>r.high)), reviewBelow:Math.min(...previous.map(r=>r.low))};
}

export function newMinuteTape(symbol) {
  if(!symbolOK(symbol))throw Error('Unsupported A-share symbol');
  return {symbol,version:INTRADAY_VERSION,bars:[],forecasts:[],events:[],pending:[],active:null};
}
const sameSession = (a,b) => a.date === b.date && terminalMinute(a.minute) === terminalMinute(b.minute);
const side = (move,epsilon) => move > epsilon?'up':move < -epsilon?'down':'flat';
const bound = (low,x,high)=>x>=low&&x<=high;

export function appendMinute(tape, incoming, asOf) {
  if(!validMinute(incoming)||!Number.isFinite(asOf)||incoming.end+3000>asOf)return tape;
  const last=tape.bars.at(-1);
  // Immutable snapshots are never patched by a later edit to an already processed minute.
  if(last&&incoming.end<=last.end)return tape;
  const bar={...incoming},contiguous=!!last&&sameSession(last,bar)&&bar.end-last.end===60000;
  const prior=contiguous?tape.bars:[];
  let pending=[],active=tape.active;
  const appended=[];
  for(const p of tape.pending){
    if(!contiguous||p.date!==bar.date||bar.end>p.expiresAt){
      appended.push({id:p.id,kind:'unresolved_gap',minuteEnd:bar.end,observedAt:asOf});
      if(active===p.id)active=null;
    }else if(bar.end===p.expiresAt){
      const realized=side(bar.close-p.close,p.deadZone);
      appended.push({id:p.id,kind:'resolved',minuteEnd:bar.end,observedAt:asOf,close:bar.close,realized,
        directionHit:realized===p.direction,flatDirectionHit:realized==='flat',
        rangeHit:bound(p.range[0],bar.close,p.range[1]),
        flatRangeHit:bound(p.close-p.width,bar.close,p.close+p.width),
        absoluteError:Math.abs(p.mid-bar.close),flatAbsoluteError:Math.abs(p.close-bar.close)});
      if(active===p.id)active=null;
    }else pending.push(p);
  }
  const inForce=pending.find(p=>p.id===active);
  if(inForce&&(!bound(inForce.range[0],bar.close,inForce.range[1])
    || inForce.direction==='up'&&bar.close<=inForce.reviewBelow
    || inForce.direction==='down'&&bar.close>=inForce.confirmAbove)){
    appended.push({id:inForce.id,kind:'invalidated_early',minuteEnd:bar.end,observedAt:asOf,close:bar.close});
    active=null;
  }
  const series=[...prior,bar].slice(-21);
  const history=prior.slice(-20);
  let forecasts=tape.forecasts;
  const session=PERIODS[terminalMinute(bar.minute)];
  // Replay's asOf is a simulated observation time. Do not issue a forward case whose evaluation time has already passed.
  if(!active&&history.length===20&&bar.minute+HORIZON_MINUTES<=session[1]&&asOf<bar.end+HORIZON_MINUTES*60000){
    const p={id:tape.symbol+':'+bar.end+':'+INTRADAY_VERSION,date:bar.date,issueAt:asOf,cutoff:bar.end,
      expiresAt:bar.end+HORIZON_MINUTES*60000,close:bar.close,...plan(history,bar)};
    forecasts=[...forecasts,p];
    pending.push(p);
    active=p.id;
    appended.push({id:p.id,kind:'issued',minuteEnd:bar.end,observedAt:asOf});
  }
  return {...tape,bars:series,forecasts,pending,active,events:[...tape.events,...appended]};
}

export function replayMinuteBars(symbol,rows) {
  let tape=newMinuteTape(symbol);
  for(const row of rows)tape=appendMinute(tape,row,row.end+3000);
  return tape;
}
export function tapeMetrics(tape) {
  const settled=tape.events.filter(x=>x.kind==='resolved'), n=settled.length;
  const rate=key=>n?settled.filter(x=>x[key]).length/n:null;
  const mean=key=>n?avg(settled.map(x=>x[key])):null;
  return {issued:tape.forecasts.length,resolved:n,pending:tape.pending.length,
    earlyInvalidated:tape.events.filter(x=>x.kind==='invalidated_early').length,
    missing:tape.events.filter(x=>x.kind==='unresolved_gap').length,directionHit:rate('directionHit'),
    flatDirectionHit:rate('flatDirectionHit'),rangeHit:rate('rangeHit'),flatRangeHit:rate('flatRangeHit'),
    meanAbsoluteError:mean('absoluteError'),flatMeanAbsoluteError:mean('flatAbsoluteError'),
    meanForecastBand:tape.forecasts.length?avg(tape.forecasts.map(x=>x.range[1]-x.range[0])):null};
}

export function observedLevels(rows) {
  const window=Array.isArray(rows)?rows.slice(-21):[],latest=window.at(-1);
  if(window.length!==21||!window.every(validMinute)||window.some((bar,i)=>!sameSession(bar,latest)||
    (i>0&&bar.end-window[i-1].end!==60000)))return null;
  const previous=window.slice(0,-1);
  const confirmAbove=Math.max(...previous.map(r=>r.high)),reviewBelow=Math.min(...previous.map(r=>r.low));
  return {confirmAbove,reviewBelow,confirmTouched:latest.close>confirmAbove,reviewTouched:latest.close<reviewBelow};
}
