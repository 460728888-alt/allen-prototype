import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyAnnouncement, collectLiveNews } from './scripts/collect-live-news.mjs';

const now = Date.parse('2026-12-02T03:00:00.000Z');
const published = Date.parse('2026-12-01T22:00:00.000Z');
const directory = { stockList: [
  { code: '600276', orgId: 'gssh600276' },
  { code: '000858', orgId: 'gssz000858' },
] };
const sh = {
  secCode: '600276', orgId: 'gssh600276', announcementId: '122600001',
  announcementTitle: '关于公司股票交易被实施其他风险警示的公告',
  announcementTime: published, adjunctType: 'PDF',
  adjunctUrl: 'finalpage/2026-12-02/122600001.PDF',
};
const sz = {
  secCode: '000858', orgId: 'gssz000858', announcementId: '122600002',
  announcementTitle: '关于召开股东会的公告',
  announcementTime: published, adjunctType: 'PDF',
  adjunctUrl: 'finalpage/2026-12-02/122600002.PDF',
};

const response = (announcements, totalRecordNum = announcements?.length ?? 0, hasMore = false) =>
  ({ announcements, totalRecordNum, hasMore });

function fixture(routes, options = {}) {
  const calls = [];
  const fetchImpl = async (target, request) => {
    const url = new URL(target);
    assert.equal(url.origin, 'https://www.cninfo.com.cn');
    if (url.pathname === '/new/data/szse_stock.json') {
      assert.equal(request.method, 'GET');
      const lookup = options.directory ?? directory;
      return new Response(JSON.stringify(lookup));
    }
    assert.equal(url.pathname, '/new/hisAnnouncement/query');
    assert.equal(request.method, 'POST');
    assert.equal(request.body.get('seDate'), '2026-12-01~2026-12-02');
    assert.equal(request.body.get('category'), '');
    const exchange = request.body.get('column');
    const stock = request.body.get('stock');
    const key = stock ? stock.split(',')[0] : exchange;
    if (stock) {
      assert.equal(stock, key + ',' + directory.stockList.find(row => row.code === key).orgId);
      assert.equal(exchange, key.startsWith('6') ? 'sse' : 'szse');
    }
    assert.equal(request.body.get('plate'), stock ? '' : exchange === 'sse' ? 'shmb;shkcp;' : 'szmb;szcy;');
    const page = Number(request.body.get('pageNum'));
    assert.equal(page, 1);
    calls.push({ key, page });
    const data = routes[key]?.[page - 1];
    if (data instanceof Error) throw data;
    if (data === undefined) throw Error('unexpected_request');
    return new Response(JSON.stringify(data));
  };
  return { calls, fetchImpl };
}

test('recent official notices verify exchange, issuer, source day and safe attachment', async () => {
  const { fetchImpl } = fixture({ sse: [response([sh])], szse: [response([sz])] });
  const result = await collectLiveNews({ fetchImpl, clock: () => now });
  assert.equal(result.state, 'ok');
  assert.equal(result.generatedAt, new Date(now).toISOString());
  assert.equal(result.through, '2026-12-02');
  assert.deepEqual(result.events.map(x => [x.symbol, x.kind]), [['000858.SZ', 'info'], ['600276.SS', 'risk']]);
  assert.equal(result.events[1].sourceDate, '2026-12-02');
  assert.equal(result.events[1].observedAt, new Date(now).toISOString());
  assert.equal(result.events[1].url, 'https://static.cninfo.com.cn/' + sh.adjunctUrl);
});

test('one market can fail or be capped without erasing verified rows in the other market', async () => {
  const { calls, fetchImpl } = fixture({ sse: [response([sh], 80, true)], szse: [Error('http_403')] });
  const result = await collectLiveNews({ fetchImpl, clock: () => now });
  assert.equal(result.state, 'partial');
  assert.equal(result.events.length, 1);
  assert.equal(result.markets.sse.error, 'page_limit');
  assert.equal(result.markets.szse.state, 'failed');
  assert.equal(result.markets.szse.error, 'http_403');
  assert.deepEqual(calls, [{ key: 'sse', page: 1 }, { key: 'szse', page: 1 }]);
});

