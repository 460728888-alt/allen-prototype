import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {acquireRefreshLock, runLocalRefresh, runNodeStep} from './refresh-local.mjs';
import {publicDataDirectory, atomicJSON} from '../local-paths.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'allen-refresh-'));
  const projectDir = path.join(root,'project'), dataDir = path.join(root,'private');
  const source = path.join(projectDir,'data');
  fs.mkdirSync(source,{recursive:true}); fs.mkdirSync(dataDir);
  const common = {schema:1,generatedAt:'2026-12-02T08:00:00.000Z',dataThrough:'2026-12-02',expectedThrough:'2026-12-02',codeSourceCommit:'fixture'};
  const files = {
    market:{...common,dataKind:'historical_provider_data',stocks:[]},
    status:{...common,state:'ok',coverage:{usable:0,poolSize:0}},
    calendar:{source:'synthetic refresh fixture',version:'test-1',validFrom:'2026-12-01',validThrough:'2026-12-31',sessions:['2026-12-01','2026-12-02','2026-12-03','2026-12-04']},
    opportunities:{...common,items:[]}, news:{schema:1,state:'ready',generatedAt:'2026-12-02T08:00:00.000Z',items:[]}
  };
  for (const [name,value] of Object.entries(files)) atomicJSON(path.join(source,name+'.json'),value);
  fs.writeFileSync(path.join(projectDir,'entry.js'),'export const fixture = true;\n');
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  return {root,projectDir,dataDir,source};
}
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const success = async () => ({ok:true,code:0});

test('full updates publish one isolated batch and private followup without modifying repository data', async t => {
  const f = fixture(t), original = fs.readFileSync(path.join(f.source,'market.json'),'utf8'), scripts = [];
  const report = await runLocalRefresh({...f,runStep:async step => {
    scripts.push(step.script);
    assert.equal(step.env.DATABASE_URL,'');
    assert.equal(step.env.GITHUB_OUTPUT,undefined);
    assert.notEqual(step.env.ALLEN_PUBLIC_DATA_DIR,f.source);
    if (step.script.endsWith('refresh-market.mjs')) {
      assert.equal(fs.existsSync(path.join(f.dataDir,'public-current.json')),false,'readers still see old batch during acquisition');
      atomicJSON(path.join(step.env.ALLEN_PUBLIC_DATA_DIR,'market.json'),{...read(path.join(f.source,'market.json')),fixtureRevision:2});
    }
    return success();
  }});
  assert.equal(report.state,'ok');
  assert(scripts.includes('scripts/build-universe.mjs'));
  assert.equal(fs.readFileSync(path.join(f.source,'market.json'),'utf8'),original);
  const current = publicDataDirectory({...f,env:{}});
  assert.equal(read(path.join(current,'market.json')).fixtureRevision,2);
  assert.equal(read(path.join(f.dataDir,'followup.json')).personalRevision,0);
  assert.equal(fs.existsSync(path.join(current,'personal.sqlite')),false);
});

test('failure before publication keeps the previous pointer and releases the refresh lock', async t => {
  const f = fixture(t);
  await runLocalRefresh({...f,runStep:success});
  const prior = fs.readFileSync(path.join(f.dataDir,'public-current.json'),'utf8');
  const failed = await runLocalRefresh({...f,runStep:async () => { throw Error('fixture acquisition failed'); }});
  assert.equal(failed.state,'failed');
  assert.equal(fs.readFileSync(path.join(f.dataDir,'public-current.json'),'utf8'),prior);
  assert.equal(fs.readdirSync(path.join(f.dataDir,'public-batches')).length,1);
  const release = acquireRefreshLock(f.dataDir); assert.equal(typeof release,'function'); release();
});

test('a published failed market status remains failed and never rewrites the repository snapshot', async t => {
  const f = fixture(t);
  const report = await runLocalRefresh({...f,runStep:async step => {
    if (step.script.endsWith('refresh-market.mjs')) {
      atomicJSON(path.join(step.env.ALLEN_PUBLIC_DATA_DIR,'status.json'),{...read(path.join(f.source,'status.json')),state:'failed'});
      return {ok:false,code:2};
    }
    return success();
  }});
  assert.equal(report.state,'failed');
  assert.equal(read(path.join(publicDataDirectory({...f,env:{}}),'status.json')).state,'failed');
  assert.equal(read(path.join(f.source,'status.json')).state,'ok');
});

