import {builderDataDirectory} from '../local-paths.js';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildUniverseSnapshot} from './build-universe-snapshot.mjs';
import {relationsFromSnapshot} from '../universe-relations.js';
import {validUniverseManifest, universeFreshness} from '../universe-publication.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const publicData=builderDataDirectory();
const directory=join(publicData,'universe');
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const digest=value=>createHash('sha256').update(value).digest('hex');
const pipeline=['scripts/build-universe.mjs','scripts/build-universe-snapshot.mjs','scripts/universe-data.mjs',
  'scripts/universe-sizing.mjs','scripts/universe-amount-cache.mjs','universe-relations.js','universe-layers.js','universe-evidence.json','opportunity-index.js','live-news.js',
  'candidate-price-review.js','source-integrity-review.js','personal-domain.js','lib/data-contract.js'];
const assets=['snapshot','relations'];
async function priorManifest() {
  try {return await read(join(directory,'manifest.json'))}
  catch (error) {if(error.code==='ENOENT')return null;throw error}
}
async function reusable(manifest,fingerprint,status,calendar) {
  if (!validUniverseManifest(manifest) || manifest.inputFingerprint!==fingerprint ||
      universeFreshness(manifest,status,calendar).state!=='current') return false;
  for (const name of assets) {
    try {if(digest(await fs.readFile(join(directory,name+'.json')))!==manifest.assets[name].sha256)return false}
    catch {return false}
  }
  return true;
}
async function build() {
  const previous=await priorManifest();
  const stage=await fs.mkdtemp(join(publicData,'.universe-build-'));
  const output=join(stage,'next'), backup=join(stage,'previous');
  try {
    const [status,calendar]=await Promise.all(['status','calendar'].map(n=>read(join(publicData,n+'.json'))));
    const hash=createHash('sha256');
    for (const file of [...pipeline,'data/status.json','data/market.json','data/opportunities.json',
      'data/research-status.json','data/research-index.json','data/buy-reminders.json','data/calendar.json'])
      hash.update(file).update('\0').update(await fs.readFile(file.startsWith('data/')?join(publicData,file.slice(5)):join(root,file)));
    const inputFingerprint=hash.digest('hex');
    if (!process.argv.includes('--refresh') && await reusable(previous,inputFingerprint,status,calendar)) {
      console.log('UNIVERSE_BUILD='+JSON.stringify({state:'current',dataThrough:previous.dataThrough,reused:true}));
      return;
    }
    await fs.mkdir(output);
    const snapshot=await buildUniverseSnapshot({outputDir:output,dataDir:publicData,newsFile:process.env.UNIVERSE_NEWS_FILE});
    const evidence=await read(join(root,'universe-evidence.json'));
    const relations=relationsFromSnapshot(snapshot,evidence);
    if (!relations || relations.dataThrough!==snapshot.dataThrough || relations.marketGeneratedAt!==snapshot.marketGeneratedAt)
      throw Error('关系文件和星图行情批次不一致');
    await fs.writeFile(join(output,'relations.json'),JSON.stringify(relations)+'\n');
    const manifest={schema:1,version:'universe-publication-1',state:'ok',inputFingerprint,
      generatedAt:snapshot.generatedAt,dataThrough:snapshot.dataThrough,marketGeneratedAt:snapshot.marketGeneratedAt,
      scoreGeneratedAt:snapshot.scoreGeneratedAt,researchGeneratedAt:snapshot.researchGeneratedAt,assets:{}};
    for (const name of assets) {
      const file=await fs.readFile(join(output,name+'.json'));
      manifest.assets[name]={sha256:digest(file),bytes:file.length};
    }
    if (!validUniverseManifest(manifest) || universeFreshness(manifest,status,calendar).state!=='current')
      throw Error('星图发布批次已过期或资料不足');
    await fs.writeFile(join(output,'manifest.json'),JSON.stringify(manifest)+'\n');
    let moved=false;
    try {
      const others=(await fs.readdir(directory).catch(error=>{if(error.code==='ENOENT')return [];throw error}))
        .filter(name=>!['snapshot.json','relations.json','manifest.json'].includes(name));
      for (const name of others) await fs.cp(join(directory,name),join(output,name),{recursive:true,verbatimSymlinks:true});
      try {await fs.rename(directory,backup);moved=true}catch(error){if(error.code!=='ENOENT')throw error}
      await fs.rename(output,directory);
    } catch (error) {
      if(moved)await fs.rename(backup,directory);
      throw error;
    }
    console.log('UNIVERSE_BUILD='+JSON.stringify({state:'current',dataThrough:manifest.dataThrough,coverage:snapshot.coverage,assets:manifest.assets}));
  } catch(error) {
    if(validUniverseManifest(previous) && previous.state!=='archived'){
      const archiveFile=join(stage,'manifest.json');
      await fs.writeFile(archiveFile,JSON.stringify({...previous,state:'archived'})+'\n');
      await fs.rename(archiveFile,join(directory,'manifest.json'));
    }
    throw error;
  } finally {await fs.rm(stage,{recursive:true,force:true})}
}
await build();
