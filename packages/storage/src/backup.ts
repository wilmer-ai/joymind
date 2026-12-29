import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, linkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';

export const schemaVersion = 7;
const checksum = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const fileOptions = { mode: 0o600, flag: 'wx', flush: true };

// This check must run before any DDL or change of journal mode.
export function inspectDatabase(db: Database.Database): number {
  const tables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((row) => row.name),
  );
  if (!tables.size) {
    if (db.pragma('schema_version', { simple: true }) !== 0 || db.pragma('user_version', { simple: true }) !== 0)
      throw new Error('Unrecognized database');
    return 0;
  }
  if (!tables.has('schema_migrations')) throw new Error('Unrecognized database. Original retained.');
  const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map(
    (row) => row.version,
  );
  if (versions.some((v) => v > schemaVersion)) throw new Error('Newer database schema. Open with the newer Joymind version.');
  if (!versions.length || versions.some((v, i) => v !== i + 1)) throw new Error('Incomplete migration history');
  const version = versions.length;
  const required = ['runs', 'run_events', 'workspaces', 'sessions', 'messages', 'tool_calls', 'approvals', 'artifacts', 'commands'];
  if (version >= 7) required.push('tasks');
  if (version >= 6) required.push('library');
  if (version >= 4) required.push('owners', 'inbox');
  if (required.some((name) => !tables.has(name))) throw new Error('Incomplete database schema');
  db.prepare(
    'SELECT id,status,version,usage_json,budget_json' + (version >= 3 ? ',permission_mode' : '') + ' FROM runs LIMIT 0',
  ).all();
  if (version >= 7) db.prepare('SELECT root_id,id,status,body FROM tasks LIMIT 0').all();
  if (version >= 6) db.prepare('SELECT category,scope,id,revision,content,expires FROM library LIMIT 0').all();
  if (db.pragma('quick_check', { simple: true }) !== 'ok' || (db.pragma('foreign_key_check') as unknown[]).length)
    throw new Error('Database integrity check failed');
  return version;
}

function copyManaged(db: Database.Database, source: string, target: string) {
  const rows = db.prepare("SELECT id,path,size,checksum FROM artifacts WHERE path LIKE 'managed/%' ORDER BY id").all() as {
    id: string;
    path: string;
    size: number;
    checksum: string;
  }[];
  if (!rows.length) return;
  if (!lstatSync(source).isDirectory()) throw new Error('Invalid artifact directory');
  mkdirSync(target, { mode: 0o700 });
  for (const row of rows) {
    if (!/^[0-9a-f-]{36}$/.test(row.id) || row.path !== 'managed/' + row.id) throw new Error('Invalid artifact reference');
    const path = join(source, row.id);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size !== row.size || stat.size > 1048576) throw new Error('Invalid backup artifact');
    const data = readFileSync(path);
    if (checksum(data) !== row.checksum) throw new Error('Artifact checksum mismatch');
    writeFileSync(join(target, row.id), data, fileOptions);
  }
}

// The caller holds BEGIN IMMEDIATE so the database image includes committed WAL
// pages and a cooperating writer cannot remove a referenced artifact mid-copy.
export function snapshot(db: Database.Database, filename: string, version: number) {
  const root = resolve(filename) + '.backups';
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error('Unsafe backup directory');
  const staging = mkdtempSync(join(root, '.pending-'));
  try {
    const bytes = db.serialize();
    writeFileSync(join(staging, 'history.sqlite'), bytes, fileOptions);
    copyManaged(db, resolve(filename) + '.artifacts', join(staging, 'history.sqlite.artifacts'));
    const manifest = { format: 1, version, createdAt: new Date().toISOString(), sha256: checksum(bytes) };
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', fileOptions);
    const target = join(root, `v${version}-${Date.now()}-${randomUUID()}`);
    renameSync(staging, target);
    return target;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export function backupDatabase(filename: string) {
  const db = new Database(filename, { fileMustExist: true });
  try {
    return db
      .transaction(() => {
        const version = inspectDatabase(db);
        if (!version) throw new Error('Empty database');
        return snapshot(db, filename, version);
      })
      .immediate();
  } finally {
    db.close();
  }
}

// Restore to a NEW database. No replacement of a live database or its sidecars.
export function restoreDatabase(folder: string, destination: string) {
  const target = resolve(destination);
  if (['', '-wal', '-shm', '-journal', '.artifacts'].some((s) => existsSync(target + s)))
    throw new Error('Restore target must be unused');
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as {
    format: number;
    version: number;
    sha256: string;
  };
  const path = join(folder, 'history.sqlite');
  if (!lstatSync(path).isFile()) throw new Error('Invalid backup file');
  const data = readFileSync(path);
  if (manifest.format !== 1 || checksum(data) !== manifest.sha256) throw new Error('Invalid backup checksum or format');
  mkdirSync(dirname(target), { recursive: true });
  const stage = mkdtempSync(join(dirname(target), '.joymind-restore-'));
  const temp = join(stage, 'copy.sqlite');
  try {
    writeFileSync(temp, data, fileOptions);
    const db = new Database(temp, { readonly: true });
    try {
      const version = inspectDatabase(db);
      if (!version || version !== manifest.version) throw new Error('Backup version mismatch');
      copyManaged(db, path + '.artifacts', temp + '.artifacts');
    } finally {
      db.close();
    }
    const hasOutputs = existsSync(temp + '.artifacts');
    if (hasOutputs) renameSync(temp + '.artifacts', target + '.artifacts');
    try {
      linkSync(temp, target);
    } catch (error) {
      if (hasOutputs) renameSync(target + '.artifacts', temp + '.artifacts');
      throw error;
    }
    return { path: target, version: manifest.version };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
