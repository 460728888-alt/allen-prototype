import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {createPersonalStore} from './personal-store.js';
import {localDataDirectory} from './local-paths.js';

const PROJECT_DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE_KEY = 'allen.personal.v1';
const MAX_BACKUP_BYTES = 9 * 1024 * 1024;
const ACTIONS = new Set(['addWatch', 'removeWatch', 'addResearch', 'appendEvent', 'addNote', 'setHolding', 'removeHolding', 'importJSON', 'reconcile']);
const BACKUP_NAME = /^(daily-\d{4}-\d{2}-\d{2}|(?:change|manual|restore)-\d+-[0-9T-Z-]+-[a-f0-9-]+)\.json$/;
const fail = (message) => { throw new Error(message); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export class LocalStateError extends Error {
  constructor(message, {statusCode = 400, code = 'invalid_command', snapshot} = {}) {
    super(message);
    this.name = 'LocalStateError';
    this.statusCode = statusCode;
    this.code = code;
    this.snapshot = snapshot;
  }
}

function within(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function rejectSymlink(file) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) fail('私人数据文件或备份目录不能使用符号链接。');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function privateDirectory(directory, projectDir) {
  const requested = path.resolve(directory);
  const project = fs.realpathSync(projectDir);
  if (within(project, requested) || within(requested, project)) fail('私人数据目录必须与项目和公开网页目录分开存放。');
  fs.mkdirSync(requested, {recursive: true, mode: 0o700});
  const real = fs.realpathSync(requested);
  if (within(project, real) || within(real, project)) fail('私人数据目录不能通过符号链接指向公开网页目录。');
  if (process.platform !== 'win32') fs.chmodSync(real, 0o700);
  return real;
}

function storeFor(raw, {now, uuid} = {}) {
  let value = raw;
  const storage = {
    getItem(key) { return key === STATE_KEY ? value : null; },
    setItem(key, next) {
      if (key !== STATE_KEY) fail('未知个人记录存储键。');
      value = next;
    }
  };
  const store = createPersonalStore({storage, now, uuid});
  return {store, raw: () => value};
}

function checkedRaw(raw) {
  return storeFor(raw).store.exportJSON();
}

function timestamp(now) {
  const result = now();
  const date = result instanceof Date ? result : new Date(result);
  if (!Number.isFinite(date.getTime())) fail('备份时间无效。');
  return date.toISOString();
}

function dayInShanghai(iso) {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(new Date(iso));
  const part = key => parts.find(item => item.type === key).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function verifyLocalBackup(file) {
  rejectSymlink(file);
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BACKUP_BYTES) fail('备份不是普通文件或超过大小限制。');
  const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!envelope || Array.isArray(envelope) || envelope.format !== 'allen-local-state-backup' || envelope.version !== 1) fail('备份格式不受支持。');
  if (!Number.isSafeInteger(envelope.revision) || envelope.revision < 0 || !Number.isFinite(Date.parse(envelope.createdAt))) fail('备份版本或时间无效。');
  if (!['daily', 'change', 'manual', 'restore'].includes(envelope.kind)) fail('备份类型无效。');
  const data = JSON.parse(checkedRaw(JSON.stringify(envelope.data)));
  if (envelope.sha256 !== digest({revision: envelope.revision, data})) fail('备份校验值不一致，已拒绝恢复。');
  return {createdAt: envelope.createdAt, revision: envelope.revision, kind: envelope.kind, data};
}

