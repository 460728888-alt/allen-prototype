import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {startLocalServer} from './local-server.mjs';
import {emptyLocalFollowup} from '../local-followup.js';

async function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'allen-http-test-'));
  const projectDir = path.join(root, 'public');
  const dataDir = path.join(root, 'private');
  fs.mkdirSync(path.join(projectDir, 'data'), {recursive: true});
  fs.writeFileSync(path.join(projectDir, 'index.html'), '<!doctype html><title>Fixture</title>');
  fs.writeFileSync(path.join(projectDir, 'personal-app.js'), 'export const fixture=true;');
  fs.writeFileSync(path.join(projectDir, 'data', 'market.json'), '{"batch":"repository"}');
  const app = await startLocalServer({projectDir, dataDir, port: 0, env: {}, ...options});
  t.after(async () => { await app.close(); fs.rmSync(root, {recursive: true, force: true}); });
  const get = (url, headers = {}) => fetch(app.url + url, {headers});
  const post = (url, body, headers = {}) => fetch(app.url + url, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Allen-Local': '1', Origin: app.url, ...headers}, body: JSON.stringify(body)});
  return {root, projectDir, dataDir, app, get, post};
}

function rawGet(url, route, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get({hostname: '127.0.0.1', port: new URL(url).port, path: route, headers}, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({status: response.statusCode, body: Buffer.concat(chunks).toString('utf8')}));
    });
    request.on('error', reject);
  });
}

test('local index responses carry a runtime storage marker with correct GET and HEAD lengths without changing source files', async t => {
  const f = await fixture(t);
  const file = path.join(f.projectDir, 'index.html');
  const source = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>本地测试</title></head><body>完整内容</body></html>';
  fs.writeFileSync(file, source);
  const marker = '<meta name="allen-storage-mode" content="local">';
  const expected = source.replace('<head>', '<head>' + marker);
  for (const route of ['/', '/index.html']) {
    const response = await f.get(route);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), expected);
    assert.equal(Number(response.headers.get('content-length')), Buffer.byteLength(expected));
    const head = await fetch(f.app.url + route, {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), Buffer.byteLength(expected));
    assert.equal(await head.text(), '');
  }
  assert.equal(fs.readFileSync(file, 'utf8'), source, 'the repository index must remain a static-site document');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('allen-storage-mode'));
  assert.equal(await (await f.get('/personal-app.js')).text(), 'export const fixture=true;', 'other static assets are not transformed');
});

test('local HTTP API saves records and reports CAS conflicts without lost writes', async t => {
  const f = await fixture(t);
  const status = await (await f.get('/api/local/status')).json();
  assert.equal(status.mode, 'local');
  assert.equal(status.dataDirectoryId, createHash('sha256').update(fs.realpathSync(f.dataDir)).digest('hex').slice(0, 16));
  assert.equal(status.storage, 'sqlite');
  assert.equal(status.backups.count, 1);
  assert.ok(!JSON.stringify(status).includes(f.dataDir));
  assert.equal((await f.get('/api/local/state')).status, 403);
  const state = await (await f.get('/api/local/state', {'X-Allen-Local': '1'})).json();
  assert.equal(state.revision, 0);
  const first = await f.post('/api/local/command', {expectedRevision: 0, action: 'addWatch', args: ['600036.SS']});
  assert.equal(first.status, 200);
  const stale = await f.post('/api/local/command', {expectedRevision: 0, action: 'addWatch', args: ['000001.SZ']});
  assert.equal(stale.status, 409);
  const conflict = await stale.json();
  assert.equal(conflict.revision, 1);
  assert.deepEqual(conflict.data.watchlist, ['600036.SS']);
  const bad = await f.post('/api/local/command', {expectedRevision: 1, action: 'exportJSON', args: []});
  assert.equal(bad.status, 400);
  const backup = await f.post('/api/local/backup', {});
  assert.equal(backup.status, 200);
  assert.equal((await backup.json()).kind, 'manual');
});

