import {calendarExpectation} from './lib/data-contract.js';

const assets = ['snapshot', 'relations'];
const keys = ['dataThrough', 'marketGeneratedAt', 'scoreGeneratedAt', 'researchGeneratedAt'];
const digests = /^[a-f0-9]{64}$/;
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const stamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const caches = new WeakMap();

export function validUniverseManifest(file) {
  return file?.schema === 1 && file.version === 'universe-publication-1' &&
    ['ok','archived'].includes(file.state) && day(file.dataThrough) && stamp(file.generatedAt) &&
    keys.slice(1).every(key => stamp(file[key]) && Date.parse(file[key]) <= Date.parse(file.generatedAt)) &&
    assets.every(name => digests.test(file.assets?.[name]?.sha256) &&
      Number.isSafeInteger(file.assets[name].bytes) && file.assets[name].bytes > 1);
}

export function universeFreshness(manifest, status, calendar, now = new Date()) {
  const unknown = message => ({state:'unverified', message, expectedThrough:null});
  if (!validUniverseManifest(manifest) || !Number.isFinite(now.getTime()) || Date.parse(manifest.generatedAt) > now.getTime() + 5000)
    return unknown('星图生成时间待核验。当前仅可查阅已存快照。');
  const expected = calendarExpectation(calendar, now);
  if (!expected.verified || manifest.dataThrough > expected.expected)
    return unknown('交易日历或行情日期待核验。当前仅可查阅已存快照。');
  if (manifest.dataThrough < expected.expected)
    return {state:'stale', expectedThrough:expected.expected, message:'星图截至 '+manifest.dataThrough+'，等待 '+expected.expected+' 的完整收盘数据。当前展示历史快照。'};
  if (manifest.state === 'archived' || !['ok','partial'].includes(status?.state) ||
      status.generatedAt !== manifest.marketGeneratedAt || status.dataThrough !== manifest.dataThrough ||
      status.expectedThrough !== expected.expected)
    return unknown('星图与当前行情尚未同步。当前展示已保存快照，暂停最新研究标记。');
  return {state:'current',expectedThrough:expected.expected,message:'已核对 '+manifest.dataThrough+' 完整收盘批次。'};
}

async function request(fetchImpl, path) {
  const response = await fetchImpl(path, {cache:'no-cache', signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw Error('星图文件暂不可读（HTTP '+response.status+'）。');
  return response;
}
async function loadAsset(fetchImpl, manifest, name) {
  let cache = caches.get(fetchImpl);
  if (!cache) { cache = new Map(); caches.set(fetchImpl, cache); }
  const {sha256, bytes} = manifest.assets[name];
  if (cache.get(name)?.sha256 === sha256) return cache.get(name).value;
  const response = await request(fetchImpl, './data/universe/'+name+'.json?v='+sha256);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== bytes) throw Error('星图文件长度不符，数据可能正在发布，请稍后重试。');
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',buffer));
  const actual = [...digest].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  if (actual !== sha256) throw Error('星图数据批次校验失败，请稍后重试。');
  const value = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));
  cache.set(name, {sha256,value});
  return value;
}

export async function loadUniversePublication({fetchImpl=globalThis.fetch, now=new Date()}={}) {
  const json = async path => (await request(fetchImpl,path)).json();
  const [manifest, status, calendar] = await Promise.all([
    json('./data/universe/manifest.json'), json('./data/status.json').catch(()=>null), json('./data/calendar.json').catch(()=>null)
  ]);
  if (!validUniverseManifest(manifest)) throw Error('星图发布清单未通过核验，暂时无法展示。');
  const [snapshot,relations] = await Promise.all(assets.map(name=>loadAsset(fetchImpl,manifest,name)));
  if (snapshot?.schema !== 1 || snapshot.version !== 'a-share-universe-1' || !Array.isArray(snapshot.stocks) ||
      !snapshot.stocks.length || !Array.isArray(snapshot.dates) || snapshot.dates.at(-1) !== manifest.dataThrough ||
      snapshot.generatedAt !== manifest.generatedAt || keys.some(k=>snapshot[k]!==manifest[k]) ||
      relations?.schema !== 1 || relations.asOf !== manifest.generatedAt || relations.dataThrough !== manifest.dataThrough || relations.marketGeneratedAt !== manifest.marketGeneratedAt)
    throw Error('行情与关系文件尚未同步，暂停展示。');
  return {snapshot,relations,layers:null,manifest,health:universeFreshness(manifest,status,calendar,now)};
}
