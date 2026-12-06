import test from 'node:test';
import assert from 'node:assert/strict';
import {connectPersonalStore,createLocalClient,localNewsFetch} from './local-client.js';
import {createPersonalStore} from './personal-store.js';

const memory=()=>{const values=new Map();return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
function server(){
 let revision=0,offline=false,nextResponse=null;
 const storage=memory(),store=createPersonalStore({storage});
 const calls=[];
 const fetchImpl=async(url,options={})=>{
  calls.push({url,options});if(offline)throw Error('offline');
  if(url.endsWith('/status'))return json({mode:'local',revision,backups:{count:1,latestAt:'2026-12-03T08:00:00Z'}});
  if(url.endsWith('/followup'))return json({ledger:null,summary:null});
  if(url.endsWith('/state'))return json({revision,data:store.read()});
  if(url.endsWith('/backup'))return json({createdAt:'2026-12-03T08:00:00Z',revision,kind:'manual'});
  assert.equal(options.headers['X-Allen-Local'],'1');
  const command=JSON.parse(options.body);
  if(nextResponse){const fn=nextResponse;nextResponse=null;return fn(command)}
  if(command.expectedRevision!==revision)return json({error:'conflict',revision,data:store.read()},409);
  let result;
  try{result=store[command.action](...command.args)}catch(error){return json({error:error.message},422)}
  revision++;
  return json({revision,data:store.read(),result});
 };
 return {fetchImpl,calls,store,setOffline:value=>{offline=value},setNextResponse:fn=>{nextResponse=fn},externalEdit(fn){fn(store);revision++}};
}

test('static HTML or 404 probe uses the existing browser store without any upload',async()=>{
 for(const response of [new Response('<html>static</html>',{headers:{'Content-Type':'text/html'}}),new Response('missing',{status:404})]){
  const storage=memory();createPersonalStore({storage}).addWatch('600036.SS');
  const calls=[];
  const store=await connectPersonalStore({modeStorage:memory(),browserFactory:()=>createPersonalStore({storage}),fetchImpl:async(...args)=>{calls.push(args);return response}});
  assert.equal(store.mode,'browser');assert.deepEqual(store.read().watchlist,['600036.SS']);
  assert.equal(calls.length,1);assert.equal(calls[0][1].body,undefined);
 }
});

for(const failure of ['503','timeout'])test('a first local page visit with '+failure+' locks the local mode without creating browser records',async()=>{
 const storage=memory(),browser=createPersonalStore({storage}),modeStorage=memory(),calls=[];
 browser.addWatch('600036.SS');const before=browser.exportJSON();let openedBrowser=0;
 const local=await connectPersonalStore({expectedLocal:true,modeStorage,browserFactory(){openedBrowser++;return browser},fetchImpl:async(url,options)=>{
  assert.equal(modeStorage.getItem('allen.local-workstation.v1'),'local','The storage mode must be remembered before API discovery');
  calls.push({url,options});
  if(failure==='timeout')throw new DOMException('Synthetic timeout','TimeoutError');
  return json({error:'Synthetic local API outage'},503);
 }});
 assert.equal(local.mode,'local');assert.equal(local.connection().connected,false);assert.equal(openedBrowser,0);
 assert.throws(()=>local.read(),/无法连接/);
 await assert.rejects(local.addWatch('000001.SZ'),error=>error.code==='local_unavailable');
 assert.equal(browser.exportJSON(),before);assert.equal(calls.some(call=>call.options.method==='POST'),false);
 const reloaded=await connectPersonalStore({expectedLocal:false,modeStorage,browserFactory(){throw Error('remembered local mode must not downgrade')},fetchImpl:async()=>{throw Error('offline')}});
 assert.equal(reloaded.mode,'local');assert.equal(reloaded.connection().connected,false);
});

test('the local HTML declaration is read before discovery while callers can explicitly test a static page',async()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
 Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector(selector){assert.equal(selector,'meta[name="allen-storage-mode"]');return {content:'local'}}}});
 try{
  const local=await connectPersonalStore({modeStorage:memory(),browserFactory(){throw Error('HTML-declared local mode must not downgrade')},fetchImpl:async()=>json({error:'offline'},503)});
  assert.equal(local.mode,'local');assert.equal(local.connection().connected,false);
  const browser=await connectPersonalStore({expectedLocal:false,modeStorage:memory(),browserFactory:()=>createPersonalStore({storage:memory()}),fetchImpl:async()=>new Response('<html>static</html>',{headers:{'Content-Type':'text/html'}})});
  assert.equal(browser.mode,'browser');
 }finally{
  if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document;
 }
});

