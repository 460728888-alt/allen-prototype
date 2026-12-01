import test from 'node:test';
import assert from 'node:assert/strict';
import {collectOfficialFilings} from './official-filing-source.js';

const symbol = '301029.SZ', reportDate = '2026-09-30', noticeDate = '2026-10-27';
const now = Date.parse('2026-12-01T10:00:00Z');
const filings = {announcements:[{secCode:'301029',orgId:'gssz0301029',adjunctType:'PDF',announcementId:'1200203045',
  announcementTitle:'怡合达：2026年三季度报告（A股）',announcementTime:Date.parse(noticeDate+'T00:00:00+08:00'),
  adjunctUrl:'finalpage/'+noticeDate+'/1200203045.PDF'}],totalRecordNum:1,hasMore:false};
const sample = () => ({[symbol]:{symbol,financial:{reports:[{reportDate,noticeDate,metrics:{netProfit:1000}}]}}});
const directory = {stockList:[{code:'301029',orgId:'gssz0301029'}]};
test('full source match checks exact market and dates, without changing financial metrics', async()=>{
 const b=sample(), formCalls=[];
 const scope=await collectOfficialFilings(b,[symbol],{clock:()=>now,deadline:now+20000,fetchImpl:async(url,params)=>{
  if(params.method==='GET')return {ok:true,json:async()=>directory};
  formCalls.push(params.body);return {ok:true,json:async()=>filings};
 }});
 assert.equal(formCalls.length,1);assert.equal(formCalls[0].get('column'),'szse');
 assert.equal(formCalls[0].get('stock'),'301029,gssz0301029');
 assert.equal(scope.states.matched,1);assert.equal(scope.withMatched,1);
 assert.equal(b[symbol].financial.reports[0].metrics.netProfit,1000);
 assert.equal(b[symbol].financial.reports[0].officialFiling.numericMatchChecked,false);
});
test('source failure and partial pagination do not create an official link', async()=>{
 for(const failure of ['directory','incomplete']){
  const b=sample();
  const scope=await collectOfficialFilings(b,[symbol],{clock:()=>now,deadline:now+20000,fetchImpl:async(url,params)=>{
   if(params.method==='GET')return failure==='directory'?{ok:false,status:503}:{ok:true,json:async()=>directory};
   return {ok:true,json:async()=>({...filings,hasMore:true,totalRecordNum:55})};
  }});
  assert.equal(scope.states.failed,1);
  assert.equal(b[symbol].financial.reports[0].officialFiling,undefined);
  assert.equal(b[symbol].financial.reports[0].metrics.netProfit,1000);
 }
});
