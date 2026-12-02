import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {openLocalStateDb, LocalStateError} from '../local-state-db.js';
import {localDataDirectory, publicDataDirectory} from '../local-paths.js';
import {assessData} from '../personal-domain.js';
import {reviewPublishedQuotes} from '../source-integrity-review.js';
import {applyCandidatePriceAudit} from '../candidate-price-review.js';

const PROJECT_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const MAX_REQUEST_BYTES = 18 * 1024 * 1024;
const MAX_FOLLOWUP_BYTES = 256 * 1024 * 1024;
const PUBLIC_BATCH_NAME = /^batch-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PUBLIC_JSON = new Set(['study-audit.json', 'training-review.json', 'long-training-review.json', 'universe-evidence.json']);
const PRIVATE_ROOT_FILES = new Set(['local-state-db.js', 'local-paths.js']);
const PUBLIC_DIRECTORIES = new Set(['lib', 'assets', 'images', 'fonts']);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2'
};

function error(message, statusCode = 400) { return Object.assign(new Error(message), {statusCode}); }
function within(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
function plain(value) { return value && typeof value === 'object' && !Array.isArray(value); }

function privateJson(dataDir, name, maximum = MAX_REQUEST_BYTES) {
  const file = path.join(dataDir, name);
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (failure) { if (failure.code === 'ENOENT') return null; throw failure; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum) throw error('本地运行记录文件格式异常。', 503);
  const result = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!plain(result)) throw error('本地运行记录文件格式异常。', 503);
  return result;
}

function requestPath(request) {
  const raw = request.url;
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.length > 4096) throw error('请求地址无效。');
  let decoded;
  try { decoded = decodeURIComponent(raw.split('?')[0]); }
  catch { throw error('请求地址编码无效。'); }
  if (/[\\\u0000:]/.test(decoded)) throw error('禁止访问此路径。', 403);
  const parts = decoded.split('/').filter(Boolean);
  if (parts.some(part => part === '.' || part === '..' || part.startsWith('.') || /[. ]$/.test(part))) throw error('禁止访问此路径。', 403);
  return {pathname: `/${parts.join('/')}`, parts};
}

function checkOrigin(request, port, host) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  if (host === '::1') allowedHosts.add(`[::1]:${port}`);
  const authority = request.headers.host;
  if (!allowedHosts.has(authority)) throw error('仅允许通过本机 localhost 或 127.0.0.1 访问。', 403);
  const origin = request.headers.origin;
  if (origin && origin !== `http://${authority}`) throw error('禁止来自其他网站的请求。', 403);
  if (request.headers['sec-fetch-site'] === 'cross-site') throw error('禁止跨站请求。', 403);
}

function requireLocalHeader(request) {
  if (request.headers['x-allen-local'] !== '1') throw error('缺少本地访问校验头。', 403);
}

async function bodyJSON(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) throw error('请求必须使用 application/json。', 415);
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_REQUEST_BYTES) throw error('请求超过个人记录大小限制。', 413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'), (key, item) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw error('请求包含不允许的原型键。');
      return item;
    });
    if (!plain(value)) throw error('请求必须是 JSON 对象。');
    return value;
  } catch { throw error('请求 JSON 格式无效。'); }
}

function json(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body)});
  response.end(body);
}

function staticFile(root, parts) {
  let file = root;
  for (const part of parts) {
    file = path.join(file, part);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw error('禁止访问符号链接。', 403);
  }
  const real = fs.realpathSync(file);
  if (!within(root, real)) throw error('禁止访问目录外文件。', 403);
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw error('未找到公开文件。', 404);
  return {file: real, size: stat.size};
}