test('Host, Origin, fetch-site, JSON content type and local header reject cross-site writes', async t => {
  const f = await fixture(t);
  const command = {expectedRevision: 0, action: 'addWatch', args: ['600036.SS']};
  assert.equal((await f.post('/api/local/command', command, {Origin: 'https://other.invalid'})).status, 403);
  assert.equal((await f.post('/api/local/command', command, {'X-Allen-Local': '0'})).status, 403);
  assert.equal((await f.post('/api/local/command', command, {'Sec-Fetch-Site': 'cross-site'})).status, 403);
  assert.equal((await f.post('/api/local/command', command, {'Content-Type': 'text/plain'})).status, 415);
  assert.equal((await rawGet(f.app.url, '/api/local/status', {Host: 'rebound.invalid'})).status, 403);
  assert.equal((await f.get('/api/local/state', {'X-Allen-Local': '1', Origin: 'null'})).status, 403);
  const state = await (await f.get('/api/local/state', {'X-Allen-Local': '1'})).json();
  assert.equal(state.revision, 0);
});

test('static serving protects private data, traversal, source tools and symbolic links', async t => {
  const f = await fixture(t);
  fs.mkdirSync(path.join(f.projectDir, '.git'));
  fs.writeFileSync(path.join(f.projectDir, '.git', 'config'), 'private git data');
  fs.writeFileSync(path.join(f.projectDir, 'personal-export.json'), '{"secret":"private"}');
  fs.writeFileSync(path.join(f.projectDir, 'local-state-db.js'), 'server source');
  fs.symlinkSync(f.app.db.databaseFile, path.join(f.projectDir, 'data', 'leak.json'));
  fs.symlinkSync(f.app.db.databaseFile, path.join(f.projectDir, 'leak.js'));
  assert.equal((await f.get('/')).status, 200);
  assert.equal((await f.get('/personal-app.js')).status, 200);
  for (const route of ['/personal-export.json', '/local-state-db.js', '/scripts/local-server.mjs', '/personal.sqlite', '/private/personal.sqlite', '/data/leak.json', '/leak.js', '/.git/config', '/%2e%2e/private/personal.sqlite', '/data/%2e%2e/personal.sqlite', '/data\\..\\personal.sqlite']) {
    const result = await rawGet(f.app.url, route);
    assert.ok([403, 404].includes(result.status), `${route} unexpectedly returned ${result.status}`);
    assert.ok(!result.body.includes('SQLite format'));
    assert.ok(!result.body.includes('private git data'));
  }
});

test('public data switches by validated pointer on each request without serving the private root', async t => {
  const f = await fixture(t);
  assert.equal((await (await f.get('/data/market.json')).json()).batch, 'repository');
  for (const label of ['first', 'second']) {
    const batch = `batch-${randomUUID()}`;
    const directory = path.join(f.dataDir, 'public-batches', batch);
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(path.join(directory, 'market.json'), JSON.stringify({batch: label}));
    fs.writeFileSync(path.join(f.dataDir, 'public-current.json'), JSON.stringify({schema: 1, batch}));
    assert.equal((await (await f.get('/data/market.json')).json()).batch, label);
  }
  fs.writeFileSync(path.join(f.dataDir, 'public-current.json'), '{"schema":1,"batch":"../../"}');
  assert.equal((await f.get('/data/market.json')).status, 503, 'bad pointer must not silently fall back to old data');
});

test('public-data override cannot publish private followup backups, logs, database backups or ancestors', async t => {
  const env = {};
  const f = await fixture(t, {env});
  const secret = 'PRIVATE-FOLLOWUP-DO-NOT-PUBLISH';
  const forbidden = [f.dataDir, f.root, path.join(f.dataDir, 'followup-backups'), path.join(f.dataDir, 'logs'), path.join(f.dataDir, 'backups'), path.join(f.dataDir, 'public-batches'), path.join(f.dataDir, 'public-batches', 'batch-not-a-uuid'), path.join(f.dataDir, 'public-batches', 'batch-' + '-'.repeat(36))];
  for (const directory of forbidden) {
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(path.join(directory, 'private.json'), JSON.stringify({note: secret}));
    env.ALLEN_PUBLIC_DATA_DIR = directory;
    const response = await f.get('/data/private.json');
    assert.equal(response.status, 503, `private override was not rejected: ${directory}`);
    assert.ok(!(await response.text()).includes(secret));
  }
});

