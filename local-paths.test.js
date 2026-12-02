import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {builderDataDirectory,builderDataURL,publicDataDirectory,atomicJSON,insideDirectory,PROJECT_DIRECTORY} from './local-paths.js';

test('existing builders keep the repository default while local overrides support paths with spaces and Unicode', () => {
  assert.equal(builderDataDirectory({}), path.join(PROJECT_DIRECTORY,'data'));
  const folder = path.join(os.tmpdir(),'Allen 股票数据');
  const url = builderDataURL({ALLEN_PUBLIC_DATA_DIR:folder});
  assert.equal(url.protocol, 'file:');
  assert.equal(decodeURIComponent(new URL('market.json', url).pathname).endsWith('/Allen 股票数据/market.json'), true);
});

test('a malformed public pointer cannot silently fall back to an old repository batch or escape private batches', t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'allen-paths-'));
  t.after(() => fs.rmSync(dataDir,{recursive:true,force:true}));
  assert.equal(publicDataDirectory({dataDir,env:{}}), path.join(PROJECT_DIRECTORY,'data'));
  const file = path.join(dataDir,'public-current.json');
  atomicJSON(file,{schema:1,batch:'batch-12345678-1234-1234-1234-123456789012'});
  assert.equal(publicDataDirectory({dataDir,env:{}}), path.join(dataDir,'public-batches','batch-12345678-1234-1234-1234-123456789012'));
  atomicJSON(file,{schema:1,batch:'../../backups'});
  assert.throws(() => publicDataDirectory({dataDir,env:{}}), /路径无效/);
  fs.writeFileSync(file,'{broken');
  assert.throws(() => publicDataDirectory({dataDir,env:{}}), /指针损坏/);
  assert.equal(insideDirectory(dataDir,dataDir+'-other'),false);
});
