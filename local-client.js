import {createPersonalStore} from './personal-store.js';

const MODE_KEY='allen.local-workstation.v1';
const ACTIONS=['addWatch','removeWatch','addResearch','appendEvent','addNote','setHolding','removeHolding','importJSON','reconcile'];
const copy=value=>structuredClone(value);
const unavailable=()=>Object.assign(Error('电脑上的记录暂时无法连接，请同步后核对；没有改为浏览器保存。'),{code:'local_unavailable'});

function validEnvelope(value){
 if(!Number.isSafeInteger(value?.revision)||value.revision<0||!value.data)throw Error('电脑返回的记录版本无效');
 const raw=JSON.stringify(value.data);
 // Reuse the same schema and import limits as the existing browser store.
 const data=createPersonalStore({storage:{getItem:()=>raw,setItem(){throw Error('只读校验')}}}).read();
 return {revision:value.revision,data};
}

export function createLocalClient({fetchImpl=globalThis.fetch,initialStatus=null,now=()=>new Date().toISOString()}={}){
 let cached=null,revision=null,connected=false,lastSyncedAt=null,error=null,status=initialStatus;
 let followup=null,followupError=null,chain=Promise.resolve(),pending=0;
 const serial=fn=>{
  pending++;
  const task=chain.then(fn);
  chain=task.catch(()=>{}).finally(()=>{pending--});
  return task;
 };
 async function request(path,body){
  const response=await fetchImpl('/api/local/'+path,{
   method:body===undefined?'GET':'POST',cache:'no-store',credentials:'same-origin',
   headers:{'X-Allen-Local':'1',...(body===undefined?{}:{'Content-Type':'application/json'})},
   ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)
  });
  const type=response.headers?.get?.('content-type')||'';
  if(!type.toLowerCase().includes('application/json'))throw Error('电脑未返回可核验的记录');
  const payload=await response.json();
  return {response,payload};
 }
 function accept(payload){
  const next=validEnvelope(payload);
  if(revision!==null&&next.revision<revision)throw Error('电脑返回了较旧的记录版本，暂停覆盖');
  revision=next.revision;cached=next.data;connected=true;error=null;lastSyncedAt=now();
 }
 function disconnected(cause){
  connected=false;error=cause?.message||'电脑连接中断';
  return Object.assign(unavailable(),{cause});
 }
 async function metadata(){
  const results=await Promise.allSettled([request('status'),request('followup')]);
  if(results[0].status==='fulfilled'&&results[0].value.response.ok&&results[0].value.payload?.mode==='local')status=results[0].value.payload;
  if(results[1].status==='fulfilled'&&results[1].value.response.ok){
   followup=results[1].value.payload;followupError=null;
  }else followupError='本地跟踪结果暂时无法读取，之前的记录仍保留。';
 }
 async function refresh(){
  return serial(async()=>{
   const before=revision;
   try{
    const {response,payload}=await request('state');
    if(!response.ok)throw Error(payload?.error||'读取电脑记录失败');
    accept(payload);
   }catch(cause){throw disconnected(cause)}
   await metadata();
   return {changed:before!==revision,revision};
  });
 }
 async function command(action,args){
  return serial(async()=>{
   if(!connected||cached===null)throw unavailable();
   let result;
   // Automatic reconciliation is computed from the server's own verified market
   // snapshot. Do not send a large or caller-editable market back to the server.
   try{result=await request('command',{expectedRevision:revision,action,args:action==='reconcile'?[]:args})}
   catch(cause){throw disconnected(cause)}
   const {response,payload}=result;
   if(response.status===409){
    try{accept(payload)}catch(cause){throw disconnected(cause)}
    throw Object.assign(Error('另一页面已经更新记录。已读取电脑的新版本，请核对后重试；这次修改未写入。'),{code:'local_conflict'});
   }
   if(!response.ok)throw Object.assign(Error(payload?.error||'电脑未确认保存'),{code:'local_rejected'});
   try{accept(payload)}catch(cause){throw disconnected(cause)}
   return copy(payload.result);
  });
 }
 const api={
  mode:'local',refresh,
  read(){if(cached===null)throw unavailable();return copy(cached)},
  exportJSON(){if(cached===null)throw unavailable();return JSON.stringify(cached)},
  connection(){return copy({mode:'local',connected,revision,lastSyncedAt,error,status,followup,followupError,pending})},
  async backup(){return serial(async()=>{
   if(!connected)throw unavailable();
   let result;
   try{result=await request('backup',{})}catch(cause){throw disconnected(cause)}
   if(!result.response.ok)throw Error(result.payload?.error||'备份未完成');
   await metadata();
   return result.payload;
  })}
 };
 for(const action of ACTIONS)api[action]=(...args)=>command(action,args);
 return api;
}

// The local server declares its storage mode in the HTML before API discovery.
// This also protects a first visit when the API is temporarily unavailable. The
// session marker contains no personal records and keeps that choice on reload.
export async function connectPersonalStore({fetchImpl=globalThis.fetch,modeStorage,
 expectedLocal=globalThis.document?.querySelector?.('meta[name="allen-storage-mode"]')?.content==='local',
 browserFactory=()=>createPersonalStore()}={}){
 if(modeStorage===undefined)try{modeStorage=globalThis.sessionStorage}catch{}
 let remembered=false,status=null;
 try{remembered=modeStorage?.getItem(MODE_KEY)==='local'}catch{}
 if(expectedLocal===true)try{modeStorage?.setItem(MODE_KEY,'local')}catch{}
 try{
  const response=await fetchImpl('/api/local/status',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(2000)});
  if(response.ok&&(response.headers?.get?.('content-type')||'').toLowerCase().includes('application/json')){
   const candidate=await response.json();if(candidate?.mode==='local')status=candidate;
  }
 }catch{}
 if(!status&&!remembered&&expectedLocal!==true){const store=browserFactory();store.mode='browser';return store}
 if(status)try{modeStorage?.setItem(MODE_KEY,'local')}catch{}
 const store=createLocalClient({fetchImpl,initialStatus:status});
 try{await store.refresh()}catch{}
 return store;
}

export function localNewsFetch(fetchImpl,mode,baseURI){
 return (url,options)=>{
  if(mode()!=='local')return fetchImpl(url,options);
  const local=new URL('data/news.json',baseURI);
  local.search=new URL(url,baseURI).search;
  return fetchImpl(local.href,{...options,credentials:'same-origin'});
 };
}