test('public-data mounts validate both configured and real paths against private aliases', async t => {
  const env = {};
  const f = await fixture(t, {env});
  const privateFolder = path.join(f.dataDir, 'followup-backups');
  const publicBatch = path.join(f.dataDir, 'public-batches', `batch-${randomUUID()}`);
  fs.mkdirSync(privateFolder, {recursive: true});
  fs.mkdirSync(publicBatch, {recursive: true});
  fs.writeFileSync(path.join(privateFolder, 'market.json'), '{"secret":"PRIVATE-LEDGER"}');
  fs.writeFileSync(path.join(publicBatch, 'market.json'), '{"batch":"safe"}');
  const aliases = [
    [path.join(f.dataDir, 'public-batches', `batch-${randomUUID()}`), privateFolder],
    [path.join(privateFolder, 'public-alias'), publicBatch],
    [path.join(f.root, 'outside-private-alias'), privateFolder],
    [path.join(f.root, 'outside-batch-alias'), publicBatch],
    [path.join(f.root, 'outside-ancestor-alias'), f.root]
  ];
  for (const [alias, target] of aliases) {
    fs.symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    env.ALLEN_PUBLIC_DATA_DIR = alias;
    const response = await f.get('/data/market.json');
    assert.equal(response.status, 503, `unsafe alias was not rejected: ${alias}`);
    assert.ok(!(await response.text()).includes('PRIVATE-LEDGER'));
  }
});

test('strict public batch roots, their ordinary subdirectories and separate external public folders remain usable', async t => {
  const env = {};
  const f = await fixture(t, {env});
  const batch = path.join(f.dataDir, 'public-batches', `batch-${randomUUID()}`);
  const allowed = [batch, path.join(batch, 'stocks'), path.join(f.root, 'separate-public-data')];
  for (const [index, directory] of allowed.entries()) {
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(path.join(directory, 'market.json'), JSON.stringify({public: true, index}));
    env.ALLEN_PUBLIC_DATA_DIR = directory;
    const response = await f.get('/data/market.json');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {public: true, index});
  }
});

test('followup and refresh status handle absent or corrupt files without publishing them as assets', async t => {
  const f = await fixture(t);
  const headers = {'X-Allen-Local': '1'};
  assert.deepEqual(await (await f.get('/api/local/followup', headers)).json(), {ledger: null, summary: null});
  const envelope = {ledger: {schema: 1, records: [{symbol: '600036.SS'}]}, summary: {count: 1}, personalRevision: 7, refreshedAt: '2026-12-03T08:00:00.000Z'};
  fs.writeFileSync(path.join(f.dataDir, 'followup.json'), JSON.stringify(envelope));
  assert.deepEqual(await (await f.get('/api/local/followup', headers)).json(), {ledger: null, summary: envelope.summary, personalRevision: 7, refreshedAt: envelope.refreshedAt});
  fs.writeFileSync(path.join(f.dataDir, 'refresh-status.json'), '{invalid');
  const status = await (await f.get('/api/local/status')).json();
  assert.equal(status.mode, 'local');
  assert.equal(status.refresh.state, 'error');
  fs.writeFileSync(path.join(f.dataDir, 'followup.json'), '{invalid');
  assert.equal((await f.get('/api/local/followup', headers)).status, 503);
  assert.equal((await f.get('/followup.json')).status, 404);
});

