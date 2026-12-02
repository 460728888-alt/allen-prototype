import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUniverseEvents, eventImpact, replayStock, sectorRotation, visibleEvents, withLiveUniverseEvents } from './universe-layers.js';

const bank = '600000.SS', car = '600001.SS', home = '000001.SZ', auto = '000002.SZ';
const day = n => new Date(Date.UTC(2026, 9, n)).toISOString().slice(0, 10);
const stamp = (d, t = '09:00:00') => d + 'T' + t + '.000Z';
const dates = Array.from({length: 50}, (_,i) => day(i + 1)).filter(d => ![0,6].includes(new Date(d).getUTCDay()));
const today = dates.at(-1), yesterday = dates.at(-2);
const mk = (symbol, industry, up) => {
  const size = dates.length;
  const volume = Array(size).fill(100);
  volume[size - 2] = up ? 100 : 200;
  volume[size - 1] = up ? 200 : 100;
  const series = { close: dates.map((_,i) => 100 + i), volume, amount: dates.map((_,i) => 1_000 + i) };
  return { symbol, industry, name: symbol, marketCap: 12345, markers: [{id: 'compression', date: today}], series };
};
const market = () => ({ stocks: [mk(bank, '银行', true),mk(car,'银行',true),mk(home,'汽车',false),mk(auto,'汽车',false)],
  dates, generatedAt: stamp(today), dataThrough: today, events: [] });

test('replay keeps the selected session, real nulls and only dated research markers', () => {
  const data = market(), stock = data.stocks[0];
  const before = replayStock(data,stock,yesterday);
  assert.equal(before.close,100+dates.length-2); assert.equal(before.marketCap,null); assert.deepEqual(before.markers,[]);
  assert.equal(before.volumeRatio,1);
  assert.equal(replayStock(data,stock,today).volumeRatio,2);
  assert.equal(replayStock(data,stock,today).markers.length,1);
  stock.series.volume[dates.length - 6] = null;
  stock.series.close[dates.length - 2] = null;
  stock.series.amount[dates.length - 1] = null;
  const result = replayStock(data,stock,today);
  assert.equal(result.volumeRatio,null); assert.equal(result.changePct,null); assert.equal(result.amount,null);
  assert.equal(replayStock(data,stock,'2027-01-01').close,null);
});

test('sector activity pairs changes in matched issuers and never claims actual transferred capital', () => {
  const data = market();
  const view = sectorRotation(data,today);
  assert.equal(view.coverage.pairedActivity,4);
  const banking = view.rows.find(row=>row.industry === '银行');
  assert.equal(banking.activityPct,100); assert.equal(banking.activityChangePp,100);
  assert.equal(banking.sampleSharePct,50); assert.equal(banking.marketSharePct,null);
  assert.equal(banking.relativePct,0); assert.ok(banking.amountChangePct > 0);
  assert.deepEqual(view.shifts,[{from:'汽车',to:'银行',changePp:100,fromChangePp:-100,toChangePp:100}]);
  data.stocks[0].series.volume[dates.length-22] = null;
  data.stocks[0].series.amount[dates.length-1] = null;
  const partial = sectorRotation(data,today), bankRow = partial.rows.find(row=>row.industry === '银行');
  assert.equal(bankRow.pairedActivityCoverage,1); assert.equal(partial.shifts.length,0);
  assert.equal(bankRow.amount,null); assert.equal(bankRow.amountCoverage,1);
  assert.ok(partial.rows.every(row=>row.sampleSharePct===null));
  assert.ok(Math.abs(bankRow.observedSharePct - 100/3) < 1e-10);
  assert.equal(partial.coverage.amounts,3);
  assert.equal(bankRow.observedAmount,data.stocks[1].series.amount.at(-1));
  // An explicit numeric zero is different from an absent amount.
  data.stocks[0].series.amount[dates.length-1] = 0;
  assert.equal(sectorRotation(data,today).coverage.amounts,4);
});

test('changing prices, volumes, and turnover from later sessions cannot change the prior rotation', () => {
  const data = market(), prior = sectorRotation(data,yesterday);
  for(const stock of data.stocks) {
    for(const key of ['close','volume','amount']) stock.series[key][dates.length-1] = 99999;
  }
  assert.deepEqual(sectorRotation(data,yesterday), prior);
});

const eid = 'AN202612021832277681';
function indexItem(symbol, noticeDate, observedAt, title='已核对的公告标题') {
  return {symbol,title,noticeDate,id:eid,observedAt,url:'https://data.eastmoney.com/notices/detail/'+symbol.slice(0,6)+'/'+eid+'.html'};
}
function officialItem(symbol, sourceDate, observedAt, title='已核对的公告标题') {
  return {symbol,title,sourceDate,id:'1220034744',kind:'review',observedAt,url:'https://static.cninfo.com.cn/finalpage/'+sourceDate+'/1220034744.PDF'};
}
const getFeed = (generatedAt,events) => ({schema:1,source:'巨潮资讯',state:'partial',generatedAt,events,firstSeenHistory:[]});