export async function startLocalServer({
  projectDir = PROJECT_DIR, dataDir = localDataDirectory(),
  env = process.env, host = '127.0.0.1', port = 8765, now
} = {}) {
  if (!['127.0.0.1', '::1'].includes(host)) throw error('当前版本仅支持本机访问，不能监听局域网或公网。');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw error('端口必须在 0 到 65535 之间。');
  const project = fs.realpathSync(projectDir);
  const db = openLocalStateDb({dataDir, projectDir: project, ...(now ? {now} : {})});
  const dataDirectoryId = createHash('sha256').update(fs.realpathSync(db.dataDir)).digest('hex').slice(0, 16);
  let actualPort = port;
  let stopped = false;
  let backupFailure = null;

  function publicRoot() {
    const selected = path.resolve(publicDataDirectory({dataDir: db.dataDir, projectDir: project, env}));
    const reject = () => { throw error('公开数据目录配置包含私人记录或不受允许的路径，已拒绝提供文件。', 503); };
    const isPublicBatchPath = folder => {
      if (!within(db.dataDir, folder)) return false;
      const parts = path.relative(db.dataDir, folder).split(path.sep);
      return parts[0] === 'public-batches' && PUBLIC_BATCH_NAME.test(parts[1] || '')
        && parts.slice(2).every(part => part && !part.startsWith('.') && !/[. ]$/.test(part));
    };
    const selectedInsidePrivate = within(db.dataDir, selected);
    // Validate the configured path before resolving it. An alias placed in a
    // private-only folder must not turn that folder into a public mount point.
    if (selectedInsidePrivate ? !isPublicBatchPath(selected) : within(selected, db.dataDir)) reject();
    const root = fs.realpathSync(selected);
    if (selectedInsidePrivate) {
      // Private-root publishing is limited to a real, explicitly named public
      // batch. Reject symlinks/junctions to another batch or to private records.
      if (!isPublicBatchPath(root) || path.relative(selected, root) !== '') reject();
    } else if (within(db.dataDir, root) || within(root, db.dataDir)) {
      // An external override is not a way to alias any part of the private
      // directory (including otherwise public batches) or one of its ancestors.
      reject();
    }
    if (!fs.statSync(root).isDirectory()) reject();
    return root;
  }

  function reconciliationArgs() {
    const root = publicRoot();
    const read = name => {
      const {file, size} = staticFile(root, [name + '.json']);
      if (size > 64 * 1024 * 1024) throw error('本地行情文件超过读取限制。', 503);
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    };
    const moment = new Date(now ? now() : Date.now());
    const reviewed = reviewPublishedQuotes(read('status'), read('market'));
    const audited = applyCandidatePriceAudit(reviewed.status, reviewed.market, read('opportunities'), moment);
    const assessment = assessData(audited.status, audited.market, read('calendar'), moment);
    if (!assessment.canJudge) throw error('本地行情暂时不能更新研究状态：' + assessment.message, 422);
    return [{...audited.market, expectedThrough: assessment.expectedThrough}, {expectedThrough: assessment.expectedThrough}];
  }

  function status() {
    let refresh = null;
    try { refresh = privateJson(db.dataDir, 'refresh-status.json', 1024 * 1024); }
    catch { refresh = {state: 'error', error: '本地更新状态文件不可读，请检查本机日志。'}; }
    return {mode: 'local', dataDirectoryId, revision: db.read().revision, storage: 'sqlite', backups: {...db.backupStatus(), ...(backupFailure ? {error: backupFailure} : {})}, refresh};
  }

  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'same-origin');
    try {
      checkOrigin(request, actualPort, host);
      const {pathname, parts} = requestPath(request);
      if (pathname.startsWith('/api/')) {
        if (pathname !== '/api/local/status') requireLocalHeader(request);
        if (request.method === 'GET' && pathname === '/api/local/status') return json(response, 200, status());
        if (request.method === 'GET' && pathname === '/api/local/state') return json(response, 200, db.read());
        if (request.method === 'GET' && pathname === '/api/local/followup') {
          let envelope;
          try { envelope = privateJson(db.dataDir, 'followup.json', MAX_FOLLOWUP_BYTES); }
          catch { throw error('本地跟踪记录暂时不可读，原文件没有被覆盖。', 503); }
          if (envelope && (!Object.hasOwn(envelope, 'ledger') || !Object.hasOwn(envelope, 'summary'))) throw error('本地跟踪记录格式无效。', 503);
          // Browsers need the current summary, not the complete historical ledger.
          // The full ledger stays unchanged on this computer; this only projects
          // the response and never truncates or deletes the retained history.
          return json(response, 200, envelope ? {
            ledger: null, summary: envelope.summary,
            personalRevision: envelope.personalRevision, refreshedAt: envelope.refreshedAt
          } : {ledger: null, summary: null});
        }
        if (request.method === 'POST' && pathname === '/api/local/command') {
          const input = await bodyJSON(request);
          if (Object.keys(input).some(key => !['expectedRevision', 'action', 'args'].includes(key))) throw error('个人记录请求含未知字段。');
          if (input.action === 'reconcile') input.args = reconciliationArgs();
          return json(response, 200, db.command(input));
        }
        if (request.method === 'POST' && pathname === '/api/local/backup') {
          const input = await bodyJSON(request);
          if (Object.keys(input).length) throw error('手动备份不接受额外参数。');
          const {createdAt, revision, kind} = db.backup();
          return json(response, 200, {createdAt, revision, kind});
        }
        throw error('本地接口或请求方法不存在。', 404);
      }
      if (!['GET', 'HEAD'].includes(request.method)) throw error('公开文件仅支持读取。', 405);
      const relative = parts.length ? parts : ['index.html'];
      const extension = path.extname(relative.at(-1)).toLowerCase();
      if (!Object.hasOwn(MIME, extension) || relative.some(part => /\.(test|spec)\.[^.]+$/.test(part))) throw error('未找到公开文件。', 404);
      let root = project;
      let fileParts = relative;
      if (relative[0] === 'data') {
        root = publicRoot();
        fileParts = relative.slice(1);
        if (!fileParts.length || !['.json', '.csv', '.svg', '.png', '.jpg', '.webp'].includes(extension)) throw error('未找到公开数据文件。', 404);
      } else {
        if (relative.length > 1 && !PUBLIC_DIRECTORIES.has(relative[0])) throw error('未找到公开文件。', 404);
        if (PRIVATE_ROOT_FILES.has(relative[0]) || (relative.length === 1 && extension === '.json' && !PUBLIC_JSON.has(relative[0]))) throw error('未找到公开文件。', 404);
      }
      const asset = staticFile(root, fileParts);
      if (relative.length === 1 && relative[0] === 'index.html') {
        const marker = '<meta name="allen-storage-mode" content="local">';
        let html = fs.readFileSync(asset.file, 'utf8');
        // The server, not a fallible status request, identifies this document as
        // using computer storage. Do not write this marker into the static site.
        if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, opening => opening + marker);
        else if (/<!doctype\b[^>]*>/i.test(html)) html = html.replace(/<!doctype\b[^>]*>/i, opening => opening + marker);
        else html = marker + html;
        response.writeHead(200, {'Content-Type': MIME[extension], 'Content-Length': Buffer.byteLength(html)});
        return response.end(request.method === 'HEAD' ? undefined : html);
      }
      response.writeHead(200, {'Content-Type': MIME[extension], 'Content-Length': asset.size});
      if (request.method === 'HEAD') return response.end();
      const stream = fs.createReadStream(asset.file);
      stream.on('error', () => response.destroy());
      stream.pipe(response);
    } catch (failure) {
      if (response.headersSent) { response.destroy(); return; }
      const statusCode = failure.statusCode || (['ENOENT', 'ENOTDIR'].includes(failure.code) ? 404 : 503);
      const message = failure instanceof LocalStateError || failure.statusCode ? failure.message : statusCode === 404 ? '未找到公开文件。' : '本地服务暂时无法读取或保存，请检查本机日志；原记录未被清空。';
      json(response, statusCode, {error: message, ...(failure.snapshot || {})});
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    actualPort = server.address().port;
  } catch (failure) { db.close(); throw failure; }

  const timer = setInterval(() => {
    try { db.backupIfDue(); backupFailure = null; }
    catch { backupFailure = '每日备份未完成，请先导出记录并检查本机日志。'; }
  }, 30_000);
  timer.unref();
  const url = `http://${host === '::1' ? '[::1]' : host}:${actualPort}`;
  return {
    server, db, url,
    async close() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      await new Promise((resolve, reject) => server.close(failure => failure ? reject(failure) : resolve()));
      db.close();
    }
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = await startLocalServer({port: Number(process.env.ALLEN_PORT || 8765), host: process.env.ALLEN_HOST || '127.0.0.1'});
    console.log(`Allen 本地研究台已启动：${app.url}`);
    console.log('个人记录保存在本机 SQLite，按北京时间每日备份；关闭本窗口会停止网站。');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close().then(() => process.exit(0), () => process.exit(1)); });
  } catch (failure) {
    console.error(`本地服务启动失败：${failure.message}`);
    process.exitCode = 1;
  }
}
