import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveNews,normalizeNewsFeed,newsImpact,hasCurrentIssuerCheck,NEWS_URL} from './live-news.js';

const clock=Date.parse('2026-12-02T07:21:00Z');
const iso=(value)=>new Date(value).toISOString();
const item=(patch={})=>({
 id:'1224783400',symbol:'600036.SS',title:'关于公司股票被实施退市风险警示暨停牌的公告',
 sourceDate:'2026-12-02',observedAt:iso(clock-20_000),
 url:'https://static.cninfo.com.cn/finalpage/2026-12-02/1224783400.PDF',kind:'risk',...patch
});
const feed=(events=[item()],patch={})=>({
 schema:1,source:'巨潮资讯',state:'partial',generatedAt:iso(clock-10_000),
 markets:{sse:{state:'partial'},szse:{state:'ok'}},events,...patch
});
const impact=(value,symbol='600036.SS')=>newsImpact(normalizeNewsFeed(value,clock),symbol);

test('valid own-market risk can trigger review in a bounded partial feed',()=>{
 assert.equal(impact(feed()).status,'review');
 assert.equal(impact(feed(),'000001.SZ').status,'none');
 assert.equal(impact(feed([item({kind:'info'})])).status,'none');
 assert.equal(impact(feed([item({kind:'review'})])).status,'watch');
});

test('missing own market, an old update and a failed feed cannot override current priority',()=>{
 assert.equal(impact(feed(undefined,{markets:{sse:{state:'failed'},szse:{state:'ok'}}})).status,'watch');
 const stale=feed([item({observedAt:iso(clock-24*60_000)})],{generatedAt:iso(clock-23*60_000)});
 assert.equal(normalizeNewsFeed(stale,clock).state,'stale');
 assert.equal(impact(stale).status,'watch');
 assert.equal(impact(feed(undefined,{state:'failed'})).status,'watch');
});

test('future and nonofficial evidence is discarded, conflicts stay pending',()=>{
 assert.equal(impact(feed([item({observedAt:iso(clock+1_000)})])).status,'none');
 assert.equal(impact(feed([item({url:'https://unrelated.example/article'})])).status,'none');
 assert.equal(normalizeNewsFeed(feed(undefined,{generatedAt:iso(clock+60_000)}),clock).state,'unavailable');
 assert.equal(impact(feed([item(),item({title:'另一个不同标题'})])).status,'watch');
 assert.equal(impact(feed([item(),item({id:'1262999999',kind:'review',title:'关于公司股票撤销退市风险警示的公告'})])).status,'watch');
});

test('failed or out-of-order refresh keeps a previously verified hold pending',async()=>{
 let time=clock,requests=0;
 const source=[feed(),null,feed([],{generatedAt:iso(clock-60_000)}),
  feed([],{generatedAt:iso(clock+44_000)})];
 const client=createLiveNews({now:()=>time,fetchImpl:async(url,options)=>{
  assert.ok(url.startsWith(NEWS_URL+'?v='));
  assert.equal(options.credentials,'omit');
  const next=source[requests++];
  return next?{ok:true,json:async()=>next}:{ok:false};
 }});
 await Promise.all([client.refresh(),client.refresh(true)]);
 assert.equal(requests,1);
 assert.equal(newsImpact(client.view(),'600036.SS').status,'review');
 time+=15_000;
 await client.refresh(true);
 assert.equal(client.view().state,'unavailable');
 assert.deepEqual([newsImpact(client.view(),'600036.SS').status,newsImpact(client.view(),'600036.SS').hold],['watch',true]);
 time+=15_000;
 await client.refresh(true);
 assert.equal(client.view().state,'unavailable');
 time+=15_000;
 await client.refresh(true);
 assert.equal(client.view().state,'partial');
 assert.equal(newsImpact(client.view(),'600036.SS').status,'watch');
});

const symbol='600036.SS';
const complete={state:'ok',error:null,requestedPages:1,receivedPages:1,providerRows:0,providerTotal:0,acceptedEvents:0};
const checked=(lookup=complete, events=[], patch={})=>feed(events,{since:'2026-12-01',through:'2026-12-02',
 coverage:{priority:{[symbol]:lookup}},...patch});

test('fresh complete issuer search is distinct from exchange coverage and expires on the clock',()=>{
 const view=normalizeNewsFeed(checked(),clock);
 assert.equal(hasCurrentIssuerCheck(view,symbol,clock),true);
 assert.equal(hasCurrentIssuerCheck(view,'000001.SZ',clock),false);
 assert.equal(hasCurrentIssuerCheck(view,symbol,new Date(clock+22*60_000)),false);
 for(const raw of [feed([]),checked({...complete,state:'partial'}),checked({...complete,requestedPages:0}),
  checked({...complete,providerTotal:5}),checked({...complete,error:'page_limit'}),checked(complete,[item()]),
  checked(complete,[],{markets:{sse:{state:'failed'},szse:{state:'ok'}}}),
  checked(complete,[],{since:'2026-11-30'}),checked(complete,[],{state:'failed'})]){
  assert.equal(hasCurrentIssuerCheck(normalizeNewsFeed(raw,clock),symbol,clock),false);
 }
 const one={...complete,providerRows:1,providerTotal:1,acceptedEvents:1};
 assert.equal(hasCurrentIssuerCheck(normalizeNewsFeed(checked(one,[item()]),clock),symbol,clock),true);
});

test('an earlier official hard risk stays on hold across a fresh browser session and a coverage gap',async()=>{
 const raw=checked(complete,[],{firstSeenHistory:[item()]});
 const view=normalizeNewsFeed(raw,clock);
 assert.equal(view.recentCount,0);
 assert.equal(hasCurrentIssuerCheck(view,symbol,clock),true);
 assert.deepEqual([newsImpact(view,symbol).status,newsImpact(view,symbol).hold],['watch',true]);
 let time=clock,ok=true;
 const client=createLiveNews({now:()=>time,fetchImpl:async()=>({ok,json:async()=>raw})});
 await client.refresh();
 assert.equal(newsImpact(client.view(),symbol).hold,true);
 time+=16_000;ok=false;await client.refresh(true);
 assert.equal(newsImpact(client.view(),symbol).hold,true);
 assert.equal(hasCurrentIssuerCheck(client.view(),symbol,time),false);
});