test('forged identities, future dates, conflicting copies and unsafe attachments do not become evidence', async () => {
  const { fetchImpl } = fixture({
    sse: [response([sh, { ...sh, announcementTitle: '关于公告内容更正的公告' },
      { ...sh, orgId: 'forged' }, { ...sh, announcementTime: now + 60_000 },
      { ...sh, adjunctUrl: 'https://evil.invalid/122600001.PDF' }, sz])],
    szse: [response(null)],
  });
  const result = await collectLiveNews({ fetchImpl, clock: () => now });
  assert.equal(result.state, 'partial');
  assert.equal(result.markets.sse.rejectedRows, 5);
  assert.equal(result.markets.sse.error, 'unverified_rows');
  assert.equal(result.markets.szse.state, 'ok');
  assert.deepEqual(result.events, []);
});

test('previous observations survive only for an identical fresh verified notice', async () => {
  const { fetchImpl } = fixture({ sse: [response([sh])], szse: [response([sz])] });
  const earlier = new Date(now - 60_000).toISOString();
  const previous = { schema: 1, source: '巨潮资讯', events: [
    { id: sh.announcementId, symbol: '600276.SS', sourceDate: '2026-12-02', title: sh.announcementTitle,
      url: 'https://static.cninfo.com.cn/' + sh.adjunctUrl, observedAt: earlier },
    { id: sz.announcementId, symbol: '000858.SZ', sourceDate: '2026-12-02', title: '同编号的旧标题',
      url: 'https://static.cninfo.com.cn/' + sz.adjunctUrl, observedAt: earlier },
    { id: '122600099', symbol: '000858.SZ', sourceDate: '2026-12-02', title: '未再次出现的旧公告',
      url: 'https://static.cninfo.com.cn/finalpage/2026-12-02/122600099.PDF', observedAt: earlier },
  ] };
  const result = await collectLiveNews({ fetchImpl, clock: () => now, previous });
  assert.equal(result.events.length, 2);
  assert.equal(result.events.find(x => x.symbol === '600276.SS').observedAt, earlier);
  assert.equal(result.events.find(x => x.symbol === '000858.SZ').observedAt, new Date(now).toISOString());
});

test('a failed directory gives no stale events and no unverified all-market coverage', async () => {
  const { fetchImpl, calls } = fixture({}, { directory: {} });
  const result = await collectLiveNews({ fetchImpl, clock: () => now, previous: { events: [sh] } });
  assert.equal(result.state, 'failed');
  assert.deepEqual(result.events, []);
  assert.equal(result.markets.sse.error, 'issuer_directory_format');
  assert.equal(result.markets.szse.error, 'issuer_directory_format');
  assert.deepEqual(calls, []);
});

test('priority lookups add extra verified announcements and distinguish verified empty data', async () => {
  const { calls, fetchImpl } = fixture({
    sse: [response(null)], szse: [response([sz], 103, true)],
    '600276': [response([sh])], '000858': [response(null)],
  });
  const result = await collectLiveNews({ fetchImpl, clock: () => now,
    prioritySymbols: ['600276.SS', '000858.SZ', '600276.SS', '000858.SS'] });
  assert.equal(result.state, 'partial');
  assert.equal(result.markets.sse.priorityChecked, 1);
  assert.equal(result.markets.szse.priorityChecked, 1);
  assert.equal(result.coverage.priority['000858.SZ'].state, 'ok');
  assert.equal(result.coverage.priority['000858.SZ'].acceptedEvents, 0);
  assert.equal(result.events.some(item => item.symbol === '600276.SS'), true);
  assert.deepEqual(calls.map(call => call.key).sort(), ['000858', '600276', 'sse', 'szse']);
});

