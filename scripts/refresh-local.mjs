import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {localDataDirectory, publicDataDirectory, insideDirectory, atomicJSON, PROJECT_DIRECTORY} from '../local-paths.js';
import {loadMarketCalendar} from '../lib/market-calendar.js';
import {calendarExpectation, chinaDate} from '../lib/data-contract.js';

const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function optionalJSON(file, fallback = null) {
  try { return readJSON(file); } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export function acquireRefreshLock(dataDir, name = 'refresh-lock.sqlite') {
  if (!['refresh-lock.sqlite', 'supervisor-lock.sqlite'].includes(name)) throw Error('未知进程锁。');
  fs.mkdirSync(dataDir, {recursive:true, mode:0o700});
  const file = path.join(dataDir, name);
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw Error('刷新锁不能使用符号链接。');
  const db = new DatabaseSync(file, {timeout:0});
  try { db.exec('BEGIN IMMEDIATE'); }
  catch (error) {
    db.close();
    if (error.errcode === 5 || error.code === 'SQLITE_BUSY') return null;
    throw error;
  }
  // SQLite owns the OS lock: a terminated process releases it automatically.
  // There is no stale-PID unlink race, and personal records use a different DB.
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try { db.exec('ROLLBACK'); } finally { db.close(); }
  };
}

function codeVersion(projectDir) {
  const hash = createHash('sha256');
  function walk(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || ['data','node_modules','test-results','test-logs'].includes(entry.name) || entry.isSymbolicLink()) continue;
      const relative = prefix + entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), relative + '/');
      else if (/\.(?:m?js|json)$/.test(entry.name)) hash.update(relative).update('\0').update(fs.readFileSync(path.join(dir, entry.name)));
    }
  }
  walk(projectDir);
  return 'local-sha256:' + hash.digest('hex');
}

async function copyPublicBatch(source, target) {
  await fsp.cp(source, target, {recursive:true, filter:async file => {
    const stat = await fsp.lstat(file);
    if (stat.isSymbolicLink()) throw Error('行情目录含符号链接，拒绝复制到本地发布目录。');
    return !path.basename(file).startsWith('.universe-build-') && !/\.tmp-/.test(path.basename(file));
  }});
}

export function runNodeStep({projectDir, script, args = [], env, log, timeoutMs = 12 * 60_000, signal}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const output = fs.openSync(log, 'a', 0o600);
    const child = spawn(process.execPath, [path.join(projectDir, script), ...args], {cwd:projectDir, env, stdio:['ignore',output,output], windowsHide:true});
    let timedOut = false, failure, forceTimer;
    const terminate = () => {
      child.kill();
      forceTimer ??= setTimeout(() => child.kill('SIGKILL'), 1500);
    };
    const abort = () => terminate();
    signal?.addEventListener('abort', abort, {once:true});
    if (signal?.aborted) abort();
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    child.once('error', error => { failure = error; });
    child.once('close', (code, exitSignal) => {
      clearTimeout(timer); clearTimeout(forceTimer);
      signal?.removeEventListener('abort', abort); fs.closeSync(output);
      if (signal?.aborted) { reject(signal.reason); return; }
      if (failure) { reject(failure); return; }
      resolve({code:code ?? 1, signal:exitSignal, timedOut, ok:code === 0 && !timedOut});
    });
  });
}

function collectSymbols(personal, ledger) {
  const set = new Set(personal.watchlist ?? []);
  for (const item of [...(personal.research ?? []), ...(personal.portfolio ?? [])]) set.add(item.symbol);
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (/^\d{6}\.(SS|SZ)$/.test(value.symbol ?? '')) set.add(value.symbol);
    for (const child of Object.values(value)) if (child && typeof child === 'object') visit(child);
  }
  visit(ledger);
  return [...set].filter(symbol => /^\d{6}\.(SS|SZ)$/.test(symbol));
}