test('declared local mode cannot downgrade even if session storage is unavailable',async()=>{
 const local=await connectPersonalStore({expectedLocal:true,modeStorage:{getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}},browserFactory(){throw Error('must not create split storage')},fetchImpl:async()=>json({error:'offline'},503)});
 assert.equal(local.mode,'local');assert.equal(local.connection().connected,false);
 await assert.rejects(local.setHolding({symbol:'600036.SS',name:'合成股票',quantity:100,cost:10}),error=>error.code==='local_unavailable');
});

test('local discovery keeps browser records untouched until explicit merge',async()=>{
 const backend=server(),storage=memory(),browser=createPersonalStore({storage});browser.addWatch('600036.SS');
 let openedBrowser=0;
 const local=await connectPersonalStore({fetchImpl:backend.fetchImpl,modeStorage:memory(),browserFactory:()=>{openedBrowser++;return browser}});
 assert.equal(local.mode,'local');assert.equal(openedBrowser,0);assert.deepEqual(local.read().watchlist,[]);
 assert.equal(backend.calls.some(call=>call.options.method==='POST'),false);
 await local.importJSON(browser.exportJSON(),{mode:'merge'});
 assert.deepEqual(local.read().watchlist,['600036.SS']);assert.deepEqual(browser.read().watchlist,['600036.SS']);
 assert.equal(local.connection().connected,true);
});

test('mutations are durable on the server and returned copies cannot modify the cache',async()=>{
 const backend=server(),a=createLocalClient({fetchImpl:backend.fetchImpl});await a.refresh();
 await a.addWatch('600036.SS');a.read().watchlist.push('000001.SZ');
 const b=createLocalClient({fetchImpl:backend.fetchImpl});await b.refresh();
 assert.deepEqual(b.read().watchlist,['600036.SS']);assert.deepEqual(a.read().watchlist,['600036.SS']);
 assert.deepEqual(JSON.parse(b.exportJSON()),backend.store.read());
 for(const call of backend.calls.filter(call=>call.url.endsWith('/state')||call.url.endsWith('/followup')))assert.equal(call.options.headers['X-Allen-Local'],'1');
});

test('concurrent clients reject a stale write, load the new version and leave original holdings untouched',async()=>{
 const backend=server(),a=createLocalClient({fetchImpl:backend.fetchImpl}),b=createLocalClient({fetchImpl:backend.fetchImpl});
 await Promise.all([a.refresh(),b.refresh()]);
 await a.setHolding({symbol:'600036.SS',name:'合成股票',quantity:100,cost:10});
 await assert.rejects(b.setHolding({symbol:'600036.SS',name:'合成股票',quantity:100,cost:12}),error=>error.code==='local_conflict');
 assert.equal(backend.store.read().portfolio[0].cost,10);assert.equal(b.read().portfolio[0].cost,10);
 assert.equal(b.connection().revision,a.connection().revision);
});

test('connection loss never saves into browser storage and preserves the last readable cache',async()=>{
 const backend=server(),local=createLocalClient({fetchImpl:backend.fetchImpl});await local.refresh();await local.addWatch('600036.SS');
 backend.setOffline(true);
 await assert.rejects(local.addWatch('000001.SZ'),error=>error.code==='local_unavailable');
 assert.equal(local.connection().connected,false);assert.deepEqual(local.read().watchlist,['600036.SS']);
 const before=backend.calls.length;await assert.rejects(local.addNote('600036.SS','离线草稿'),/没有改为浏览器/);assert.equal(backend.calls.length,before);
 backend.setOffline(false);await local.refresh();await local.addNote('600036.SS','恢复连接后显式保存');assert.equal(local.read().notes.length,1);
});

