import { createHash } from 'node:crypto';
import { mkdirSync, lstatSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { ToolError } from './errors.js';

// A stable location across CLI and Electron instances, independent of JOYMIND_DB.
// Never unlink a lock database: a second opener must see the same inode.
export function privateDirectory() {
  const uid = process.getuid?.();
  const base = process.platform === 'win32' ? (process.env.LOCALAPPDATA ?? tmpdir()) : '/tmp';
  const dir = join(base, '.joymind-resource-' + (uid ?? 'user'));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || (uid !== undefined && (info.uid !== uid || info.mode & 0o077)))
    throw Error('Unsafe resource directory');
  return dir;
}

// A SQLite reserved lock is released by the OS even on a hard process exit.
// No user data or owner row is written. Never block the event loop with a busy timeout.
export async function withResource<T>(
  resource: string,
  signal: AbortSignal,
  operation: () => Promise<T>,
  timeoutMs = 5000,
): Promise<T> {
  signal.throwIfAborted();
  const key = createHash('sha256').update(resource.normalize('NFC').toLowerCase()).digest('hex');
  const db = new Database(join(privateDirectory(), key + '.lock'), { timeout: 0 });
  try {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      signal.throwIfAborted();
      try {
        db.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (!(error instanceof Database.SqliteError) || error.code !== 'SQLITE_BUSY') throw error;
        if (Date.now() >= deadline) throw new ToolError('lock_timeout', 'Workspace write lock timed out', { retryable: true });
        await sleep(20, undefined, { signal });
      }
    }
    signal.throwIfAborted();
    return await operation();
  } finally {
    db.close();
  }
}
export async function withWorkspaceWrite<T>(root: string, signal: AbortSignal, operation: () => Promise<T>, timeoutMs = 5000) {
  return withResource('workspace:' + (await realpath(root)) + ':write', signal, operation, timeoutMs);
}
