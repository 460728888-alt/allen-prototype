import {createHash, randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createPersonalStore} from './allen-prototype/allen-prototype-main/personal-store.js';

export const clientPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function validatePersonal(payload) {
  const validator = createPersonalStore({storage:{getItem:()=>null,setItem(){}}});
  validator.importJSON(payload);
  return JSON.parse(payload).updatedAt ?? null;
}

export function openPersonalArchive(directory) {
  const exports = join(directory,'browser-exports');
  mkdirSync(exports,{recursive:true});
  const db = new DatabaseSync(join(directory,'personal.sqlite3'));
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version !== 0 && version !== 1) { db.close(); throw Error('Unknown personal archive schema'); }
  if (!version) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS revisions (
      id INTEGER PRIMARY KEY, client TEXT NOT NULL, digest TEXT NOT NULL,
      saved_at TEXT NOT NULL, updated_at TEXT, payload TEXT NOT NULL,
      UNIQUE(client,digest), UNIQUE(client,id)
    );
    CREATE TABLE IF NOT EXISTS heads (
      client TEXT PRIMARY KEY, revision INTEGER NOT NULL,
      FOREIGN KEY(client,revision) REFERENCES revisions(client,id)
    );
    PRAGMA user_version=1;
    COMMIT;
  `);
  const head = db.prepare('SELECT r.* FROM heads h JOIN revisions r ON h.revision=r.id AND h.client=r.client WHERE h.client=?');
  const history = db.prepare('SELECT id, saved_at AS savedAt, updated_at AS updatedAt FROM revisions WHERE client=? AND id<? ORDER BY id DESC LIMIT 25');
  const revision = db.prepare('SELECT payload FROM revisions WHERE client=? AND id=?');
  const insert = db.prepare('INSERT OR IGNORE INTO revisions(client,digest,saved_at,updated_at,payload) VALUES(?,?,?,?,?)');
  const find = db.prepare('SELECT id FROM revisions WHERE client=? AND digest=?');
  const promote = db.prepare('INSERT INTO heads(client,revision) VALUES(?,?) ON CONFLICT(client) DO UPDATE SET revision=excluded.revision');
  function save(client,payload,updatedAt) {
    if (!clientPattern.test(client)) throw Error('Invalid backup client');
    const digest = createHash('sha256').update(payload).digest('hex');
    db.exec('BEGIN IMMEDIATE');
    let accepted;
    try {
      const current = head.get(client);
      insert.run(client,digest,new Date().toISOString(),updatedAt,payload);
      const id = find.get(client,digest).id;
      accepted = !current || digest === current.digest ||
        (updatedAt && (!current.updated_at || Date.parse(updatedAt) > Date.parse(current.updated_at)));
      if (accepted && current?.id !== id) promote.run(client,id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return Boolean(accepted);
  }
  function project(client,payload) {
    const target = join(exports,client + '.json');
    const temp = target + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp,payload,{flag:'wx',flush:true});
      renameSync(temp,target);
    } finally { rmSync(temp,{force:true}); }
  }
  let unreadable = 0;
  try {
    for (const name of readdirSync(exports)) {
      const client = name.replace(/\.json$/,'');
      if (!name.endsWith('.json') || !clientPattern.test(client)) continue;
      const payload = readFileSync(join(exports,name),'utf8');
      let stamp;
      try { stamp = validatePersonal(payload); } catch { unreadable++; continue; }
      if (!save(client,payload,stamp)) project(client,head.get(client).payload);
    }
    for (const {client} of db.prepare('SELECT client FROM heads').all()) {
      if (clientPattern.test(client) && !existsSync(join(exports,client+'.json'))) project(client,head.get(client).payload);
    }
  } catch (error) { db.close(); throw error; }
  return {
    unreadable, close:()=>db.close(),
    save(client,payload,updatedAt) {
      const accepted = save(client,payload,updatedAt);
      if (accepted) project(client,payload);
      return accepted;
    },
    list(client,before) { return {revisions:history.all(client,before), current:head.get(client)?.id ?? null}; },
    download(client,id) { return revision.get(client,id)?.payload ?? null; },
  };
}
