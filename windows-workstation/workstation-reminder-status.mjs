import {readFile, rename, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {activeData} from './workstation-health.mjs';
import {calendarExpectation} from './allen-prototype/allen-prototype-main/lib/data-contract.js';
import {buildReminderNotices} from './allen-prototype/allen-prototype-main/scripts/build-reminder-notices.mjs';
import {NEWS_FRESHNESS_MS} from './allen-prototype/allen-prototype-main/live-news.js';

const base = fileURLToPath(new URL('.', import.meta.url));
const remote = 'https://raw.githubusercontent.com/460728888-alt/allen-prototype/refs/heads/news-feed/buy-review-notices.json';

export function verifiedReminders(feed, now = Date.now()) {
  const asOf = Date.parse(feed?.asOf), expires = Date.parse(feed?.validUntil), news = Date.parse(feed?.newsCheckedAt);
  if (feed?.schema !== 1 || feed.version !== 'buy-review-notices-1' || feed.state !== 'checked' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(feed.dataThrough) || !Number.isFinite(asOf) || asOf > now ||
      !Number.isFinite(news) || news > asOf || !Number.isFinite(expires) || expires <= now ||
      expires <= news || expires > news + NEWS_FRESHNESS_MS ||
      !Array.isArray(feed.ready) || feed.ready.length > 1200) return null;
  const rows = [], symbols = new Set();
  for (const row of feed.ready) {
    if (!/^(?:6\d{5}\.SS|[03]\d{5}\.SZ)$/.test(row?.symbol) ||
        symbols.has(row.symbol) || row.confirmationDate !== feed.dataThrough || row.triggerDate >= row.confirmationDate ||
        row.breakout <= row.invalidation ||
        ![row.triggerDate, row.confirmationDate].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) ||
        ![row.breakout, row.invalidation].every(n => Number.isFinite(n) && n > 0)) return null;
    symbols.add(row.symbol);
    rows.push(JSON.stringify([row.symbol,row.triggerDate,row.confirmationDate,row.breakout,row.invalidation]));
  }
  return {through:feed.dataThrough, rows:rows.sort(), expires};
}

export async function publicPayload() {
  const dir = await activeData(base);
  const read = async (file, path = dir) => JSON.parse(await readFile(join(path,file + '.json'),'utf8'));
  const [market,status,calendar,opportunities,feed,rawNews] = await Promise.all([
    ...['market','status','calendar','opportunities','buy-reminders'].map(name => read(name)),
    read('local-news',join(base,'allen-prototype','allen-prototype-main','data')),
  ]);
  const now = new Date();
  const result = buildReminderNotices({market,status,calendar,opportunities,feed,rawNews},now);
  const calendarCheck = calendarExpectation(calendar,now);
  if (!calendarCheck.verified || result.dataThrough !== calendarCheck.expected ||
      status.closingCheck?.date !== result.dataThrough || !verifiedReminders(result, +now)) return null;
  // Reconstruct every outward field from the public rules and checked market.
  const stocks = new Map(market.stocks.map(item => [item.symbol,item]));
  const ready = result.ready.map(({symbol,triggerDate,confirmationDate,breakout,invalidation}) => {
    const stock = stocks.get(symbol);
    if (stock?.source?.closingCheck?.state !== 'match') throw Error('Unverified public reminder');
    return {id:symbol + '@' + triggerDate, symbol, name:stock.name, triggerDate, confirmationDate, breakout, invalidation};
  });
  return {schema:1,version:'buy-review-notices-1',producer:'allen-windows',asOf:result.asOf,state:'checked',
    marketGeneratedAt:market.generatedAt,scoreGeneratedAt:opportunities.generatedAt,dataThrough:market.dataThrough,
    newsCheckedAt:result.newsCheckedAt,validUntil:result.validUntil,ready};
}

