import {readFile,writeFile,mkdir,link,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {activeData} from './workstation-health.mjs';
import {volumeRatio} from './workstation-watch.mjs';
import {minuteEndpoints,parseMinutePayload} from './allen-prototype/allen-prototype-main/intraday-source.js';

const root=fileURLToPath(new URL('.',import.meta.url)),folder=join(root,'workstation-private','entry-plans','v2');
const dir=await activeData(root),read=async p=>JSON.parse(await readFile(p,'utf8'));
const status=await read(join(dir,'status.json')),sample=await read(join(folder,'replay-sample-'+status.dataThrough+'.json'));
if(sample.kind!=='retrospective'||sample.batch!==status.generatedAt)throw Error('Wrong retrospective cohort');
const archive=join(folder,'minute-replay-'+status.dataThrough);
await mkdir(archive,{recursive:true});
const hash=v=>createHash('sha256').update(v).digest('hex');
async function once(file,doc){
  const tmp=file+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,JSON.stringify(doc),{flag:'wx'});
  try{await link(tmp,file)}catch(e){if(e.code!=='EEXIST')throw e}finally{await unlink(tmp)}
  return read(file);
}
async function capture(p,ep){
  const file=join(archive,p.symbol+'-'+p.entry+'.json');
  try{return await read(file)}catch(e){if(e.code!=='ENOENT'||process.argv.includes('--verify'))throw e}
  let best=null;
  for(const provider of ['tencent','eastmoney']){
    try{
      const r=await fetch(ep[provider],{signal:AbortSignal.timeout(6500)});
      if(!r.ok)continue;
      const raw=await r.text(),receipt=Date.now();
      const bars=parseMinutePayload(JSON.parse(raw),ep,provider,receipt).bars.filter(b=>b.date===p.entry);
      if(!best||best.count<bars.length)best={provider,raw,sha256:hash(raw),receipt,count:bars.length};
      if(bars.some(b=>b.minute===571)&&bars.some(b=>b.minute===896))break;
    }catch{}
  }
  return once(file,{symbol:p.symbol,entry:p.entry,observation:best});
}
async function replay(p){
  const ep=minuteEndpoints(p.symbol),source=await capture(p,ep);
  if(source.entry!==p.entry||source.symbol!==p.symbol)throw Error('Minute archive identity mismatch');
  const base={symbol:p.symbol,entry:p.entry,count:0,checkedMinutes:0,touch:null};
  if(!source.observation)return {...base,state:'unavailable'};
  const {raw,sha256,provider,receipt}=source.observation;
  if(hash(raw)!==sha256)throw Error('Corrupt raw minute file');
  const bars=parseMinutePayload(JSON.parse(raw),ep,provider,receipt).bars.filter(b=>b.date===p.entry);
  const details=await read(join(dir,'stocks',p.symbol+'.json'));
  const daily=details.history.find(b=>b.date===p.entry);
  const signal=details.history.find(b=>b.date===p.origin);
  if(details.generatedAt!==sample.batch||!daily?.complete||!signal?.complete||Math.abs(signal.close-p.close)>.005)throw Error('Daily reference mismatch');
  base.count=bars.length;
  if(!bars.length||bars[0].minute!==571)return {...base,state:'missing_open_minutes'};
  if(bars.some(b=>b.high>daily.high+.021||b.low<daily.low-.021))return {...base,state:'price_basis_unverified'};
  if(daily.open>p.maxAsk)return {...base,state:'opening_above_cap'};
  const tail=[];
  let prev=570;
  for(const b of bars){
    if(b.minute===897)break;
    if(b.minute!==(prev===690?781:prev+1))return {...base,state:'minute_gap'};
    prev=b.minute;
    if(b.low<=p.invalidation)return {...base,state:'invalidated'};
    tail.push(b);
    const ratio=volumeRatio(tail);
    if(ratio===null)continue;
    base.checkedMinutes++;
    if(b.close>=p.breakout&&b.close<=p.maxAsk&&ratio>=1.3){
      return {...base,state:'price_volume_touch',touch:{minute:b.minute,price:b.close,volumeRatio:ratio}};
    }
  }
  return {...base,state:prev===896?'no_touch':'partial_session'};
}
const rows=[];
for(let i=0;i<sample.picks.length;i+=4)rows.push(...await Promise.all(sample.picks.slice(i,i+4).map(replay)));
const counts={};for(const r of rows)counts[r.state]=(counts[r.state]||0)+1;
const doc={kind:'retrospective_price_volume_only',batch:sample.batch,rows,counts,totalBars:rows.reduce((n,r)=>n+r.count,0)};
const saved=await once(join(archive,'result.json'),doc);
if(JSON.stringify(saved)!==JSON.stringify(doc))throw Error('Minute replay differs');
console.log(JSON.stringify({observations:rows.length,counts,totalBars:doc.totalBars}));