export async function refreshPersonalFollowup({dataDir, dataFolder, asOf = new Date().toISOString()}) {
  const [{openLocalStateDb}, {emptyLocalFollowup, advanceLocalFollowup}] = await Promise.all([
    import('../local-state-db.js'), import('../local-followup.js')
  ]);
  const db = openLocalStateDb({dataDir});
  try {
    const snapshot = db.read();
    const prior = optionalJSON(path.join(dataDir, 'followup.json'));
    const ledger = prior?.ledger ?? emptyLocalFollowup();
    const read = name => readJSON(path.join(dataFolder, name + '.json'));
    const personal = snapshot.data;
    const details = {};
    for (const symbol of collectSymbols(personal, ledger)) {
      try { details[symbol] = read('stocks/' + symbol); } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    }
    const result = advanceLocalFollowup(ledger, {
      market:read('market'), status:read('status'), calendar:read('calendar'), opportunities:read('opportunities'),
      personal, details, asOf
    });
    const value = {...result, personalRevision:snapshot.revision, refreshedAt:asOf};
    if (prior) {
      const folder = path.join(dataDir, 'followup-backups');
      fs.mkdirSync(folder, {recursive:true, mode:0o700});
      // One pre-change copy per China date. Original stamps remain in the ledger.
      const file = path.join(folder, chinaDate(new Date(asOf)) + '.json');
      if (!fs.existsSync(file)) atomicJSON(file, prior);
      const backups = fs.readdirSync(folder).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().reverse();
      for (const name of backups.slice(30)) fs.unlinkSync(path.join(folder, name));
    }
    atomicJSON(path.join(dataDir, 'followup.json'), value);
    return {personalRevision:snapshot.revision, summary:result.summary};
  } finally { db.close(); }
}

export async function runLocalRefresh({dataDir = localDataDirectory(), projectDir = PROJECT_DIRECTORY, mode = 'all', runStep = runNodeStep, signal} = {}) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('本地更新需要 Node.js 24 或更新版本。');
  signal?.throwIfAborted();
  if (!['all','news','followup'].includes(mode)) throw Error('更新模式必须是 all、news 或 followup。');
  dataDir = path.resolve(dataDir); projectDir = path.resolve(projectDir);
  fs.mkdirSync(dataDir, {recursive:true, mode:0o700});
  const projectReal = fs.realpathSync(projectDir), dataReal = fs.realpathSync(dataDir);
  if (insideDirectory(projectReal, dataReal) || insideDirectory(dataReal, projectReal)) throw Error('私人数据目录必须与项目代码目录分开存放。');
  const unlock = acquireRefreshLock(dataDir);
  if (!unlock) return {state:'busy', mode, message:'另一项本地更新正在运行。'};
  const startedAt = new Date().toISOString();
  const stateFile = path.join(dataDir, mode === 'news' ? 'news-refresh-status.json' : mode === 'followup' ? 'followup-refresh-status.json' : 'refresh-status.json');
  let priorStatus;
  try { priorStatus = optionalJSON(stateFile, {}); }
  catch (error) { unlock(); throw error; }
  const report = {schema:1, mode, state:'running', lastAttemptAt:startedAt, lastSuccessAt:priorStatus.lastSuccessAt ?? null, attemptsDate:chinaDate(new Date()), attemptsToday:(priorStatus.attemptsDate===chinaDate(new Date())?priorStatus.attemptsToday??0:0)+1, steps:[]};
  let stage = null;
  try {
    atomicJSON(stateFile, report);
    let current = publicDataDirectory({dataDir, projectDir, env:{}});
    if (mode === 'followup') {
      const followup = await refreshPersonalFollowup({dataDir, dataFolder:current});
      Object.assign(report, {state:'ok', personalRevision:followup.personalRevision, lastSuccessAt:new Date().toISOString()});
      return report;
    }
    const version = codeVersion(projectDir);
    const batch = 'batch-' + randomUUID();
    // News has its own time/version contract and updates atomically within the
    // current private public-data batch. Never modify the repository snapshot.
    const needCopy = mode === 'all' || !insideDirectory(path.join(dataDir, 'public-batches'), current);
    if (needCopy) {
      stage = path.join(dataDir, 'public-batches', batch);
      await copyPublicBatch(current, stage);
      signal?.throwIfAborted();
      atomicJSON(path.join(stage, 'local-batch.json'), {schema:1, batch, createdAt:startedAt, codeVersion:version});
      current = stage;
    }
    const logFolder = path.join(dataDir, 'logs'); fs.mkdirSync(logFolder, {recursive:true, mode:0o700});
    const log = path.join(logFolder, startedAt.slice(0,10) + '-' + mode + '.log');
    const env = {...process.env, ALLEN_DATA_DIR:dataDir, ALLEN_PUBLIC_DATA_DIR:current, GITHUB_SHA:version, DATABASE_URL:''};
    delete env.GITHUB_OUTPUT;
    const step = async (name, script, args = []) => {
      signal?.throwIfAborted();
      const result = await runStep({projectDir, script, args, env, log, signal});
      signal?.throwIfAborted();
      report.steps.push({name, ok:result.ok, code:result.code, timedOut:!!result.timedOut});
      atomicJSON(stateFile, report);
      return result.ok;
    };
    const calendar = loadMarketCalendar();
    const expectation = calendarExpectation(calendar, new Date());
    report.calendar = {validThrough:calendar?.validThrough ?? null, verified:expectation.verified, reason:expectation.reason};
    if (mode === 'all') {
      await step('行情与质量校验', 'scripts/refresh-market.mjs');
      await step('公司财报与公告资料', 'scripts/refresh-research.mjs');
      await step('机会索引与独立核价', 'scripts/build-opportunities.mjs');
      await step('公开前瞻研究', 'scripts/build-forward-study.mjs');
      await step('买前条件跟踪', 'scripts/build-buy-reminders.mjs', ['--initialize']);
    }
    const priorities = path.join(dataDir, 'news-priorities.json');
    if (!await step('公告核查顺序', 'scripts/live-news-priorities.mjs', [priorities, path.join(current,'news.json')])) atomicJSON(priorities, []);
    await step('最新公开公告', 'scripts/collect-live-news.mjs', [path.join(current,'news.json'), path.join(current,'news.json'), priorities]);
    const news = optionalJSON(path.join(current, 'news.json'));
    if (!news || news.state === 'failed') report.steps.push({name:'公告来源有效性', ok:false, code:2});
    await step('公告与价格条件交叉核查', 'scripts/build-reminder-notices.mjs', [path.join(current,'news.json'), path.join(current,'buy-review-notices.json')]);
    if (mode === 'all') {
      env.UNIVERSE_NEWS_FILE = path.join(current, 'news.json');
      await step('关系图快照', 'scripts/build-universe.mjs');
    }
    // A failed refresh may intentionally retain old price files plus a new
    // failed status. Existing data-contract gates then pause their use.
    for (const file of ['market','status','calendar','opportunities']) readJSON(path.join(current, file + '.json'));
    signal?.throwIfAborted();
    if (needCopy) atomicJSON(path.join(dataDir, 'public-current.json'), {schema:1, batch, publishedAt:new Date().toISOString(), codeVersion:version});
    stage = null;
    if (mode === 'all') {
      try { await refreshPersonalFollowup({dataDir, dataFolder:current}); report.steps.push({name:'个人六步跟踪与到期复盘', ok:true, code:0}); }
      catch (error) { report.steps.push({name:'个人六步跟踪与到期复盘', ok:false, code:1, error:String(error.message).slice(0,240)}); }
    }
    const failures = report.steps.filter(item => !item.ok);
    report.state = failures.length ? 'partial' : 'ok';
    const marketStatus = readJSON(path.join(current, 'status.json'));
    if (mode === 'all' && !['ok','partial'].includes(marketStatus.state)) report.state = 'failed';
    report.dataThrough = marketStatus.dataThrough ?? null;
    report.coverage = marketStatus.coverage ?? null;
    if (report.state === 'ok') report.lastSuccessAt = new Date().toISOString();
    report.message = failures.length ? '部分更新未完成；请按各模块的数据日期和暂停原因使用。' : '本地更新完成。';
    await retainRecentBatches(dataDir, current);
    return report;
  } catch (error) {
    report.state = signal?.aborted ? 'cancelled' : 'failed';
    report.error = '本地更新未完成：' + String(error?.message ?? error).replace(/(https?:\/\/)[^/@\s]+@/g, '$1[redacted]@').slice(0,280);
    return report;
  } finally {
    report.completedAt = new Date().toISOString();
    try { atomicJSON(stateFile, report); }
    finally {
      try { if (stage) await fsp.rm(stage, {recursive:true, force:true}); }
      finally { unlock(); }
    }
  }
}

