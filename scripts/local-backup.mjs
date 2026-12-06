import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createPersonalStore} from '../personal-store.js';
import {localDataDirectory} from '../local-paths.js';
import {openLocalStateDb, verifyLocalBackup} from '../local-state-db.js';

const USAGE = `Allen 本地个人记录备份（Node.js 24+）

node scripts/local-backup.mjs list
node scripts/local-backup.mjs create
node scripts/local-backup.mjs verify <备份文件>
node scripts/local-backup.mjs restore <备份文件>
node scripts/local-backup.mjs restore <备份文件> --expected-revision <当前版本> --apply

restore 默认只校验和预览，不改动记录；--apply 必须同时指定当前版本。
私人目录遵循 ALLEN_DATA_DIR。只处理个人记录，行情和个人跟踪文件不在此备份内。`;

function parseArguments(args) {
  const [command = 'list', ...rest] = args;
  if (['help', '--help', '-h'].includes(command)) return {command: 'help'};
  if (!['list', 'create', 'verify', 'restore'].includes(command)) throw Error('未知命令。使用 --help 查看用法。');
  if (['list', 'create'].includes(command)) {
    if (rest.length) throw Error(`${command} 不接受额外参数。`);
    return {command};
  }
  const [file, ...flags] = rest;
  if (!file || file.startsWith('--')) throw Error('请提供需要校验或恢复的备份文件。');
  const result = {command, file: path.resolve(file), apply: false};
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (command === 'restore' && flag === '--apply' && !result.apply) result.apply = true;
    else if (command === 'restore' && flag === '--expected-revision' && result.expectedRevision === undefined) {
      const value = flags[++index];
      if (!/^(0|[1-9]\d*)$/.test(value || '') || !Number.isSafeInteger(Number(value))) throw Error('当前版本必须是非负安全整数。');
      result.expectedRevision = Number(value);
    } else throw Error(`不支持或重复的参数：${flag}`);
  }
  if (result.apply && result.expectedRevision === undefined) throw Error('实际恢复必须指定 --expected-revision；请先运行不带 --apply 的预览。');
  return result;
}

function recordCounts(data) {
  return Object.fromEntries(['watchlist', 'research', 'notes', 'portfolio'].map(key => [key, data[key].length]));
}

function databaseFileIn(dataDir) {
  const file = path.join(dataDir, 'personal.sqlite');
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (failure) {
    if (failure.code === 'ENOENT') throw Error('当前私人目录没有个人数据库；已停止，未创建空数据库。请核对 ALLEN_DATA_DIR。');
    throw failure;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0) throw Error('当前个人数据库不是有效普通文件，未创建或替换数据库。');
  return file;
}

// Preview and inspection must not call openLocalStateDb: that function intentionally
// initializes a new installation and makes the day's first backup.
function readCurrentState(dataDir) {
  const database = new DatabaseSync(databaseFileIn(dataDir), {readOnly: true});
  try {
    const version = database.prepare('PRAGMA user_version').get().user_version;
    const integrity = database.prepare('PRAGMA integrity_check').all();
    if (version !== 1 || integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw Error('当前个人数据库未通过完整性检查；请保留原文件，不会自动重建。');
    const row = database.prepare('SELECT revision, payload FROM personal_state WHERE id = 1').get();
    if (!row || !Number.isSafeInteger(row.revision) || row.revision < 0 || typeof row.payload !== 'string') throw Error('当前个人数据库缺少有效记录版本；未创建空数据库。');
    const storage = {
      getItem: key => key === 'allen.personal.v1' ? row.payload : null,
      setItem() { throw Error('预览不能修改个人记录。'); }
    };
    const data = createPersonalStore({storage}).read();
    return {revision: row.revision, counts: recordCounts(data)};
  } finally { database.close(); }
}

function describeBackup(file, backup) {
  return {file, verified: true, createdAt: backup.createdAt, revision: backup.revision, kind: backup.kind, counts: recordCounts(backup.data)};
}

function listBackups(dataDir) {
  const directory = path.join(dataDir, 'backups');
  let stat;
  try { stat = fs.lstatSync(directory); }
  catch (failure) {
    if (failure.code === 'ENOENT') return {command: 'list', directory, backups: [], message: '该目录尚无个人记录备份；没有创建数据库。'};
    throw failure;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('备份目录不是有效普通目录。');
  const backups = fs.readdirSync(directory).filter(name => /^(daily|change|manual|restore)-.*\.json$/.test(name)).map(name => {
    const file = path.join(directory, name);
    try { return describeBackup(file, verifyLocalBackup(file)); }
    catch (failure) { return {file, verified: false, error: failure.message}; }
  }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || a.file.localeCompare(b.file));
  return {command: 'list', directory, backups, invalidCount: backups.filter(item => !item.verified).length};
}

export function runLocalBackup(args = [], {env = process.env} = {}) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('本地备份工具需要 Node.js 24 或更新版本。');
  const options = parseArguments(args);
  if (options.command === 'help') return {command: 'help', usage: USAGE};
  const dataDir = localDataDirectory(env);
  if (options.command === 'list') return listBackups(dataDir);
  if (options.command === 'create') {
    readCurrentState(dataDir);
    const database = openLocalStateDb({dataDir});
    try {
      const backup = database.backup();
      return {command: 'create', ...describeBackup(backup.path, backup)};
    } finally { database.close(); }
  }
  const backup = verifyLocalBackup(options.file);
  const description = describeBackup(options.file, backup);
  if (options.command === 'verify') return {command: 'verify', ...description};
  const current = readCurrentState(dataDir);
  if (!options.apply) return {
    command: 'restore', preview: true, applied: false, backup: description, current,
    expectedRevision: options.expectedRevision ?? null,
    canApply: options.expectedRevision === current.revision,
    message: `校验通过，尚未修改记录。实际恢复需 --expected-revision ${current.revision} --apply；恢复前会另存当前记录备份。`
  };
  if (options.expectedRevision !== current.revision) throw Error(`记录版本已变化：当前 ${current.revision}，指定 ${options.expectedRevision}；未恢复，请重新预览。`);
  const database = openLocalStateDb({dataDir});
  try {
    // The database checks the revision again inside BEGIN IMMEDIATE. A write in
    // another process between preview and this call therefore cannot be lost.
    const restored = database.restoreBackup(options.file, {expectedRevision: options.expectedRevision});
    return {
      command: 'restore', preview: false, applied: true, backup: description,
      current: {revision: restored.revision, counts: recordCounts(restored.data)},
      message: '个人记录已恢复，恢复前状态已另存备份。请运行 npm run local:followup 更新个人跟踪结果。'
    };
  } finally { database.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = runLocalBackup(process.argv.slice(2));
    console.log(result.command === 'help' ? result.usage : JSON.stringify(result, null, 2));
  } catch (failure) {
    console.error(`本地备份操作失败：${failure.message}`);
    process.exitCode = 1;
  }
}
