import { activeData, workstationHealth } from './workstation-health.mjs';
import { createReadStream, readFileSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { stat,readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {clientPattern, openPersonalArchive, validatePersonal} from './workstation-personal-db.mjs';
import {watchView} from './workstation-watch.mjs';
import {paperReport} from './workstation-paper.mjs';

const root = fileURLToPath(new URL('./allen-prototype/allen-prototype-main/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const host = '127.0.0.1';
const port = 8765;
const workspace = fileURLToPath(new URL('./', import.meta.url));
const python = join(workspace, 'runtime', 'ml', 'Scripts', 'python.exe');
const gpuPython = join(workspace, 'runtime', 'ml-cuda', 'Scripts', 'python.exe');
let archive;
function personalArchive() {
  return archive ??= openPersonalArchive(join(workspace,'workstation-private'));
}
let privateAccess;
try {
  const config = JSON.parse(readFileSync(join(workspace, 'workstation-private', 'tailscale-access.json'), 'utf8'));
  if (/^[a-z0-9.-]+\.ts\.net$/.test(config.host) && typeof config.login === 'string' && config.login) {
    privateAccess = config;
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
let forecasting = false;

async function saveBrowserBackup(request, response, client) {
  const limit = 8 * 1024 * 1024;
  const allowedOrigin = request.headers.host === host + ':' + port
    ? 'http://127.0.0.1:8765'
    : privateAccess && 'https://' + privateAccess.host;
  if (!allowedOrigin || request.headers.origin !== allowedOrigin
      || request.headers['content-type'] !== 'application/json'
      || !clientPattern.test(client)) {
    response.writeHead(403).end();
    return;
  }
  const length = Number(request.headers['content-length']);
  if (!Number.isInteger(length) || length < 1 || length > limit) {
    response.writeHead(413).end();
    return;
  }
  let payload, updatedAt;
  try {
    const chunks = [];
    let received = 0;
    for await (const chunk of request) {
      received += chunk.length;
      if (received > limit || received > length) throw Error('Backup too large');
      chunks.push(chunk);
    }
    if (received !== length) throw Error('Incomplete backup');
    payload = Buffer.concat(chunks).toString('utf8');
    updatedAt = validatePersonal(payload);
  } catch {
    response.writeHead(400).end();
    return;
  }
  try {
    const accepted = personalArchive().save(client,payload,updatedAt);
    if (accepted) response.writeHead(204).end();
    else response.writeHead(202,{'Content-Type':types['.json'],'Cache-Control':'no-store'}).end('{"state":"saved_to_history"}');
  } catch {
    response.writeHead(503).end();
  }
}

async function serve(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-cache');
  const localRequest = request.headers.host === host + ':' + port && !request.headers['tailscale-user-login'];
  const privateRequest = privateAccess && request.headers.host === privateAccess.host
    && request.headers['tailscale-user-login'] === privateAccess.login;
  if (!localRequest && !privateRequest) {
    response.writeHead(403).end();
    return;
  }
  const url = new URL(request.url, 'http://127.0.0.1:8765');
  if (url.pathname === '/workstation/paper-account' && request.method === 'GET') {
    const report = await paperReport();
    const snapshot = report && {
      session: report.session, state: report.state, asOf: report.closedAt ?? report.markedAt ?? null,
      initialCents: report.initialCents, cashCents: report.cashCents, feesCents: report.feesCents,
      marketValueCents: report.marketValueCents, equityCents: report.equityCents, pnlCents: report.pnlCents,
      positions: report.positions.map(p => ({
        symbol: p.symbol, name: p.name, shares: p.shares, askCents: p.askCents,
        grossCents: p.grossCents, feeCents: p.feeCents, priceCents: p.mark?.priceCents ?? null,
        quoteAt: p.mark?.quoteAt ?? null
      }))
    };
    return response.writeHead(200, {'Content-Type': types['.json'], 'Cache-Control': 'private, no-store'}).end(JSON.stringify(snapshot));
  }
  if(url.pathname==='/workstation/watch-plan'&&request.method==='GET'){
    const body=JSON.stringify(await watchView());
    return response.writeHead(200,{'Content-Type':types['.json'],'Cache-Control':'no-store'}).end(body);
  }
  if (url.pathname === '/workstation/entry-alerts' && request.method === 'GET') {
    const state = JSON.parse(await readFile(join(workspace,'workstation-private','entry-monitor-status.json'),'utf8'));
    const now=Date.now(), age=now-Date.parse(state.checkedAt);
    const events=age>=0 && age<90000 ? (state.active||[]).filter(e=>e.expires>now) : [];
    return response.writeHead(200,{'Content-Type':types['.json'],'Cache-Control':'no-store'}).end(JSON.stringify({phase:state.phase,events}));
  }
  if (url.pathname === '/workstation/live' && request.method === 'GET') {
    return response.writeHead(200,{'Content-Type':types['.json'],'Cache-Control':'no-store'}).end('{"service":"allen-workstation","schema":1}');
  }
  if (url.pathname === '/workstation/browser-backup' && request.method === 'POST') {
    await saveBrowserBackup(request, response, url.searchParams.get('client') ?? '');
    return;
  }
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (url.pathname === '/workstation/browser-history' && request.method === 'GET') {
    const client = url.searchParams.get('client') || '';
    if (!clientPattern.test(client) || request.headers['x-allen-archive'] !== '1') return response.writeHead(403).end();
    const id = Number(url.searchParams.get('id') ?? url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(id) || id <= 0) return response.writeHead(400).end();
    const body = url.searchParams.has('id') ? personalArchive().download(client,id) : JSON.stringify(personalArchive().list(client,id));
    if (!body) return response.writeHead(404).end();
    return response.writeHead(200,{'Content-Type':types['.json'],'Cache-Control':'no-store'}).end(body);
  }
  if (url.pathname === '/workstation/chronos' && request.method === 'GET') {
    const symbol = url.searchParams.get('symbol') ?? '';
    const send = (status, value) => response.writeHead(status, {
      'Content-Type': types['.json'], 'Cache-Control': 'no-store',
      ...(status === 429 ? {'Retry-After':'3'} : {}),
    }).end(value);
    if (!/^\d{6}\.(SS|SZ)$/.test(symbol)) return send(400, '{"error":"Invalid symbol"}');
    if (forecasting) return send(429, '{"error":"A forecast is already running"}');
    const stock = await stat(join(await activeData(workspace), 'stocks', symbol + '.json')).catch(() => null);
    if (!stock?.isFile()) return send(404, '{"error":"Daily bars unavailable"}');
    if (forecasting) return send(429, '{"error":"A forecast is already running"}');
    forecasting = true;
    function run(useGpu) {
      execFile(useGpu ? gpuPython : python, [join(workspace, 'model-smoke.py'), 'chronos', '--forecast', symbol], {
        timeout: 60000, windowsHide: true,
        maxBuffer: 128 * 1024,
        env: { ...process.env, HF_HOME: join(workspace, 'runtime', 'huggingface'),
          HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', OMP_NUM_THREADS: '4',
          CHRONOS_DEVICE: useGpu ? 'cuda' : 'cpu', CHRONOS_MODEL: 'amazon/chronos-bolt-tiny', PYTHONIOENCODING: 'utf-8' },
      }, (error, stdout) => {
        if (error && error.code !== 3 && useGpu) return run(false);
        forecasting = false;
        if (error?.code === 3) send(422, '{"error":"Input data unavailable"}');
        else if (error) send(503, '{"error":"Local forecast unavailable"}');
        else send(200, stdout);
      });
    }
    run(existsSync(gpuPython));
    return;
  }
  if (url.pathname === '/workstation/health' && request.method === 'GET') {
    try {
      const data = await workstationHealth(workspace);
      try { data.personalArchive = {available:true, unreadable:personalArchive().unreadable}; }
      catch { data.personalArchive = {available:false}; }
      response.writeHead(200, {'Content-Type': types['.json'], 'Cache-Control': 'no-store'});
      response.end(JSON.stringify(data));
    } catch {
      response.writeHead(503, {'Content-Type': types['.json']}).end('{"error":"Health unavailable"}');
    }
    return;
  }
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  const allowed = /^\/[a-z0-9-]+\.(html|css|js|json)$/i.test(path)
    || /^\/(data|lib)(\/[a-z0-9_.-]+)+\.(js|json)$/i.test(path);
  if (!allowed || path.split('/').some(part => part.startsWith('.'))) {
    response.writeHead(404).end();
    return;
  }
  const liveNews = ['/data/local-news.json', '/data/local-buy-review-notices.json'].includes(path);
  const file = path.startsWith('/data/') && !liveNews
    ? join(await activeData(workspace), path.slice('/data/'.length))
    : join(root, path.slice(1));
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': types[extname(path)], 'Content-Length': info.size });
  if (request.method === 'HEAD') response.end();
  else createReadStream(file).on('error', () => response.destroy()).pipe(response);
}
createServer((req, res) => {
  serve(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(503);
    res.end();
  });
}).listen(port, host, () => console.log('http://' + host + ':' + port));