async function retainRecentBatches(dataDir, current) {
  const root = path.join(dataDir, 'public-batches');
  const batches = [];
  for (const entry of await fsp.readdir(root, {withFileTypes:true})) {
    if (!entry.isDirectory() || !/^batch-[a-f0-9-]{36}$/.test(entry.name)) continue;
    const folder = path.join(root, entry.name);
    const marker = optionalJSON(path.join(folder, 'local-batch.json'));
    if (marker?.batch === entry.name) batches.push({folder, createdAt:marker.createdAt});
  }
  batches.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  for (const batch of batches.slice(3)) if (batch.folder !== current) await fsp.rm(batch.folder, {recursive:true, force:true});
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const mode = process.argv.includes('--news') ? 'news' : process.argv.includes('--followup') ? 'followup' : 'all';
  console.log(mode === 'all' ? '正在更新本地行情、研究资料和跟踪；首次获取可能需要数分钟。' : mode === 'news' ? '正在更新公开公告…' : '正在重算个人跟踪…');
  const result = await runLocalRefresh({mode});
  console.log('LOCAL_REFRESH ' + JSON.stringify({mode:result.mode, state:result.state, dataThrough:result.dataThrough, message:result.message, error:result.error, steps:result.steps}));
  if (!['ok','busy'].includes(result.state)) process.exitCode = 2;
}
