import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const PROJECT_DIRECTORY = fileURLToPath(new URL('.', import.meta.url));

export function localDataDirectory(env = process.env) {
  if (env.ALLEN_DATA_DIR?.trim()) return path.resolve(env.ALLEN_DATA_DIR);
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, 'AllenStockWorkstation');
  }
  return path.join(os.homedir(), '.local', 'share', 'allen-stock-workstation');
}

export function insideDirectory(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

// Public snapshots and private records have different roots. A malformed pointer
// is an error, never a reason to silently show an older, apparently current batch.
export function publicDataDirectory({dataDir = localDataDirectory(), projectDir = PROJECT_DIRECTORY, env = process.env} = {}) {
  if (env.ALLEN_PUBLIC_DATA_DIR?.trim()) return path.resolve(env.ALLEN_PUBLIC_DATA_DIR);
  let pointer;
  try { pointer = JSON.parse(fs.readFileSync(path.join(dataDir, 'public-current.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return path.join(projectDir, 'data');
    throw new Error('本地行情批次指针损坏，请保留文件并检查备份。', {cause:error});
  }
  if (pointer?.schema !== 1 || !/^batch-[a-f0-9-]{36}$/.test(pointer.batch ?? '')) {
    throw new Error('本地行情批次路径无效。');
  }
  return path.join(dataDir, 'public-batches', pointer.batch);
}

// Existing public builders keep their original default for GitHub Actions.
export function builderDataDirectory(env = process.env) {
  return env.ALLEN_PUBLIC_DATA_DIR?.trim() ? path.resolve(env.ALLEN_PUBLIC_DATA_DIR) : path.join(PROJECT_DIRECTORY, 'data');
}

export function builderDataURL(env = process.env) {
  return pathToFileURL(builderDataDirectory(env) + path.sep);
}

export function atomicJSON(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const temporary = file + '.tmp-' + process.pid + '-' + Math.random().toString(16).slice(2);
  try {
    fs.writeFileSync(temporary, JSON.stringify(value) + '\n', {flag:'wx', mode:0o600});
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, {force:true}); }
}