export function openLocalStateDb({
  dataDir = localDataDirectory(), projectDir = PROJECT_DIR,
  now = () => new Date().toISOString(), uuid = randomUUID,
  retention = {daily: 14, change: 20, manual: 10, restore: 10}
} = {}) {
  if (Number(process.versions.node.split('.')[0]) < 24) fail('本地工作站需要 Node.js 24 或更新版本。');
  const directory = privateDirectory(dataDir, projectDir);
  const databaseFile = path.join(directory, 'personal.sqlite');
  const existed = fs.existsSync(databaseFile);
  const backupDirectory = path.join(directory, 'backups');
  for (const file of [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`, backupDirectory]) rejectSymlink(file);
  fs.mkdirSync(backupDirectory, {recursive: true, mode: 0o700});
  if (process.platform !== 'win32') fs.chmodSync(backupDirectory, 0o700);
  const limits = Object.fromEntries(['daily', 'change', 'manual', 'restore'].map(kind => [kind, Math.max(1, Number.isInteger(retention[kind]) ? retention[kind] : (kind === 'change' ? 20 : 14))]));
  let db;
  let closed = false;
  let lastBackup = null;

  function readRaw() {
    const row = db.prepare('SELECT revision, payload FROM personal_state WHERE id = 1').get();
    if (!row || !Number.isSafeInteger(row.revision) || row.revision < 0 || typeof row.payload !== 'string') fail('个人数据库记录损坏，已停止写入，请从已验证备份恢复。');
    const raw = checkedRaw(row.payload);
    return {revision: row.revision, raw, data: JSON.parse(raw)};
  }

  function read() {
    const {revision, data} = readRaw();
    return {revision, data};
  }

  function backupFiles() {
    rejectSymlink(backupDirectory);
    return fs.readdirSync(backupDirectory).filter(name => BACKUP_NAME.test(name)).map(name => {
      const file = path.join(backupDirectory, name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile()) fail('备份目录含不安全的同名文件。');
      return {name, file, modifiedAt: stat.mtimeMs};
    });
  }

  function prune(kind) {
    const revision = item => Number(item.name.split('-')[1]) || 0;
    const files = backupFiles().filter(item => item.name.startsWith(`${kind}-`)).sort((a, b) => b.modifiedAt - a.modifiedAt || revision(b) - revision(a) || b.name.localeCompare(a.name));
    for (const item of files.slice(limits[kind])) fs.unlinkSync(item.file);
  }

  function writeBackup(kind, snapshot = read()) {
    if (!['daily', 'change', 'manual', 'restore'].includes(kind)) fail('未知备份类型。');
    const createdAt = timestamp(now);
    const day = dayInShanghai(createdAt);
    const name = kind === 'daily' ? `daily-${day}.json` : `${kind}-${snapshot.revision}-${createdAt.replace(/[:.]/g, '-')}-${randomUUID()}.json`;
    const target = path.join(backupDirectory, name);
    rejectSymlink(backupDirectory);
    rejectSymlink(target);
    if (kind === 'daily' && fs.existsSync(target)) {
      const checked = verifyLocalBackup(target);
      return {...checked, path: target};
    }
    const data = JSON.parse(checkedRaw(JSON.stringify(snapshot.data)));
    const payload = {format: 'allen-local-state-backup', version: 1, kind, createdAt, revision: snapshot.revision, data, sha256: digest({revision: snapshot.revision, data})};
    const temporary = path.join(backupDirectory, `.${name}.${randomUUID()}.tmp`);
    let fd;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(payload));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      verifyLocalBackup(temporary);
      fs.renameSync(temporary, target);
      if (process.platform !== 'win32') {
        const directoryHandle = fs.openSync(backupDirectory, 'r');
        try { fs.fsyncSync(directoryHandle); } finally { fs.closeSync(directoryHandle); }
      }
      const verified = verifyLocalBackup(target);
      lastBackup = {latestAt: verified.createdAt, latestKind: verified.kind};
      prune(kind);
      return {...verified, path: target};
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }

  function backupIfDue() { return transaction(() => writeBackup('daily')); }

  function backupStatus() {
    const files = backupFiles().sort((a, b) => b.modifiedAt - a.modifiedAt || b.name.localeCompare(a.name));
    if (files.length) {
      const latest = verifyLocalBackup(files[0].file);
      lastBackup = {latestAt: latest.createdAt, latestKind: latest.kind};
    }
    return {...(lastBackup || {latestAt: null, latestKind: null}), count: files.length};
  }

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* The original error is more useful. */ }
      throw error;
    }
  }

  function checkRevision(expectedRevision, snapshot) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new LocalStateError('缺少有效的记录版本，请重新读取记录。');
    if (expectedRevision !== snapshot.revision) throw new LocalStateError('记录已在另一个窗口更新，请重新读取后再操作。', {statusCode: 409, code: 'revision_conflict', snapshot: {revision: snapshot.revision, data: snapshot.data}});
  }

  function command({expectedRevision, action, args = []} = {}) {
    if (!ACTIONS.has(action) || !Array.isArray(args)) throw new LocalStateError('不支持的个人记录操作。');
    return transaction(() => {
      const current = readRaw();
      checkRevision(expectedRevision, current);
      const memory = storeFor(current.raw, {now: () => timestamp(now), uuid});
      let result;
      try { result = memory.store[action](...args); }
      catch (error) { throw new LocalStateError(error.message); }
      const next = memory.store.exportJSON();
      if (next === current.raw) return {revision: current.revision, data: current.data, result};
      if (current.revision >= Number.MAX_SAFE_INTEGER) fail('记录版本已超过安全范围。');
      writeBackup('daily', current);
      writeBackup('change', current);
      const revision = current.revision + 1;
      db.prepare('UPDATE personal_state SET revision = ?, payload = ? WHERE id = 1').run(revision, next);
      return {revision, data: JSON.parse(next), result};
    });
  }

  function restoreBackup(file, {expectedRevision} = {}) {
    const backup = verifyLocalBackup(file);
    return transaction(() => {
      const current = readRaw();
      checkRevision(expectedRevision, current);
      if (current.revision >= Number.MAX_SAFE_INTEGER) fail('记录版本已超过安全范围。');
      writeBackup('restore', current);
      const revision = current.revision + 1;
      db.prepare('UPDATE personal_state SET revision = ?, payload = ? WHERE id = 1').run(revision, checkedRaw(JSON.stringify(backup.data)));
      return read();
    });
  }

  try {
    db = new DatabaseSync(databaseFile);
    if (process.platform !== 'win32') fs.chmodSync(databaseFile, 0o600);
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > 1) fail('个人数据库来自更新版本，请先更新程序。');
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') fail('个人数据库完整性检查失败，未自动清空。');
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'personal_state'").get();
    if (existed && (version !== 1 || !table || !db.prepare('SELECT 1 FROM personal_state WHERE id = 1').get())) fail('已有个人数据库缺少必要记录，已停止启动，未自动重建或清空。');
    db.exec('CREATE TABLE IF NOT EXISTS personal_state (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL CHECK (revision >= 0), payload TEXT NOT NULL); PRAGMA user_version = 1;');
    if (!db.prepare('SELECT 1 FROM personal_state WHERE id = 1').get()) {
      db.prepare('INSERT INTO personal_state (id, revision, payload) VALUES (1, 0, ?)').run(checkedRaw(null));
    }
    read();
    backupIfDue();
  } catch (error) {
    try { db?.close(); } catch { /* Keep the startup error. */ }
    throw error;
  }

  return {
    dataDir: directory, databaseFile, backupDirectory, read, command,
    backup: (kind = 'manual') => writeBackup(kind), backupIfDue, backupStatus,
    verifyBackup: verifyLocalBackup, restoreBackup,
    close() { if (!closed) { db.close(); closed = true; } }
  };
}
