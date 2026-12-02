import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openLocalStateDb, verifyLocalBackup} from '../local-state-db.js';

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'allen-state-test-'));
  const projectDir = path.join(root, 'public');
  const dataDir = path.join(root, 'private');
  fs.mkdirSync(projectDir);
  let db = openLocalStateDb({projectDir, dataDir, ...options});
  t.after(() => { db.close(); fs.rmSync(root, {recursive: true, force: true}); });
  return {root, projectDir, dataDir, get db() { return db; }, reopen() { db.close(); db = openLocalStateDb({projectDir, dataDir, ...options}); return db; }};
}

test('SQLite persists validated personal records and rejects stale windows', t => {
  const f = fixture(t);
  assert.equal(f.db.read().revision, 0);
  let saved = f.db.command({expectedRevision: 0, action: 'addWatch', args: ['600036.SS']});
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.data.watchlist, ['600036.SS']);
  const other = openLocalStateDb({projectDir: f.projectDir, dataDir: f.dataDir});
  try {
    assert.throws(() => other.command({expectedRevision: 0, action: 'addWatch', args: ['000001.SZ']}), failure => {
      assert.equal(failure.statusCode, 409);
      assert.equal(failure.snapshot.revision, 1);
      assert.deepEqual(failure.snapshot.data.watchlist, ['600036.SS']);
      return true;
    });
    saved = other.command({expectedRevision: 1, action: 'addNote', args: ['600036.SS', '真实保存的个人笔记']});
  } finally { other.close(); }
  assert.equal(f.reopen().read().revision, 2);
  assert.equal(f.db.read().data.notes[0].text, '真实保存的个人笔记');
  assert.equal(f.db.command({expectedRevision: 2, action: 'addWatch', args: ['600036.SS']}).revision, 2, 'idempotent operations do not create false revisions');
  assert.throws(() => f.db.command({expectedRevision: 2, action: 'addWatch', args: ['invalid']}), /A股代码/);
  assert.deepEqual(f.db.read(), {revision: saved.revision, data: saved.data}, 'rejected commands keep all prior records');
});

test('validated backup restores exactly with a new CAS revision and keeps the pre-restore record', t => {
  const f = fixture(t);
  f.db.command({expectedRevision: 0, action: 'setHolding', args: [{symbol: '600036.SS', name: '合成持仓', quantity: 100, cost: 10}]});
  const backup = f.db.backup();
  assert.equal(verifyLocalBackup(backup.path).data.portfolio[0].quantity, 100);
  f.db.command({expectedRevision: 1, action: 'addNote', args: ['600036.SS', '恢复之前的笔记']});
  const restored = f.db.restoreBackup(backup.path, {expectedRevision: 2});
  assert.equal(restored.revision, 3);
  assert.deepEqual(restored.data, backup.data);
  const beforeRestore = fs.readdirSync(f.db.backupDirectory).find(name => name.startsWith('restore-'));
  assert.equal(verifyLocalBackup(path.join(f.db.backupDirectory, beforeRestore)).data.notes[0].text, '恢复之前的笔记');
  assert.deepEqual(f.reopen().read(), restored);
  const corrupted = JSON.parse(fs.readFileSync(backup.path, 'utf8'));
  corrupted.data.portfolio[0].quantity = 200;
  const tampered = path.join(f.root, 'tampered.json');
  fs.writeFileSync(tampered, JSON.stringify(corrupted));
  assert.throws(() => f.db.restoreBackup(tampered, {expectedRevision: 3}), /校验值/);
  assert.deepEqual(f.db.read(), restored);
});

test('merge import preserves original research timestamps and conflicts cannot partially update a batch', t => {
  const f = fixture(t);
  const original = {schema: 1, updatedAt: '2026-10-01T10:00:00.000Z', watchlist: ['600036.SS'], research: [{id: 'historical-research', symbol: '600036.SS', name: '合成样本', createdAt: '2026-10-01T08:00:00.000Z', dataThrough: '2026-09-30', strategyVersion: 'original-1', original: {symbol: '600036.SS', dataThrough: '2026-09-30', note: '原判断'}, events: [], status: 'observing'}], notes: [], portfolio: [{symbol: '600036.SS', name: '合成样本', quantity: 100, cost: 10}], riskBudget: null};
  const imported = f.db.command({expectedRevision: 0, action: 'importJSON', args: [JSON.stringify(original)]});
  assert.equal(imported.data.research[0].createdAt, original.research[0].createdAt);
  assert.deepEqual(imported.data.research[0].original, original.research[0].original);
  assert.equal(f.db.command({expectedRevision: 1, action: 'importJSON', args: [JSON.stringify(original)]}).revision, 1);
  const conflict = structuredClone(original);
  conflict.watchlist.push('000001.SZ');
  conflict.portfolio[0].quantity = 200;
  assert.throws(() => f.db.command({expectedRevision: 1, action: 'importJSON', args: [JSON.stringify(conflict)]}), /整批导入取消/);
  assert.deepEqual(f.db.read(), {revision: 1, data: imported.data});
});

test('daily and pre-change backups have bounded retention and each is independently verifiable', t => {
  let instant = Date.parse('2026-12-01T00:00:00Z');
  const f = fixture(t, {now: () => new Date(instant).toISOString(), retention: {daily: 3, change: 4, manual: 2, restore: 2}});
  for (let revision = 0; revision < 7; revision++) {
    instant += 86400000;
    f.db.command({expectedRevision: revision, action: 'addNote', args: ['600036.SS', `合成记录 ${revision}`]});
  }
  const names = fs.readdirSync(f.db.backupDirectory);
  assert.equal(names.filter(name => name.startsWith('daily-')).length, 3);
  assert.equal(names.filter(name => name.startsWith('change-')).length, 4);
  for (const name of names) verifyLocalBackup(path.join(f.db.backupDirectory, name));
  assert.equal(f.db.backupStatus().count, 7);
});

test('startup refuses corrupt or missing persisted state instead of rebuilding an empty record', t => {
  const f = fixture(t);
  f.db.command({expectedRevision: 0, action: 'addWatch', args: ['600036.SS']});
  const databaseFile = f.db.databaseFile;
  f.db.close();
  let corruptor = new DatabaseSync(databaseFile);
  corruptor.prepare('UPDATE personal_state SET payload = ? WHERE id = 1').run('{broken');
  corruptor.close();
  assert.throws(() => openLocalStateDb({projectDir: f.projectDir, dataDir: f.dataDir}), /JSON/);
  corruptor = new DatabaseSync(databaseFile);
  assert.equal(corruptor.prepare('SELECT payload FROM personal_state').get().payload, '{broken');
  corruptor.exec('DELETE FROM personal_state');
  corruptor.close();
  assert.throws(() => openLocalStateDb({projectDir: f.projectDir, dataDir: f.dataDir}), /未自动重建/);
});

test('private database cannot be created under the public project or an ancestor of it', t => {
  const f = fixture(t);
  assert.throws(() => openLocalStateDb({projectDir: f.projectDir, dataDir: path.join(f.projectDir, 'private')}), /分开存放/);
  assert.throws(() => openLocalStateDb({projectDir: f.projectDir, dataDir: f.root}), /分开存放/);
});
