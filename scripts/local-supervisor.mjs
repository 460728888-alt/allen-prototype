import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {localDataDirectory, publicDataDirectory, insideDirectory, PROJECT_DIRECTORY} from '../local-paths.js';
import {loadMarketCalendar} from '../lib/market-calendar.js';
import {nextLocalJob} from '../local-schedule.js';
import {runLocalRefresh, acquireRefreshLock} from './refresh-local.mjs';

if (Number(process.versions.node.split('.')[0]) < 24) throw Error('本地版需要 Node.js 24 或更新版本。');
const dataDir = localDataDirectory();
fs.mkdirSync(dataDir, {recursive:true, mode:0o700});
const realData = fs.realpathSync(dataDir), realProject = fs.realpathSync(PROJECT_DIRECTORY);
if (insideDirectory(realProject, realData) || insideDirectory(realData, realProject)) throw Error('私人数据目录必须与项目代码目录分开存放。');
const dataDirectoryId = createHash('sha256').update(realData).digest('hex').slice(0,16);
const port = Number(process.env.ALLEN_PORT || 8765);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('ALLEN_PORT 必须在 1024–65535 之间。');
const url = 'http://127.0.0.1:' + port;
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const cancellation = new AbortController();
let server, stopping = false, restarting = 0, interval, restartTimer, activeTick, releaseSupervisor;

async function healthy() {
  let state;
  try {
    const r = await fetch(url + '/api/local/status', {signal:AbortSignal.timeout(1500)});
    if (!r.ok) return false;
    state = await r.json();
  } catch { return false; }
  if (state.mode !== 'local') return false;
  if (state.dataDirectoryId !== dataDirectoryId) throw Error('这个端口已有使用其他数据目录或旧版本的网站，请先关闭该进程，或更换 ALLEN_PORT。');
  return true;
}
function launchBrowser() {
  const command = process.platform === 'win32' ? ['cmd.exe',['/d','/c','start','',url]] : process.platform === 'darwin' ? ['open',[url]] : ['xdg-open',[url]];
  const browser = spawn(command[0], command[1], {stdio:'ignore', windowsHide:true});
  browser.on('error', () => console.log('请在浏览器打开 ' + url));
}
function startServer() {
  if (stopping) return;
  server = spawn(process.execPath, [path.join(PROJECT_DIRECTORY,'scripts/local-server.mjs')], {
    cwd:PROJECT_DIRECTORY, env:{...process.env, ALLEN_DATA_DIR:dataDir, ALLEN_PORT:String(port)}, stdio:'inherit'
  });
  server.on('error', error => console.error('本地网站未能启动：' + error.message));
  server.on('exit', code => {
    if (stopping) return;
    if (++restarting > 3) { console.error('网站连续退出，请检查上方错误和 Node.js 版本。'); void stop(1); return; }
    console.error('网站进程已退出，正在重启（' + restarting + '/3，退出码 ' + code + '）。');
    restartTimer = setTimeout(startServer, 2000);
  });
}
async function performTick() {
  if (stopping) return;
  try {
    // Load private tracking immediately, even when a public acquisition will be
    // slow. A full refresh calculates it again after publishing the new batch.
    await runLocalRefresh({dataDir, mode:'followup', signal:cancellation.signal});
    const folder = publicDataDirectory({dataDir, env:{}});
    const choice = nextLocalJob({
      calendar:loadMarketCalendar(), marketStatus:read(path.join(folder,'status.json')),
      refreshStatus:read(path.join(dataDir,'refresh-status.json')),
      newsStatus:read(path.join(dataDir,'news-refresh-status.json')), news:read(path.join(folder,'news.json'))
    });
    if (choice.mode) {
      console.log(choice.mode === 'all' ? '正在更新完整交易日行情与研究资料…' : '正在核查公开公告…');
      const result = await runLocalRefresh({dataDir, mode:choice.mode, signal:cancellation.signal});
      console.log('更新状态：' + result.state + (result.message ? '；' + result.message : ''));
    } else if (choice.reason === 'calendar_unverified') {
      console.error('自动行情判断已暂停：请更新覆盖当前日期的已核验交易日历。');
    }
  } catch (error) { if (!stopping) console.error('本地调度暂停本次任务：' + error.message); }
}
function tick() {
  if (activeTick || stopping) return;
  activeTick = performTick().finally(() => { activeTick = null; });
}
async function stop(code = 0) {
  if (stopping) return;
  stopping = true; clearInterval(interval); clearTimeout(restartTimer);
  cancellation.abort(new Error('用户停止了本地工作站。'));
  const serverClosed = server && server.exitCode === null && server.signalCode === null
    ? new Promise(resolve => { server.once('close', resolve); server.kill(); })
    : Promise.resolve();
  // Wait for the acquisition child and temporary-batch cleanup before unlocking.
  const deadline = setTimeout(() => { server?.kill('SIGKILL'); process.exit(code); }, 10_000);
  await Promise.allSettled([activeTick, serverClosed]);
  clearTimeout(deadline); releaseSupervisor?.();
  process.exitCode = code;
}
process.on('SIGINT', () => { void stop(); }); process.on('SIGTERM', () => { void stop(); });

try {
  releaseSupervisor = acquireRefreshLock(dataDir, 'supervisor-lock.sqlite');
  if (!releaseSupervisor) {
    if (await healthy() && process.argv.includes('--open')) launchBrowser();
    console.log('本地调度已经在运行，请查看原工作站窗口：' + url);
  } else {
    let ready = await healthy();
    if (ready) console.log('已接管现有网站的本地更新；原网站进程由它原来的窗口管理。');
    else {
      startServer();
      for (let attempt = 0; attempt < 30 && !stopping; attempt++) {
        if (await healthy()) { ready = true; break; }
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }
    if (!ready) await stop(1);
    else if (!stopping) {
      console.log('Allen 本地工作站：' + url);
      console.log('在本窗口按 Ctrl+C 停止本地更新和本窗口启动的网站。北京时间 08:00–23:00 自动检查更新。');
      if (process.argv.includes('--open')) launchBrowser();
      interval = setInterval(tick, 60_000); tick();
    }
  }
} catch (error) {
  console.error(error.message); await stop(1);
}