test('wrong-issuer rows disqualify an apparently successful priority response', async () => {
  const { fetchImpl } = fixture({
    sse: [response(null)], szse: [response(null)],
    '600276': [response([sh, sz], 100, true)], '000858': [response([], 100, true)],
  });
  const result = await collectLiveNews({ fetchImpl, clock: () => now, prioritySymbols: ['600276.SS', '000858.SZ'] });
  assert.equal(result.state, 'partial');
  assert.equal(result.coverage.priority['600276.SS'].state, 'failed');
  assert.equal(result.coverage.priority['600276.SS'].error, 'priority_identity_mismatch');
  assert.equal(result.coverage.priority['000858.SZ'].error, 'empty_response_unverified');
  assert.equal(result.markets.sse.priorityChecked, 0);
  assert.deepEqual(result.events, []);
});

test('a transient outage preserves first observation separately from current active evidence', async () => {
  const previous = await collectLiveNews({ fetchImpl: fixture({ sse: [response([sh])], szse: [response(null)] }).fetchImpl, clock: () => now });
  const outage = await collectLiveNews({
    fetchImpl: fixture({ sse: [Error('http_403')], szse: [Error('http_403')] }).fetchImpl,
    clock: () => now + 60_000, previous,
  });
  assert.equal(outage.state, 'failed');
  assert.deepEqual(outage.events, []);
  assert.equal(outage.firstSeenHistory[0].id, sh.announcementId);
  const resumed = await collectLiveNews({
    fetchImpl: fixture({ sse: [response([sh])], szse: [response(null)] }).fetchImpl,
    clock: () => now + 120_000, previous: outage,
  });
  assert.equal(resumed.events[0].observedAt, previous.events[0].observedAt);
  assert.deepEqual(resumed.firstSeenHistory, []);
});

test('market notices cannot infer active halts or make ordinary titles affect the ranking', () => {
  assert.equal(classifyAnnouncement('关于公司股票交易被实施其他风险警示的公告'), 'risk');
  assert.equal(classifyAnnouncement('关于公司股票将被终止上市的公告（香港联交所）'), 'review');
  assert.equal(classifyAnnouncement('关于公司股票可能被实施退市风险警示的公告'), 'review');
  assert.equal(classifyAnnouncement('关于撤销公司股票退市风险警示的公告'), 'review');
  assert.equal(classifyAnnouncement('关于公司股票复牌的公告'), 'review');
  assert.equal(classifyAnnouncement('关于参股公司进入退市整理期的公告'), 'review');
  assert.equal(classifyAnnouncement('关于召开股东会的提示性公告'), 'info');
});

test('conflicting copies disqualify an individually queried issuer',async()=>{
 const {fetchImpl}=fixture({sse:[response([sh])],szse:[response(null)],
  '600276':[response([{...sh,announcementTitle:'更正后的不同标题'}])]});
 const result=await collectLiveNews({fetchImpl,clock:()=>now,prioritySymbols:['600276.SS']});
 assert.equal(result.coverage.priority['600276.SS'].state,'partial');
 assert.equal(result.coverage.priority['600276.SS'].error,'conflicting_rows');
});

test('a verified hard risk survives a new search window and changed copy of the same official ID',async()=>{
 const earlier=new Date(now-2*86_400_000).toISOString();
 const old={symbol:'600276.SS',id:sh.announcementId,sourceDate:'2026-11-30',observedAt:earlier,
  title:sh.announcementTitle,url:'https://static.cninfo.com.cn/'+sh.adjunctUrl};
 const previous={schema:1,source:'巨潮资讯',events:[old]};
 const {fetchImpl}=fixture({sse:[response([{...sh,announcementTitle:'关于召开股东会的公告'}])],szse:[response(null)]});
 const repeat=async previous=>collectLiveNews({fetchImpl,clock:()=>now,previous});
 const once=await repeat(previous), twice=await repeat(once);
 for(const result of [once,twice]){
  assert.equal(result.firstSeenHistory[0].kind,'risk');
  assert.equal(result.firstSeenHistory[0].observedAt,earlier);
 }
});