test('a followup ledger larger than 9 MiB returns only its compact current summary and preserves all history', async t => {
  const f = await fixture(t);
  const refreshedAt = '2026-12-03T08:00:00.000Z';
  const ledger = emptyLocalFollowup();
  ledger.createdAt = ledger.updatedAt = refreshedAt;
  ledger.transitions = Array.from({length: 10000}, (_, index) => ({
    id: `600036.SS|${refreshedAt}|${index + 1}`, symbol: '600036.SS', recordedAt: refreshedAt,
    dataThrough: '2026-12-03', from: 'watch', to: 'paused', label: '历史条件留档',
    reason: 'historical-condition-evidence-'.repeat(36), signature: `historical-${index}`
  }));
  const summary = {generatedAt: refreshedAt, counts: {tracked: 1, paused: 1}, rows: [{symbol: '600036.SS', state: 'paused'}]};
  const file = path.join(f.dataDir, 'followup.json');
  const raw = JSON.stringify({ledger, summary, personalRevision: 4, refreshedAt, internalHistoryNote: 'DO-NOT-SEND-PRIVATE-HISTORY'});
  assert.ok(Buffer.byteLength(raw) > 9 * 1024 * 1024);
  fs.writeFileSync(file, raw);
  const before = createHash('sha256').update(raw).digest('hex');
  const response = await f.get('/api/local/followup', {'X-Allen-Local': '1'});
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.ok(Buffer.byteLength(body) < 4096, 'the browser must not receive the historical ledger');
  assert.deepEqual(JSON.parse(body), {ledger: null, summary, personalRevision: 4, refreshedAt});
  assert.ok(!body.includes('historical-condition-evidence'));
  assert.ok(!body.includes('DO-NOT-SEND-PRIVATE-HISTORY'));
  assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), before, 'serving a summary must not rewrite or trim local history');
});

test('local server refuses a network-wide bind', async () => {
  await assert.rejects(startLocalServer({host: '0.0.0.0'}), /仅支持本机访问/);
});

test('reconciliation trusts only the local batch and pauses quarantined price data', async t => {
  const f = await fixture(t, {now: () => '2026-12-03T08:00:00.000Z'});
  const write = (name, value) => fs.writeFileSync(path.join(f.projectDir, 'data', name + '.json'), JSON.stringify(value));
  const generatedAt = '2026-12-03T07:40:00.000Z';
  const through = '2026-12-03';
  const row = {symbol: '600036.SS', name: '合成样本', price: 10, dataThrough: through, generatedAt, data: {state: 'ok', complete: true, historyStart: '2026-01-01', corporateActions: []}};
  const market = {generatedAt, dataThrough: through, stocks: [row]};
  const status = {state: 'ok', generatedAt, dataThrough: through, coverage: {usable: 1}};
  const opportunities = {state: 'ok', marketGeneratedAt: generatedAt, priceDataThrough: through};
  write('calendar', {source: 'synthetic-test-calendar', validFrom: '2026-12-01', validThrough: '2026-12-31', sessions: ['2026-12-01', '2026-12-02', through]});
  write('market', market); write('status', status); write('opportunities', opportunities);
  const original = {symbol: row.symbol, name: row.name, dataThrough: '2026-12-02', strategyVersion: 'fixture', levels: {invalidation: 8}};
  assert.equal((await f.post('/api/local/command', {expectedRevision: 0, action: 'addResearch', args: [original]})).status, 200);
  const fabricated = {...market, stocks: [{...row, price: 1}], expectedThrough: through};
  const reconciled = await f.post('/api/local/command', {expectedRevision: 1, action: 'reconcile', args: [fabricated]});
  assert.equal(reconciled.status, 200);
  const saved = await reconciled.json();
  assert.equal(saved.data.research[0].status, 'observing');
  assert.equal(saved.data.research[0].events[0].snapshot.price, 10, 'browser-supplied prices are ignored');
  write('opportunities', {...opportunities, dailyPriceCheck: {schema: 1, source: 'Tencent', checkedAt: '2026-12-03T07:41:00.000Z', marketGeneratedAt: generatedAt, priceDataThrough: through, rows: {'600036.SS': {state: 'mismatch', date: through, fields: ['open']}}}});
  const refused = await f.post('/api/local/command', {expectedRevision: 2, action: 'reconcile', args: []});
  assert.equal(refused.status, 422);
  assert.deepEqual(f.app.db.read(), {revision: saved.revision, data: saved.data}, 'quarantined batches leave original records untouched');
});
