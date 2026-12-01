import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseOfficialFiling, cleanOfficialFiling, officialIssuerDirectory, safeOfficialPdf} from './official-filing.js';

const asOf = '2026-12-01T08:30:00.000Z';
const match = {symbol:'600519.SS', orgId:'gssh0600519', reportDate:'2025-12-31', noticeDate:'2026-04-17', observedAt:asOf};
const official = {
  secCode:'600519', orgId:'gssh0600519', announcementId:'1225114741',
  announcementTitle:'贵州茅台：2025年年度报告', adjunctType:'PDF',
  announcementTime:Date.parse('2026-04-17T00:00:00+08:00'), adjunctUrl:'finalpage/2026-04-17/1225114741.PDF',
};
test('issuer directory accepts only exact verified code and excludes ambiguous ids', () => {
  const data = {stockList:[{code:'600519',orgId:'gssh0600519'},{code:'300750',orgId:'gssh0300750'},
    {code:'000858',orgId:'gssz0000858'},{code:'000858',orgId:'9900000858'}]};
  assert.deepEqual([...officialIssuerDirectory(data, ['600519.SS','300750.SZ','000858.SZ'])], [['600519.SS','gssh0600519']]);
});
test('a next-year annual filing is matched by issuer, period and disclosure day', () => {
  const good = chooseOfficialFiling([official, {...official}], match);
  assert.equal(good.state, 'matched');
  assert.equal(good.filing.bodyChecked, false);
  assert.equal(good.filing.publishedDay, '2026-04-17');
  assert.equal(good.filing.url, 'https://static.cninfo.com.cn/finalpage/2026-04-17/1225114741.PDF');
  assert.equal(chooseOfficialFiling([{...official, announcementTime:Date.parse('2026-04-18T00:00:00+08:00')}], match).state, 'date_disagreement');
  assert.equal(chooseOfficialFiling([{...official, orgId:'gssh0000020'}], match).state, 'not_matched');
  assert.equal(chooseOfficialFiling([official, {...official, announcementId:'1225114742', adjunctUrl:'finalpage/2026-04-17/1225114742.PDF'}], match).state, 'ambiguous');
});
test('a summary, English version, revised title or correction can never match the original full report', () => {
  for (const title of ['贵州茅台：2025年年度报告摘要','2025年年度报告（修订版）','关于修订2025年年度报告','2025年年度报告（英文版）','2024年年度报告','港股2025年年度报告']) {
    assert.equal(chooseOfficialFiling([{...official, announcementTitle:title}], match).state, 'not_matched');
  }
});
test('unsafe source and future evidence never appear in a saved historical view', () => {
  const f = chooseOfficialFiling([official], match).filing;
  const report = {reportDate:match.reportDate, noticeDate:match.noticeDate};
  assert.ok(cleanOfficialFiling(f, {report, symbol:match.symbol, cutoff:Date.parse(asOf)}));
  assert.equal(cleanOfficialFiling(f, {report, symbol:match.symbol, cutoff:Date.parse(asOf)-1}), null);
  for (const url of [f.url+'?x=1', f.url.replace('static.cninfo.com.cn','static.cninfo.com.cn.evil.com'),
    'javascript:alert(1)', f.url.replace('2026-04-17','2026-02-31')]) {
    assert.equal(safeOfficialPdf(url), null);
  }
  assert.equal(cleanOfficialFiling({...f, reportDate:'2025-09-30'}, {report, symbol:match.symbol, cutoff:Date.parse(asOf)}),null);
});


test('announcement ID agrees with the actual PDF path',()=>{
 assert.equal(chooseOfficialFiling([{...official, announcementId:'1234567890'}],match).state,'not_matched');
 const f=chooseOfficialFiling([official],match).filing;
 assert.equal(cleanOfficialFiling({...f,id:'1234567890'}, {report:match,symbol:match.symbol,cutoff:Date.parse(asOf)}),null);
});