test('news creates its first private batch then updates that batch without copying personal files', async t => {
  const f = fixture(t), scripts=[];
  const runStep = async step => { scripts.push(step.script); return success(); };
  assert.equal((await runLocalRefresh({...f,mode:'news',runStep})).state,'ok');
  const before = fs.readFileSync(path.join(f.dataDir,'public-current.json'),'utf8');
  await runLocalRefresh({...f,mode:'news',runStep});
  assert.equal(fs.readFileSync(path.join(f.dataDir,'public-current.json'),'utf8'),before);
  assert.equal(scripts.some(name => name.endsWith('refresh-market.mjs')),false);
  assert.equal(fs.readdirSync(path.join(f.dataDir,'public-batches')).length,1);
});

test('corrupt status files and cancellation release locks and cancellation cannot run later pipeline steps', async t => {
  const f = fixture(t), file=path.join(f.dataDir,'refresh-status.json');
  fs.writeFileSync(file,'{broken');
  await assert.rejects(runLocalRefresh({...f,runStep:success}), SyntaxError);
  const release = acquireRefreshLock(f.dataDir); assert.equal(typeof release,'function'); release();
  fs.unlinkSync(file);
  const controller = new AbortController(); let calls=0;
  const report = await runLocalRefresh({...f,signal:controller.signal,runStep:async () => {
    calls++; controller.abort(new Error('fixture stop')); return success();
  }});
  assert.equal(report.state,'cancelled'); assert.equal(calls,1);
  assert.equal(fs.existsSync(path.join(f.dataDir,'public-current.json')),false);
  assert.deepEqual(fs.readdirSync(path.join(f.dataDir,'public-batches')),[]);
  const after = acquireRefreshLock(f.dataDir); assert.equal(typeof after,'function'); after();
});

test('SQLite serializes processes and automatically releases a refresh lock when its owner is killed', async t => {
  const f = fixture(t);
  const moduleURL = new URL('./refresh-local.mjs',import.meta.url).href;
  const script = 'import {acquireRefreshLock} from '+JSON.stringify(moduleURL)+'; acquireRefreshLock('+JSON.stringify(f.dataDir)+'); console.log("LOCKED"); setInterval(()=>{},1000);';
  const child = spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','pipe','pipe']});
  t.after(() => { if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL'); });
  await new Promise((resolve,reject) => {
    const timer=setTimeout(()=>reject(Error('child lock timeout')),5000);
    child.stdout.on('data',data => { if (data.toString().includes('LOCKED')) {clearTimeout(timer);resolve();} });
    child.once('error',error => {clearTimeout(timer);reject(error);});
  });
  assert.equal(acquireRefreshLock(f.dataDir),null);
  assert.equal((await runLocalRefresh({...f,mode:'followup'})).state,'busy');
  const closed=once(child,'close'); child.kill('SIGKILL'); await closed;
  const release=acquireRefreshLock(f.dataDir); assert.equal(typeof release,'function'); release(); release();
});

test('aborting a running acquisition waits for its child process to exit before rejecting', async t => {
  const f = fixture(t), childScript=path.join(f.projectDir,'long-job.mjs'), pidFile=path.join(f.root,'child.pid');
  fs.writeFileSync(childScript,'import fs from "node:fs";fs.writeFileSync(process.env.TEST_PID_FILE,String(process.pid));setInterval(()=>{},1000);\n');
  const controller=new AbortController();
  const promise=runNodeStep({projectDir:f.projectDir,script:'long-job.mjs',env:{...process.env,TEST_PID_FILE:pidFile},log:path.join(f.dataDir,'test.log'),signal:controller.signal});
  const rejection=assert.rejects(promise,/fixture abort/);
  for (let attempt=0;attempt<100&&!fs.existsSync(pidFile);attempt++) await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(fs.existsSync(pidFile),true);
  const pid=Number(fs.readFileSync(pidFile,'utf8'));
  controller.abort(new Error('fixture abort')); await rejection;
  assert.throws(()=>process.kill(pid,0),error=>error.code==='ESRCH');
});

test('private followup updates do not fetch or publish a public batch', async t => {
  const f=fixture(t);
  const report=await runLocalRefresh({...f,mode:'followup',runStep:async()=>assert.fail('unexpected public acquisition')});
  assert.equal(report.state,'ok');
  assert.equal(fs.existsSync(path.join(f.dataDir,'public-current.json')),false);
  assert.equal(read(path.join(f.dataDir,'followup.json')).personalRevision,0);
  await runLocalRefresh({...f,mode:'followup'});
  assert.equal(fs.readdirSync(path.join(f.dataDir,'followup-backups')).length,1);
});