test('a remembered local origin stays local after reload while its server is offline',async()=>{
 const backend=server(),modeStorage=memory();
 await connectPersonalStore({fetchImpl:backend.fetchImpl,modeStorage,browserFactory(){throw Error('must not use browser')}});
 backend.setOffline(true);
 const local=await connectPersonalStore({fetchImpl:backend.fetchImpl,modeStorage,browserFactory(){throw Error('must not downgrade')}});
 assert.equal(local.mode,'local');assert.throws(()=>local.read(),/无法连接/);assert.equal(local.connection().connected,false);
});

test('local status followed by malformed state remains unavailable rather than falling back',async()=>{
 const store=await connectPersonalStore({modeStorage:memory(),browserFactory(){throw Error('unexpected fallback')},fetchImpl:async url=>url.endsWith('status')?json({mode:'local'}):json({revision:2,data:{schema:99}})});
 assert.equal(store.mode,'local');assert.equal(store.connection().connected,false);assert.throws(()=>store.read(),/无法连接/);
});

test('queued writes use successive revisions instead of racing each other',async()=>{
 const backend=server(),local=createLocalClient({fetchImpl:backend.fetchImpl});await local.refresh();
 await Promise.all([local.addWatch('600036.SS'),local.addWatch('000001.SZ')]);
 assert.deepEqual(local.read().watchlist,['600036.SS','000001.SZ']);
 const revisions=backend.calls.filter(call=>call.url.endsWith('/command')).map(call=>JSON.parse(call.options.body).expectedRevision);
 assert.deepEqual(revisions,[0,1]);
});

test('a rejected import does not corrupt the cache or falsely report success',async()=>{
 const backend=server(),local=createLocalClient({fetchImpl:backend.fetchImpl});await local.refresh();await local.addWatch('600036.SS');
 const before=local.exportJSON();await assert.rejects(local.importJSON('{broken'),/JSON/);
 assert.equal(local.exportJSON(),before);assert.equal(local.connection().connected,true);
});

test('a response lost after server commit is not retried automatically',async()=>{
 const backend=server(),local=createLocalClient({fetchImpl:backend.fetchImpl});await local.refresh();
 backend.setNextResponse(command=>{backend.externalEdit(store=>store[command.action](...command.args));throw Error('response lost')});
 await assert.rejects(local.addNote('600036.SS','只保存一次'),error=>error.code==='local_unavailable');
 assert.equal(local.read().notes.length,0);assert.equal(backend.store.read().notes.length,1);
 await local.refresh();assert.equal(local.read().notes.length,1);
 assert.equal(backend.calls.filter(call=>call.options.method==='POST').length,1);
});

test('manual backup refreshes the recorded backup status',async()=>{
 const backend=server(),local=createLocalClient({fetchImpl:backend.fetchImpl});await local.refresh();
 const backup=await local.backup();assert.equal(backup.kind,'manual');assert.equal(local.connection().status.backups.count,1);
});

test('automatic reconciliation sends no caller-controlled market data',async()=>{
 const backend=server(),local=createLocalClient({fetchImpl:backend.fetchImpl});await local.refresh();
 backend.setNextResponse(command=>{assert.equal(command.action,'reconcile');assert.deepEqual(command.args,[]);return json({revision:0,data:backend.store.read(),result:{updated:0}})});
 assert.deepEqual(await local.reconcile({stocks:[{symbol:'600036.SS',price:1}],expectedThrough:'2030-01-01'}),{updated:0});
});

test('local news stays on the same origin while the static page retains its normal feed',async()=>{
 const calls=[],fetchImpl=(...args)=>{calls.push(args);return Promise.resolve()};let mode='local';
 const read=localNewsFetch(fetchImpl,()=>mode,'http://127.0.0.1:8765/');
 await read('https://raw.githubusercontent.com/user/repo/news.json?v=1',{credentials:'omit'});
 assert.equal(calls[0][0],'http://127.0.0.1:8765/data/news.json?v=1');assert.equal(calls[0][1].credentials,'same-origin');
 mode='browser';await read('https://raw.githubusercontent.com/user/repo/news.json?v=2',{});
 assert.equal(calls[1][0],'https://raw.githubusercontent.com/user/repo/news.json?v=2');
});
