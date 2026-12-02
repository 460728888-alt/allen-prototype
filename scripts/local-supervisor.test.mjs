import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {acquireRefreshLock} from './refresh-local.mjs';

const projectDir=fileURLToPath(new URL('..',import.meta.url));
const gracefulSignalTest={timeout:25000,skip:process.platform==='win32'?'Windows does not deliver a catchable SIGTERM; verify Ctrl+C shutdown separately.':false};

function readJSON(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch(error){if(error.code==='ENOENT')return null;throw error}}
async function unusedPort(){
 const server=net.createServer();
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const port=server.address().port;
 await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 return port;
}
async function waitFor(label,check,{timeout=8000,children=[]}={}){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  const value=await check();if(value)return value;
  const exited=children.find(child=>child.done);
  if(exited)throw Error(label+': child exited before ready\n'+exited.output);
  await delay(50);
 }
 throw Error(label+': timed out\n'+children.map(child=>child.output).join('\n'));
}
async function exitOf(child,timeout=6000){
 let timer;
 try{return await Promise.race([child.exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Child did not exit\n'+child.output)),timeout)})])}
 finally{clearTimeout(timer)}
}
async function stopChild(child){
 if(!child.done)child.process.kill('SIGTERM');
 try{await exitOf(child,4000)}catch{
  if(process.platform==='win32'){
   await new Promise(resolve=>{const killer=spawn('taskkill',['/pid',String(child.process.pid),'/T','/F'],{stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve)});
  }else try{process.kill(-child.process.pid,'SIGKILL')}catch(error){if(error.code!=='ESRCH')throw error}
  await exitOf(child,3000);
 }
 // A failing ownership assertion must not leave the supervised grandchild alive.
 if(process.platform!=='win32'&&Number.isInteger(child.process.pid))try{process.kill(-child.process.pid,'SIGKILL')}catch(error){if(error.code!=='ESRCH')throw error}
}
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'allen-supervisor-test-')),children=[];
 const dataDir=path.join(root,'private'),port=await unusedPort(),url='http://127.0.0.1:'+port;
 fs.mkdirSync(dataDir);
 t.after(async()=>{try{for(const child of children.toReversed())await stopChild(child)}finally{fs.rmSync(root,{recursive:true,force:true})}});
 function launch(script,privateDirectory=dataDir){
  fs.mkdirSync(privateDirectory,{recursive:true});
  const env={...process.env,ALLEN_DATA_DIR:privateDirectory,ALLEN_PORT:String(port),ALLEN_HOST:'127.0.0.1',MARKET_CALENDAR_FILE:path.join(root,'calendar-does-not-exist.json'),DATABASE_URL:''};
  delete env.ALLEN_PUBLIC_DATA_DIR;
  const processHandle=spawn(process.execPath,[path.join(projectDir,'scripts',script)],{cwd:projectDir,env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32',windowsHide:true});
  const child={process:processHandle,output:'',done:false,exited:null};
  const append=chunk=>{child.output=(child.output+String(chunk)).slice(-64000)};
  processHandle.stdout.on('data',append);processHandle.stderr.on('data',append);
  child.exited=new Promise(resolve=>{
   processHandle.once('error',error=>{child.done=true;resolve({code:null,signal:null,error})});
   processHandle.once('close',(code,signal)=>{child.done=true;resolve({code,signal})});
  });
  children.push(child);return child;
 }
 const status=async()=>{try{const response=await fetch(url+'/api/local/status',{signal:AbortSignal.timeout(600)});return response.ok?await response.json():null}catch{return null}};
 const waitReady=child=>waitFor('Local API ready',async()=>{const value=await status();return value?.mode==='local'&&value}, {children:[child]});
 const waitFollowup=child=>waitFor('Private follow-up completed',()=>{
  const report=readJSON(path.join(dataDir,'followup-refresh-status.json'));
  return report?.state==='ok'&&readJSON(path.join(dataDir,'followup.json'))&&child.output.includes('自动行情判断已暂停')&&report;
 },{children:[child]});
 function assertNoPublicRefresh(privateDirectory=dataDir){
  for(const name of ['refresh-status.json','news-refresh-status.json','public-batches'])assert.equal(fs.existsSync(path.join(privateDirectory,name)),false,'Unverified calendar must not start public acquisition: '+name);
 }
 return {root,dataDir,port,url,launch,status,waitReady,waitFollowup,assertNoPublicRefresh};
}

test('supervisor owns its server, suppresses duplicate work and releases both process and lock on SIGTERM',gracefulSignalTest,async t=>{
 const f=await fixture(t),first=f.launch('local-supervisor.mjs');
 const status=await f.waitReady(first);
 assert.equal(status.dataDirectoryId,createHash('sha256').update(fs.realpathSync(f.dataDir)).digest('hex').slice(0,16));
 await f.waitFollowup(first);f.assertNoPublicRefresh();
 const competingLock=acquireRefreshLock(f.dataDir,'supervisor-lock.sqlite');
 try{assert.equal(competingLock,null,'The active supervisor must hold its process lock')}finally{competingLock?.()}
 const before=fs.readFileSync(path.join(f.dataDir,'followup.json'),'utf8');
 const reportBefore=fs.readFileSync(path.join(f.dataDir,'followup-refresh-status.json'),'utf8');
 const duplicate=f.launch('local-supervisor.mjs'),duplicateExit=await exitOf(duplicate);
 assert.equal(duplicateExit.code,0,duplicate.output);assert.match(duplicate.output,/本地调度已经在运行/);
 assert.equal(first.done,false);assert.equal((await f.status()).dataDirectoryId,status.dataDirectoryId);
 assert.equal(fs.readFileSync(path.join(f.dataDir,'followup.json'),'utf8'),before);
 assert.equal(fs.readFileSync(path.join(f.dataDir,'followup-refresh-status.json'),'utf8'),reportBefore);
 first.process.kill('SIGTERM');
 assert.equal((await exitOf(first)).code,0,first.output);
 await waitFor('Owned server stopped',async()=>!(await f.status()),{timeout:3000});
 const release=acquireRefreshLock(f.dataDir,'supervisor-lock.sqlite');assert.equal(typeof release,'function');release();
 f.assertNoPublicRefresh();
});

test('supervisor reuses a same-directory standalone server and leaves that server running after SIGTERM',gracefulSignalTest,async t=>{
 const f=await fixture(t),standalone=f.launch('local-server.mjs');
 const initialStatus=await f.waitReady(standalone);
 const response=await fetch(f.url+'/api/local/command',{method:'POST',headers:{Origin:f.url,'X-Allen-Local':'1','Content-Type':'application/json'},body:JSON.stringify({expectedRevision:0,action:'addWatch',args:['600036.SS']})});
 assert.equal(response.status,200);const written=await response.json();
 const supervisor=f.launch('local-supervisor.mjs');
 await f.waitFollowup(supervisor);
 assert.match(supervisor.output,/已接管现有网站的本地更新/);
 const followup=readJSON(path.join(f.dataDir,'followup.json'));
 assert.equal(followup.personalRevision,written.revision);
 assert.ok(followup.summary.rows.some(row=>row.symbol==='600036.SS'),'The scheduler must read the shared personal database');
 supervisor.process.kill('SIGTERM');assert.equal((await exitOf(supervisor)).code,0,supervisor.output);
 assert.equal(standalone.done,false,'A reused standalone server belongs to its original process');
 const status=await f.status();assert.equal(status.dataDirectoryId,initialStatus.dataDirectoryId);assert.equal(status.revision,written.revision);
 const release=acquireRefreshLock(f.dataDir,'supervisor-lock.sqlite');assert.equal(typeof release,'function');release();
 f.assertNoPublicRefresh();
});

test('supervisor refuses a server on the same port backed by another private directory', {timeout:20000},async t=>{
 const f=await fixture(t),standalone=f.launch('local-server.mjs');
 const initialStatus=await f.waitReady(standalone),otherDir=path.join(f.root,'other-private');
 const supervisor=f.launch('local-supervisor.mjs',otherDir),exited=await exitOf(supervisor);
 assert.equal(exited.code,1,supervisor.output);assert.match(supervisor.output,/其他数据目录或旧版本/);
 assert.equal(standalone.done,false);
 const status=await f.status();assert.equal(status.dataDirectoryId,initialStatus.dataDirectoryId);assert.equal(status.revision,initialStatus.revision);
 assert.equal(fs.existsSync(path.join(otherDir,'followup.json')),false);
 const release=acquireRefreshLock(otherDir,'supervisor-lock.sqlite');assert.equal(typeof release,'function');release();
 f.assertNoPublicRefresh();f.assertNoPublicRefresh(otherDir);
});
