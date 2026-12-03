import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startLocalServer} from './local-server.mjs';
import {connectPersonalStore,createLocalClient} from '../local-client.js';
import {createPersonalStore} from '../personal-store.js';

const projectDir=fileURLToPath(new URL('..',import.meta.url));
const memory=()=>{const map=new Map();return {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value)}};

async function fixture(t){
 const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'allen-client-http-'));
 let app=await startLocalServer({projectDir,dataDir,port:0,env:{}});
 const fetchImpl=(url,options={})=>fetch(new URL(url,app.url),{...options,headers:{...options.headers,...(options.method==='POST'?{Origin:app.url}:{})}});
 t.after(async()=>{await app.close();fs.rmSync(dataDir,{recursive:true,force:true})});
 return {dataDir,fetchImpl,get app(){return app},async restart(){await app.close();app=await startLocalServer({projectDir,dataDir,port:0,env:{}})}};
}

test('real local API keeps records through a server restart and rejects a stale second client',async t=>{
 const f=await fixture(t),a=createLocalClient({fetchImpl:f.fetchImpl}),b=createLocalClient({fetchImpl:f.fetchImpl});
 await Promise.all([a.refresh(),b.refresh()]);
 await a.setHolding({symbol:'600036.SS',name:'合成验收记录',quantity:100,cost:10});
 await assert.rejects(b.setHolding({symbol:'600036.SS',name:'合成验收记录',quantity:100,cost:12}),error=>error.code==='local_conflict');
 assert.equal(b.read().portfolio[0].cost,10);
 await f.restart();
 const reopened=createLocalClient({fetchImpl:f.fetchImpl});await reopened.refresh();
 assert.equal(reopened.read().portfolio[0].cost,10);assert.equal(reopened.connection().revision,a.connection().revision);
 await reopened.backup();assert.equal(reopened.connection().status.backups.latestKind,'manual');
});

test('real local discovery and merge leave browser records untouched until the explicit command',async t=>{
 const f=await fixture(t),storage=memory(),browser=createPersonalStore({storage});browser.addWatch('000001.SZ');
 let browserReads=0;
 const local=await connectPersonalStore({fetchImpl:f.fetchImpl,modeStorage:memory(),browserFactory(){browserReads++;return browser}});
 assert.equal(local.mode,'local');assert.equal(browserReads,0);assert.deepEqual(local.read().watchlist,[]);
 assert.deepEqual(f.app.db.read().data.watchlist,[]);
 await local.importJSON(browser.exportJSON(),{mode:'merge'});
 assert.deepEqual(f.app.db.read().data.watchlist,['000001.SZ']);assert.deepEqual(browser.read().watchlist,['000001.SZ']);
});

test('real server loss keeps the last snapshot exportable and requires a successful reconnect to save',async t=>{
 const f=await fixture(t),local=createLocalClient({fetchImpl:f.fetchImpl});await local.refresh();await local.addWatch('600036.SS');
 const before=local.exportJSON();await f.app.close();
 await assert.rejects(local.addWatch('000001.SZ'),error=>error.code==='local_unavailable');
 assert.equal(local.connection().connected,false);assert.equal(local.exportJSON(),before);
 await f.restart();
 await assert.rejects(local.addWatch('000001.SZ'),error=>error.code==='local_unavailable');
 await local.refresh();await local.addWatch('000001.SZ');
 assert.deepEqual(f.app.db.read().data.watchlist,['600036.SS','000001.SZ']);
});

test('the real follow-up API transports its personal revision and a rejected import preserves the database',async t=>{
 const f=await fixture(t),local=createLocalClient({fetchImpl:f.fetchImpl});
 fs.writeFileSync(path.join(f.dataDir,'followup.json'),JSON.stringify({ledger:{schema:1,records:[]},summary:{rows:[],counts:{tracked:0}},personalRevision:0}));
 await local.refresh();assert.equal(local.connection().followup.personalRevision,0);
 const before=f.app.db.read();await assert.rejects(local.importJSON('{broken'));
 assert.deepEqual(f.app.db.read(),before);assert.equal(local.connection().connected,true);
});