async function publish() {
  const payload = await publicPayload();
  if (!payload) { console.log('No current public payload to publish'); return; }
  const token = process.env.ALLEN_REMINDER_GITHUB_TOKEN;
  if (!token) throw Error('Local GitHub permission unavailable');
  const api = 'https://api.github.com/repos/460728888-alt/allen-prototype/contents/buy-review-notices.json';
  const headers = {Authorization:'Bearer ' + token, Accept:'application/vnd.github+json','User-Agent':'Allen-Windows-Reminder'};
  const res = await fetch(api + '?ref=news-feed',{headers,signal:AbortSignal.timeout(10000)});
  if (!res.ok) throw Error('Public reminder read HTTP ' + res.status);
  const file = await res.json();
  if (file.path !== 'buy-review-notices.json' || !/^[0-9a-f]{40}$/.test(file.sha) || file.encoding !== 'base64') throw Error('Unexpected GitHub file');
  const prior = JSON.parse(Buffer.from(file.content,'base64').toString('utf8'));
  if (prior.dataThrough > payload.dataThrough || Date.parse(prior.asOf) >= Date.parse(payload.asOf)) return;
  const previous = verifiedReminders(prior), next = verifiedReminders(payload);
  if (!next || (previous && previous.through === next.through && previous.expires >= next.expires &&
      JSON.stringify(previous.rows) === JSON.stringify(next.rows))) return;
  const put = await fetch(api,{method:'PUT',headers:{...headers,'Content-Type':'application/json'},signal:AbortSignal.timeout(15000),
    body:JSON.stringify({branch:'news-feed',sha:file.sha,message:'Sync checked public buy-review notices',
      content:Buffer.from(JSON.stringify(payload)+'\n','utf8').toString('base64')})});
  if (!put.ok) throw Error('Public reminder write HTTP ' + put.status);
  console.log('Current public reminder published');
}

export function compareReminderFeeds(publicFeed, localFeed, expected, now = Date.now()) {
  const published = verifiedReminders(publicFeed,now), local = verifiedReminders(localFeed,now);
  const current = published && published.through === expected;
  const state = !publicFeed ? 'read_failed' : !expected ? 'calendar_unavailable' : !current ? 'public_unavailable'
    : local?.through !== expected ? 'local_unavailable' : JSON.stringify(published.rows) === JSON.stringify(local.rows) ? 'match' : 'different';
  const isNotice = publicFeed?.schema === 1 && publicFeed.version === 'buy-review-notices-1';
  const iso = date => typeof date === 'string' && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : null;
  return {state,checkedAt:new Date(now).toISOString(), validUntil:state === 'match' ? new Date(Math.min(local.expires,published.expires)).toISOString() : null,
    publicProducer:isNotice ? (publicFeed.producer === 'allen-windows' ? 'windows' : publicFeed.producer == null ? 'github' : 'unknown') : null,
    publicAsOf:isNotice ? iso(publicFeed.asOf) : null, publicValidUntil:isNotice ? iso(publicFeed.validUntil) : null,
    publicReadyCount:current ? published.rows.length : null, expectedThrough:expected};
}

async function check() {
  const [pub, local, calendar] = await Promise.allSettled([
    fetch(remote, {headers:{Accept:'application/json'}, signal:AbortSignal.timeout(8000)}).then(r => {
      if (!r.ok) throw Error('Public notice unavailable');
      return r.json();
    }),
    readFile(join(base,'allen-prototype','allen-prototype-main','data','local-buy-review-notices.json'),'utf8').then(JSON.parse),
    activeData(base).then(dir => readFile(join(dir,'calendar.json'),'utf8')).then(JSON.parse),
  ]);
  const now = new Date();
  const expected = calendar.status === 'fulfilled' ? calendarExpectation(calendar.value,now) : null;
  const result = compareReminderFeeds(pub.value, local.value, expected?.verified ? expected.expected : null, +now);
  const file = join(base, 'workstation-private', 'reminder-sync-status.json');
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(result), {flag:'wx'});
  await rename(temp,file);
  console.log('Public reminder status ' + result.state);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.includes('--publish')) await publish();
  else if (process.argv.includes('--public-payload')) console.log(JSON.stringify(await publicPayload()));
  else await check();
}
