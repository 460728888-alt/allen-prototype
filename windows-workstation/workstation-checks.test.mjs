import assert from 'node:assert/strict';
import test from 'node:test';
import {compareClose,confirmStarVolume} from './workstation-close-check.mjs';
import {verifiedReminders,compareReminderFeeds} from './workstation-reminder-status.mjs';
import {insufficientReasons} from './workstation-health.mjs';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {openPersonalArchive,validatePersonal} from './workstation-personal-db.mjs';

const date = '2026-12-04', generatedAt = '2026-12-04T08:20:00Z';
const market = {dataThrough:date,generatedAt};
const bar = {date,complete:true,scaleFactor:1,open:10.01,close:10.02,high:10.03,low:10,volume:12345};
const detail = {...market,symbol:'688001.SS',currency:'CNY',data:{complete:true,state:'ok',priceBasis:'judgment_day_raw'},history:[bar]};
const day = [date,'10.010','10.020','10.030','10.000','123.000'];
const body = (...rows) => ({code:0,data:{sh688001:{day:rows}}});
test('coverage counts each stated reason once per insufficient stock', () => {
  const stock = (state,reasons) => ({data:{state,reasons}});
  assert.deepEqual(insufficientReasons([stock('ok',['a']),stock('insufficient',['a','a','b']),stock('insufficient',['a']),
    stock('insufficient',[])]),[{reason:'a',count:2},{reason:'b',count:1},{reason:'原因待核查',count:1}]);
});
test('checks ticker, session, raw basis and four prices before accepting a reported volume', () => {
  assert.equal(compareClose(detail,market,body(day)),'match');
  assert.equal(compareClose({...detail,generatedAt:'other'},market,body(day)),'invalid_detail');
  assert.equal(compareClose({...detail,symbol:'600036.SS'},market,body(day)),'unverified');
  assert.equal(compareClose(detail,market,body(day,day)),'unverified');
  assert.equal(compareClose(detail,market,body(['2026-12-03',...day.slice(1)])),'unverified');
  assert.equal(compareClose(detail,market,body([date,'10.020',...day.slice(2)])),'price_mismatch');
  assert.equal(compareClose(detail,market,body([...day.slice(0,5),'125'])),'volume_mismatch');
});
test('STAR share precision requires independent agreement on units, date, four prices and volume', () => {
  const share = body([...day.slice(0,5),'12345.000']);
  const sina = {day:date,open:'10.010',close:'10.020',high:'10.030',low:'10.000',volume:'12345'};
  assert.equal(confirmStarVolume(detail,share,[sina]),true);
  assert.equal(confirmStarVolume(detail,share,[{...sina,volume:'12346'}]),false);
  assert.equal(confirmStarVolume(detail,share,[{...sina,high:'10.04'}]),false);
  assert.equal(confirmStarVolume(detail,share,[sina,sina]),false);
  assert.equal(confirmStarVolume(detail,body(day),[sina]),false);
  assert.equal(confirmStarVolume({...detail,symbol:'600036.SS'},share,[sina]),false);
});
test('only current public checks can report an empty reminder set', () => {
  const asOf = '2026-12-06T07:00:00Z', now = Date.parse(asOf) + 2000;
  const feed = {schema:1,version:'buy-review-notices-1',asOf,newsCheckedAt:asOf,
    state:'checked',dataThrough:date,validUntil:'2026-12-06T07:15:00Z',ready:[]};
  assert.deepEqual(verifiedReminders(feed,now).rows,[]);
  assert.equal(verifiedReminders({...feed,state:'unavailable'},now),null);
  assert.equal(verifiedReminders({...feed,validUntil:asOf},now),null);
  assert.equal(verifiedReminders({...feed,ready:[{symbol:'invalid'}]},now),null);
  assert.equal(compareReminderFeeds(feed,feed,date,now).publicReadyCount,0);
  assert.equal(compareReminderFeeds(feed,feed,date,now).state,'match');
  assert.equal(compareReminderFeeds(feed,feed,'2026-12-07',now).publicReadyCount,null);
  assert.equal(compareReminderFeeds(feed,feed,null,now).state,'calendar_unavailable');
  assert.equal(compareReminderFeeds(null,feed,date,now).state,'read_failed');
  assert.equal(compareReminderFeeds(feed,feed,date,Date.parse(feed.validUntil)).state,'public_unavailable');
  assert.equal(compareReminderFeeds({...feed,producer:'allen-windows'},null,date,now).publicProducer,'windows');
});

test('migrates existing JSON, preserves earlier and late revisions, isolates clients and survives reopening', () => {
  const dir = mkdtempSync(join(tmpdir(),'allen-archive-test-'));
  const client = '00000000-0000-4000-a000-000000000001', other = '00000000-0000-4000-a000-000000000002';
  const base = {schema:1,riskBudget:null,portfolio:[],notes:[],research:[],watchlist:[],updatedAt:null};
  const make = (updatedAt, watchlist) => JSON.stringify({...base,updatedAt,watchlist});
  const first = make(null,[]), second = make('2026-12-04T04:00:00Z',['000001.SZ']), late = make('2026-12-03T04:00:00Z',['600036.SS']);
  const exports = join(dir,'browser-exports'), current = join(exports,client+'.json');
  mkdirSync(exports); writeFileSync(current,first);
  let archive;
  try {
    archive = openPersonalArchive(dir);
    const oldest = archive.list(client,Number.MAX_SAFE_INTEGER).current;
    assert.equal(archive.save(client,second,validatePersonal(second)),true);
    assert.equal(archive.save(client,second,validatePersonal(second)),true);
    assert.equal(archive.save(client,late,validatePersonal(late)),false);
    assert.equal(archive.list(client,Number.MAX_SAFE_INTEGER).revisions.length,3);
    assert.equal(archive.download(other,oldest),null);
    assert.equal(archive.download(client,oldest),first);
    assert.equal(readFileSync(current,'utf8'),second);
    archive.close(); archive = openPersonalArchive(dir);
    assert.equal(archive.list(client,Number.MAX_SAFE_INTEGER).revisions.length,3);
    assert.equal(archive.download(client,archive.list(client,Number.MAX_SAFE_INTEGER).current),second);
  } finally {
    archive?.close();
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    assert.ok(basename(dir).startsWith('allen-archive-test-'));
    rmSync(dir,{recursive:true,force:true});
  }
});
