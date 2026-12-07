import {readFile, rename, writeFile} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {activeData} from './workstation-health.mjs';
import {watchEvents} from './workstation-watch.mjs';
import {paperTick,paperChat} from './workstation-paper.mjs';
import {publicPayload} from './workstation-reminder-status.mjs';
import {calendarExpectation} from './allen-prototype/allen-prototype-main/lib/data-contract.js';
import {chinaMinute, minuteFeedStatus, timeAt} from './allen-prototype/allen-prototype-main/intraday-engine.js';
import {minuteEndpoints,parseMinutePayload} from './allen-prototype/allen-prototype-main/intraday-source.js';

const root = fileURLToPath(new URL('.',import.meta.url)), privateDir = join(root,'workstation-private');
const json = async path => JSON.parse(await readFile(path,'utf8'));
export function sessionPhase(calendar, now) {
  if (!calendarExpectation(calendar,new Date(now)).verified) return 'calendar_unverified';
  const {date,minute} = chinaMinute(now);
  if (!calendar.sessions.includes(date)) return 'closed';
  if (minute >= 905 && minute < 1200) return 'close_review';
  return minuteFeedStatus({calendar,now}).state === 'outside_session' ? 'closed' : 'intraday';
}

export function entryQuote(row, previousClose, body, calendar, now) {
  const {date,minute} = chinaMinute(now), index = calendar.sessions.indexOf(date);
  if (index < 1 || calendar.sessions[index-1] !== row.confirmationDate) throw Error('Unverified confirmation session');
  const ep = minuteEndpoints(row.symbol), snapshot = parseMinutePayload(body,ep,'tencent',now);
  const bars = snapshot.bars, bar = bars.at(-1), qt = body.data?.[ep.raw]?.qt?.[ep.raw];
  if (!minuteFeedStatus({calendar,now,latest:bar}).canJudge || !Array.isArray(qt) || qt[2] !== ep.code) throw Error('Unverified quote or stale minute');
  const stamp = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(qt[30]);
  if (!stamp || stamp.slice(1,4).join('-') !== date) throw Error('Unverified quote time');
  const at = Date.parse(date+'T'+stamp.slice(4).join(':')+'+08:00');
  const price = Number(qt[3]), prior = Number(qt[4]), ask = Number(qt[19]), askSize = Number(qt[20]);
  if (![at,price,prior,ask,askSize,previousClose].every(Number.isFinite) ||
      at < bar.end || at > now || now-at > 90000 || Math.abs(prior-previousClose) > 0.001) throw Error('Quote date or previous close differs');
  if (bar.close < row.breakout || price < row.breakout || ask <= 0 || askSize <= 0) return null;
  return {price,minuteClose:bar.close,quoteAt:new Date(at).toISOString(),minuteEnd:bar.end,
    expires:Math.min(bar.end+90000,at+90000,timeAt(date,minute<720?690:897))};
}

