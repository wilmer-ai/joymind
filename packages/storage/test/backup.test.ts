import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { backupDatabase, restoreDatabase, SqliteRunStore } from '../src/index.js';

let dir: string, file: string;
const id = '8bc1143d-af73-4043-8922-9cd6b3d03b08';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'joy-upgrade-'));
  file = join(dir, 'history.db');
  const db = new Database(file);
  db.exec(readFileSync(new URL('./fixtures/v3.sql', import.meta.url), 'utf8'));
  db.close();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('backs up committed WAL pages before upgrade and replays historical runs in order', async () => {
  const writer = new Database(file);
  writer.pragma('journal_mode=WAL');
  writer.pragma('wal_autocheckpoint=0');
  writer.exec("UPDATE runs SET goal='WAL commit'");
  const store = new SqliteRunStore(file);
  const dest = join(dir, 'copy.db');
  try {
    expect(store.migrationBackup).toBeTruthy();
    expect(restoreDatabase(store.migrationBackup!, dest).version).toBe(3);
    const copy = new SqliteRunStore(dest);
    try {
      expect(await copy.getRun(id)).toMatchObject({ goal: 'WAL commit', permissionMode: 'ask', status: 'completed' });
      expect(await copy.getRun(id)).toEqual(await store.getRun(id));
      const events = await copy.listEvents(id);
      expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(JSON.stringify(events)).toContain('historical answer');
      expect(events).toEqual(await store.listEvents(id));
    } finally {
      await copy.close();
    }
  } finally {
    writer.close();
    await store.close();
  }
  const again = new SqliteRunStore(file);
  expect(again.migrationBackup).toBeUndefined();
  await again.close();
});

it('rolls back the whole upgrade and retains a usable snapshot after a late DDL fault', async () => {
  const db = new Database(file);
  db.exec('CREATE INDEX idx_runs_created ON runs(created_at)');
  db.close();
  expect(() => new SqliteRunStore(file)).toThrow(/rolled back/);
  const folder = join(file + '.backups', readdirSync(file + '.backups')[0]!);
  const dest = join(dir, 'restored.db');
  restoreDatabase(folder, dest);
  for (const path of [file, dest]) {
    const old = new Database(path);
    expect(old.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(3);
    expect(old.prepare("SELECT name FROM sqlite_master WHERE name IN ('owners','idx_runs_workspace_created')").all()).toEqual([]);
    expect(old.prepare('SELECT goal FROM runs').pluck().get()).toBe('legacy task');
    old.exec('DROP INDEX idx_runs_created');
    old.close();
    const retry = new SqliteRunStore(path);
    expect((await retry.getRun(id)).permissionMode).toBe('ask');
    await retry.close();
  }
});

it('migrates v4 managed outputs, validates their bytes and refuses replacement', async () => {
  const store = new SqliteRunStore(file);
  const artifact = await store.saveOutput(id, 'test', '历史记录');
  await store.close();
  const db = new Database(file);
  db.exec(
    'DROP INDEX idx_runs_created; DROP INDEX idx_runs_workspace_created; DROP TABLE tasks; DROP INDEX idx_runs_root; DROP TABLE library; DELETE FROM schema_migrations WHERE version>=5',
  );
  db.close();
  const migrated = new SqliteRunStore(file);
  expect(migrated.readOutput(artifact.id).text).toBe('历史记录');
  const folder = migrated.migrationBackup!;
  await migrated.close();
  const dest = join(dir, 'copy.db');
  expect(restoreDatabase(folder, dest).version).toBe(4);
  const restored = new SqliteRunStore(dest);
  expect(restored.readOutput(artifact.id).artifact).toEqual(artifact);
  await restored.close();
  expect(() => restoreDatabase(folder, dest)).toThrow(/unused/);
  const unused = join(dir, 'unused.db');
  writeFileSync(join(folder, 'history.sqlite.artifacts', artifact.id), '篡改内容');
  expect(() => restoreDatabase(folder, unused)).toThrow(/checksum/);
  const manual = backupDatabase(file);
  writeFileSync(join(manual, 'history.sqlite'), 'broken');
  expect(() => restoreDatabase(manual, unused)).toThrow(/checksum/);
  expect(existsSync(unused)).toBe(false);
  expect(existsSync(unused + '.artifacts')).toBe(false);
});

it.each(['future', 'corrupt', 'disk', 'missing', 'empty'])('leaves original bytes intact on %s', (kind) => {
  const db = new Database(file);
  if (kind === 'future') db.exec("INSERT INTO schema_migrations VALUES(99,'future')");
  if (kind === 'missing') db.exec('DROP TABLE messages');
  db.close();
  if (kind === 'empty') writeFileSync(file, '');
  if (kind === 'corrupt') writeFileSync(file, 'not sqlite');
  if (kind === 'disk') writeFileSync(file + '.backups', 'unavailable');
  const bytes = readFileSync(file);
  expect(() => new SqliteRunStore(file)).toThrow();
  expect(readFileSync(file)).toEqual(bytes);
});

it('upgrades a v5 database, snapshots workspace state and keeps event order', async () => {
  const original = new SqliteRunStore(file);
  const events = await original.listEvents(id);
  await original.close();
  const v5 = new Database(file);
  v5.exec('DROP TABLE tasks; DROP INDEX idx_runs_root; DROP TABLE library; DELETE FROM schema_migrations WHERE version>=6');
  v5.close();
  const upgraded = new SqliteRunStore(file);
  try {
    expect(restoreDatabase(upgraded.migrationBackup!, join(dir, 'old.db')).version).toBe(5);
    expect(upgraded.library('memory', dir)).toEqual([]);
    upgraded.saveLibrary('memory', dir, 'notes', null, 'notes', Date.now() + 10000);
    const dest = join(dir, 'copy.db');
    expect(restoreDatabase(backupDatabase(file), dest).version).toBe(7);
    const restored = new SqliteRunStore(dest);
    try {
      expect(restored.library('memory', dir)).toEqual(upgraded.library('memory', dir));
      expect(await restored.listEvents(id)).toEqual(events);
    } finally {
      await restored.close();
    }
  } finally {
    await upgraded.close();
  }
});

it('migrates an existing v6 workspace into an empty graph projection and retains library entries', async () => {
  const original = new SqliteRunStore(file);
  original.saveLibrary('memory', dir, 'notes', null, 'kept', Date.now() + 60000);
  await original.close();
  const v6 = new Database(file);
  v6.exec('DROP TABLE tasks; DROP INDEX idx_runs_root; DELETE FROM schema_migrations WHERE version=7');
  v6.close();
  const upgraded = new SqliteRunStore(file);
  try {
    expect(restoreDatabase(upgraded.migrationBackup!, join(dir, 'v6.db')).version).toBe(6);
    expect(upgraded.library('memory', dir)).toHaveLength(1);
    expect(upgraded.graph(id)).toBeUndefined();
    expect(upgraded.tree(id).map((r) => r.id)).toEqual([id]);
  } finally {
    await upgraded.close();
  }
});
