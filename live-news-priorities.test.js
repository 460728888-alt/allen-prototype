import test from 'node:test';
import assert from 'node:assert/strict';
import { prioritizeIssuerLookups } from './scripts/live-news-priorities.mjs';

test('confirmed symbols win the bounded issuer queries, rotating overflow across updates',()=>{
  const stocks=Array.from({length:10},(_,i)=>'60000'+i+'.SS');
  const first=prioritizeIssuerLookups(stocks.slice(0,8),[stocks[8]],[stocks[9]]);
  assert.deepEqual(first,stocks.slice(0,6));
  const next=prioritizeIssuerLookups(stocks.slice(0,8),[stocks[8]],[stocks[9]],first);
  assert.deepEqual(next,[...stocks.slice(6,8),...stocks.slice(0,4)]);
  assert.deepEqual(prioritizeIssuerLookups([stocks[2],stocks[2]],['600001.SZ',stocks[1]],
    [stocks[0],stocks[1],stocks[2],stocks[3]]),[stocks[2],stocks[1],stocks[0],stocks[3]]);
});