test('event replay uses both disclosure date and observation time; later PDF cannot replace earlier evidence on replay', () => {
  const data = market(), publication = dates[5], seen = dates[7], pdf = dates[9];
  const indexed = indexItem(bank,publication,stamp(seen));
  const official = officialItem(bank,publication,stamp(pdf));
  const falseLink = {...indexed,symbol:home}; // URL names another company.
  data.events = buildUniverseEvents(data.stocks,[indexed,falseLink],getFeed(stamp(pdf),[official]),data.generatedAt);
  assert.equal(data.events.length,2);
  assert.equal(visibleEvents(data,dates[6]).length,0);
  assert.equal(visibleEvents(data,seen)[0].source,'东方财富公告索引');
  assert.equal(visibleEvents(data,pdf)[0].source,'巨潮资讯');
  assert.equal(visibleEvents(data,seen,{dayOnly:true}).length,1);
  assert.equal(visibleEvents(data,pdf,{dayOnly:true}).length,0);
  assert.deepEqual(buildUniverseEvents(data.stocks,[],null,data.generatedAt,data.events),data.events);
  const revised = {...indexed,title:'同编号不同标题'};
  assert.deepEqual(buildUniverseEvents(data.stocks,[indexed,revised],null,data.generatedAt),[]);
  assert.deepEqual(buildUniverseEvents(data.stocks,[{...indexed,observedAt:stamp(day(120))}],null,data.generatedAt),[]);
});

test('event propagation requires a dated directed contract and only measures mature returns after observation', () => {
  const data = market(), observed = dates[6];
  data.events = buildUniverseEvents(data.stocks,[indexItem(bank,dates[5],stamp(observed),'关于签订采购合同的公告')],null,data.generatedAt);
  const event = data.events[0], evidence={source:'巨潮资讯',title:'真实供应合同测试',url:officialItem(bank,dates[3],stamp(dates[3])).url,
    quote:'测试摘录',publishedAt:dates[3],observedAt:stamp(dates[4]),validThrough:today};
  const link={kind:'supplyChain',from:bank,to:car,directed:true,role:'supplier_to_customer',evidence};
  const edges=[link,{...link,kind:'coMovement',to:auto},{...link,to:home,evidence:{...evidence,observedAt:stamp(dates[8])}}];
  assert.deepEqual(eventImpact(data,event,dates[5],edges).direct,[]);
  const early=eventImpact(data,event,observed,edges);
  assert.deepEqual(early.direct,[bank]); assert.deepEqual(early.indirect.map(r=>r.symbol),[car]);
  // The issuer's disclosure was observed after the close, so the baseline is next session's close.
  assert.equal(early.anchorDate,null);
  const routine = { ...data, events: data.events.map(row => ({...row,title:'聘任董事的公告'})) };
  assert.deepEqual(eventImpact(routine,routine.events[0],observed,edges).indirect,[]);
  assert.match(early.indirect[0].basis,/采购合同/);
  const partial=eventImpact(data,event,dates[8],edges);
  assert.equal(partial.anchorDate,dates[7]); assert.ok(partial.outcomes[0].returnPct>0);
  assert.equal(partial.outcomes[0].through,dates[8]); assert.equal(partial.outcomes[1].returnPct,null);
  assert.equal(partial.outcomes[1].through,null);
  data.stocks[0].series.close[9]=null;
  assert.equal(eventImpact(data,event,today,edges).outcomes[1].returnPct,null);
  assert.equal(eventImpact(data,event,today,[{...link,validThrough:dates[5]}]).indirect.length,0);
});

test('live announcements have an independent timestamp; future or stale fetches never enter archived replay', () => {
  const data = market(), liveTime=stamp(today,'10:10:00'), now=Date.parse(liveTime);
  const item=officialItem(bank,today,stamp(today,'10:00:00'));
  const view={state:'partial',observedAt:liveTime,events:[item]};
  const updated=withLiveUniverseEvents(data,view,now);
  assert.equal(updated.generatedAt,data.generatedAt); assert.equal(updated.eventObservedThrough,liveTime);
  assert.equal(visibleEvents(updated,today).length,1);
  assert.deepEqual(visibleEvents(updated,yesterday),[]); assert.deepEqual(visibleEvents(data,today),[]);
  assert.equal(withLiveUniverseEvents(data,view,now+23*60000),data);
  assert.equal(withLiveUniverseEvents(data,view,now-1000),data);
});