function signal(row, kind, feed, quote) {
  const prefix = kind === 'intraday' ? '盘中入场条件已触发' : '收盘买前条件已确认';
  const {symbol,name,triggerDate,confirmationDate,breakout,invalidation} = row;
  const title = prefix+' · '+name+' '+symbol;
  const detail = quote ? '最新成交 '+quote.price+' 元，完整分钟收盘 '+quote.minuteClose+' 元，行情时间 '+
    new Date(quote.quoteAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'。' : '';
  const body = detail+'放量突破后连续三个交易日收盘守位，个股公告已核验。突破位 '+breakout+' 元，失效位 '+invalidation+
    ' 元。确认日 '+confirmationDate+'。';
  const key = kind+':'+symbol+'@'+triggerDate;
  return {key,title,body,symbol,triggerDate,confirmationDate,breakout,invalidation,quoteAt:quote?.quoteAt??null,
    ...(quote ? {price:quote.price,minuteClose:quote.minuteClose,
      marketGeneratedAt:feed.marketGeneratedAt,scoreGeneratedAt:feed.scoreGeneratedAt} : {}),
    asOf:feed.asOf,newsCheckedAt:feed.newsCheckedAt,expires:Math.min(Date.parse(feed.validUntil),quote?.expires??Infinity)};
}

async function legacyCheck() {
  const dir = await activeData(root), calendar = await json(join(dir,'calendar.json'));
  const now = Date.now(), phase = sessionPhase(calendar,now);
  const result = {checkedAt:new Date(now).toISOString(),phase,state:phase,candidates:null,quoteFailures:0,events:[]};
  if (!['intraday','close_review'].includes(phase)) return result;
  const feed = await publicPayload();
  if (!feed || feed.dataThrough !== calendarExpectation(calendar,new Date()).expected) return {...result,state:'data_unverified'};
  result.candidates = feed.ready.length;
  result.state = 'checked';
  if (!feed.ready.length) return result;
  if (phase === 'close_review') {
    if (feed.dataThrough !== chinaMinute(now).date) return {...result,state:'awaiting_close'};
    result.events = feed.ready.map(row=>signal(row,'close',feed));
  } else {
    const market = await json(join(dir,'market.json'));
    if (market.generatedAt !== feed.marketGeneratedAt) return {...result,state:'batch_changed'};
    const prices = new Map(market.stocks.map(s=>[s.symbol,s.price]));
    for (let i=0;i<feed.ready.length;i+=4) {
      const batch = feed.ready.slice(i,i+4);
      const signals = await Promise.allSettled(batch.map(async row=>{
        const res = await fetch(minuteEndpoints(row.symbol).tencent,{signal:AbortSignal.timeout(5000),cache:'no-store'});
        if (!res.ok) throw Error('Quote HTTP '+res.status);
        const body = await res.json();
        const quote = entryQuote(row,prices.get(row.symbol),body,calendar,Date.now());
        return quote ? signal(row,'intraday',feed,quote) : null;
      }));
      for (const item of signals) {
        if (item.status === 'rejected') result.quoteFailures++;
        else if (item.value) result.events.push(item.value);
      }
    }
  }
  if (result.quoteFailures) result.state=result.quoteFailures === result.candidates ? 'quotes_unverified' : 'partial_quotes';
  if (result.events.length) {
    const fresh = await publicPayload();
    const matches = new Map((fresh?.ready||[]).map(r=>[r.id,r]));
    result.events = result.events.filter(e=>{
      const r=matches.get(e.symbol+'@'+e.triggerDate);
      return fresh?.marketGeneratedAt===feed.marketGeneratedAt && r?.confirmationDate===e.confirmationDate &&
        r.breakout===e.breakout && r.invalidation===e.invalidation && Date.now()<e.expires && sessionPhase(calendar,Date.now())===phase;
    });
  }
  return result;
}

async function collect(){
  const calendar=await json(join(await activeData(root),'calendar.json')),phase=sessionPhase(calendar,Date.now());
  const [legacy,watch]=await Promise.allSettled([legacyCheck(),watchEvents(phase,entryQuote)]);
  const result=legacy.status==='fulfilled'?legacy.value:{checkedAt:new Date().toISOString(),phase,state:'data_unverified',candidates:null,quoteFailures:0,events:[]};
  const {events,...status}=watch.status==='fulfilled'?watch.value:{state:'watch_unverified',events:[]};
  return {...result,watch:status,events:[...result.events,...events].filter(e=>e.expires>Date.now())};
}

function toast(event) {
  const powershell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const input = {...event,tag:createHash('sha256').update(event.key).digest('hex').slice(0,16)};
  const result = spawnSync(powershell,['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass',
    '-File',join(root,'workstation-alert-toast.ps1')],{input:JSON.stringify(input),encoding:'utf8',windowsHide:true,timeout:12000});
  const disposition = result.stdout?.trim();
  if (result.status !== 0 || !['SUBMITTED','MUTED'].includes(disposition)) throw Error('Windows notification submission failed');
  return disposition;
}

export function openDeliveries(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS delivered (channel TEXT, signal TEXT, at TEXT NOT NULL, PRIMARY KEY(channel,signal))');
  const seen = db.prepare('SELECT 1 FROM delivered WHERE channel=? AND signal=?');
  const insert = db.prepare('INSERT OR IGNORE INTO delivered VALUES (?,?,?)');
  db.exec('CREATE TABLE IF NOT EXISTS observations (signal TEXT PRIMARY KEY, first_seen TEXT NOT NULL, payload TEXT NOT NULL)');
  const record = db.prepare('INSERT OR IGNORE INTO observations VALUES (?,?,?)');
  const latest = db.prepare('SELECT first_seen, payload FROM observations ORDER BY first_seen DESC,signal LIMIT 12');
  const recentTriggers=db.prepare("SELECT first_seen,payload FROM observations WHERE first_seen>=? AND signal LIKE 'watchlive:%' ORDER BY first_seen DESC");
  return {pending:(channel,events)=>events.filter(e=>Date.now()<e.expires && !seen.get(channel,e.key)),
    missedWatch:(now=Date.now())=>recentTriggers.all(new Date(now-7*60000).toISOString()).flatMap(row=>{
      const e=JSON.parse(row.payload),expires=Date.parse(row.first_seen)+7*60000;
      if(now<e.expires||now>=expires||chinaMinute(now).date!==e.entrySession)return [];
      return [{...e,key:e.key,title:'观察股触发记录 · 当时报价已过期',body:e.title+'。'+e.body+' 这是刚才的观察记录，当前价格需要重新核对。',expires}];
    }),
    record:event=>record.run(event.key,new Date().toISOString(),JSON.stringify(event)),
    recent:()=>latest.all().map(row=>({firstSeen:row.first_seen,...JSON.parse(row.payload)})),
    mark:(channel,key)=>insert.run(channel,key,new Date().toISOString()),close:()=>db.close()};
}

async function saveStatus(name,value) {
  const path=join(privateDir,name), temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,JSON.stringify(value),{flag:'wx'});
  await rename(temp,path);
}

