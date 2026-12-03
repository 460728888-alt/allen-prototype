import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openLocalStateDb, verifyLocalBackup} from '../local-state-db.js';

const CLI = fileURLToPath(new URL('./local-backup.mjs', import.meta.url));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'allen-backup-cli-test-'));
  const dataDir = path.join(root, 'private');
  const db = openLocalStateDb({dataDir});
  db.command({expectedRevision: 0, action: 'addWatch', args: ['600036.SS']});
  const original = db.backup();
  db.command({expectedRevision: 1, action: 'addNote', args: ['600036.SS', '合成：恢复前必须保留的笔记']});
  t.after(() => { db.close(); fs.rmSync(root, {recursive: true, force: true}); });
  return {root, dataDir, db, original};
}

function run(dataDir, ...args) {
  return spawnSync(process.execPath, [CLI, ...args], {env: {...process.env, ALLEN_DATA_DIR: dataDir}, encoding: 'utf8'});
}

function backupHashes(directory) {
  return Object.fromEntries(fs.readdirSync(directory).sort().map(name => [name, createHash('sha256').update(fs.readFileSync(path.join(directory, name))).digest('hex')]));
}

test('CLI preview/list/verify do not change records or create backup files', t => {
  const f = fixture(t);
  const before = f.db.read();
  const hashes = backupHashes(f.db.backupDirectory);
  const preview = run(f.dataDir, 'restore', f.original.path, '--expected-revision', '2');
  assert.equal(preview.status, 0, preview.stderr);
  const result = JSON.parse(preview.stdout);
  assert.equal(result.preview, true);
  assert.equal(result.applied, false);
  assert.equal(result.canApply, true);
  assert.equal(result.current.revision, 2);
  assert.equal(result.backup.counts.notes, 0);
  assert.equal(run(f.dataDir, 'verify', f.original.path).status, 0);
  assert.equal(run(f.dataDir, 'list').status, 0);
  assert.deepEqual(f.db.read(), before);
  assert.deepEqual(backupHashes(f.db.backupDirectory), hashes);
});

test('CLI restore requires an explicit matching revision, backs up current records, and increments revision', t => {
  const f = fixture(t);
  const before = f.db.read();
  const hashes = backupHashes(f.db.backupDirectory);
  const missing = run(f.dataDir, 'restore', f.original.path, '--apply');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /必须指定 --expected-revision/);
  const stale = run(f.dataDir, 'restore', f.original.path, '--expected-revision', '1', '--apply');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /记录版本已变化/);
  assert.deepEqual(f.db.read(), before);
  assert.deepEqual(backupHashes(f.db.backupDirectory), hashes);
  const applied = run(f.dataDir, 'restore', f.original.path, '--expected-revision', '2', '--apply');
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).applied, true);
  assert.equal(f.db.read().revision, 3);
  assert.deepEqual(f.db.read().data, f.original.data);
  const preRestore = fs.readdirSync(f.db.backupDirectory).find(name => name.startsWith('restore-'));
  assert.ok(preRestore);
  assert.deepEqual(verifyLocalBackup(path.join(f.db.backupDirectory, preRestore)).data, before.data);
});

test('CLI rejects a corrupted backup without touching the current database', t => {
  const f = fixture(t);
  const corrupted = JSON.parse(fs.readFileSync(f.original.path, 'utf8'));
  corrupted.data.watchlist.push('000001.SZ');
  const file = path.join(f.root, 'tampered.json');
  fs.writeFileSync(file, JSON.stringify(corrupted));
  const before = f.db.read();
  const hashes = backupHashes(f.db.backupDirectory);
  for (const args of [['verify', file], ['restore', file], ['restore', file, '--expected-revision', '2', '--apply']]) {
    const result = run(f.dataDir, ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /校验值/);
  }
  assert.deepEqual(f.db.read(), before);
  assert.deepEqual(backupHashes(f.db.backupDirectory), hashes);
});

test('CLI create or restore never initializes a missing database and refuses corrupted current state', t => {
  const f = fixture(t);
  const missing = path.join(f.root, 'never-created');
  for (const args of [['create'], ['restore', f.original.path], ['restore', f.original.path, '--expected-revision', '0', '--apply']]) {
    const result = run(missing, ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /未创建空数据库/);
    assert.equal(fs.existsSync(missing), false);
  }
  const database = new DatabaseSync(f.db.databaseFile);
  database.prepare('UPDATE personal_state SET payload = ? WHERE id = 1').run('{invalid');
  database.close();
  const hashes = backupHashes(f.db.backupDirectory);
  const refused = run(f.dataDir, 'restore', f.original.path, '--expected-revision', '2', '--apply');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /JSON/);
  assert.deepEqual(backupHashes(f.db.backupDirectory), hashes);
});

test('CLI create produces a verifiable manual backup of the current revision', t => {
  const f = fixture(t);
  const result = run(f.dataDir, 'create');
  assert.equal(result.status, 0, result.stderr);
  const description = JSON.parse(result.stdout);
  assert.equal(description.command, 'create');
  assert.equal(description.verified, true);
  assert.equal(description.kind, 'manual');
  assert.equal(description.revision, 2);
  assert.deepEqual(verifyLocalBackup(description.file).data, f.db.read().data);
});