async function main([mode,...keys]) {
  if (mode === '--test-toast') {
    const banner=toast({key:'delivery-test',title:'Allen 工作站 · 通知通道测试',body:'这是一条送达测试。监控已安装，这条消息没有股票信号。',expires:Date.now()+90000});
    await saveStatus('entry-banner-state.json',{banner});
    console.log(banner); return;
  }
  if (!['--desktop','--chat','--ack-chat','--status'].includes(mode)) throw Error('Unknown monitor command');
  const db = openDeliveries(join(privateDir,'entry-alerts.sqlite3'));
  try {
    if (mode==='--ack-chat') {
      for (const key of keys) {
        if (!/^(?:(?:close|intraday|watchlive):(?:6\d{5}\.SS|[03]\d{5}\.SZ)@|(?:watchlist|paperpending|paperclose):)\d{4}-\d{2}-\d{2}$/.test(key)) throw Error('Invalid signal key');
        db.mark('chat',key);
      }
      return;
    }
    const [legacy,paper]=await Promise.allSettled([collect(),
      mode==='--desktop'?paperTick():mode==='--chat'?paperChat():Promise.resolve([])]);
    const check=legacy.status==='fulfilled'?legacy.value:{checkedAt:new Date().toISOString(),phase:'unknown',state:'data_unverified',events:[]};
    if(paper.status==='rejected')check.paperState='unavailable';
    if(mode==='--chat'&&paper.status==='fulfilled')check.events.push(...paper.value);
    if(mode==='--desktop'||mode==='--chat')for(const event of check.events){
      if(event.expires>Date.now()&&!/^paper(?:pending|close):/.test(event.key))db.record(event);
    }
    if (mode==='--desktop') {
      const {events,...status}=check;
      await saveStatus('entry-monitor-status.json',{...status,active:events,recent:db.recent()});
      for (const event of db.pending('desktop',check.events)) {
        if (Date.now()+1500 >= event.expires) continue;
        let banner;
        try {banner=toast(event);} catch {banner='FAILED';}
        await saveStatus('entry-banner-state.json',{banner});
        if (banner!=='SUBMITTED') break;
        db.mark('desktop',event.key);
      }
    } else {
      if(mode==='--chat'){
        const keys=new Set(check.events.map(e=>e.key));
        check.events=db.pending('chat',[...check.events,...db.missedWatch().filter(e=>!keys.has(e.key))]);
      }
      console.log(JSON.stringify(check));
    }
  } finally {db.close();}
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) await main(process.argv.slice(2));
