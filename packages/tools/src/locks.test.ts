import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, afterEach } from 'vitest';
import { withWorkspaceWrite } from './locks.js';

const root = () => mkdtemp(join(tmpdir(), 'joy-lock-'));
let dir: string;
afterEach(async () => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
const signal = new AbortController().signal;
it('serializes independent processes, times out safely and reclaims an OS lock after abrupt termination', async () => {
  dir = await root();
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import {withWorkspaceWrite} from './dist/locks.js';
   await withWorkspaceWrite(process.argv[1],new AbortController().signal,async()=>{
     console.log("locked");await new Promise(resolve=>setTimeout(resolve,30000));
   });`,
      dir,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const exit = once(child, 'close');
  try {
    const ready = await Promise.race([once(child.stdout, 'data').then(() => true), exit.then(() => false)]);
    expect(ready).toBe(true);
    await expect(withWorkspaceWrite(await realpath(dir), signal, async () => true, 70)).rejects.toMatchObject({
      code: 'lock_timeout',
    });
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  expect(await withWorkspaceWrite(dir, signal, async () => true, 500)).toBe(true);
}, 15000);
it('aborts a waiting writer, releases on error and serializes writers within a process', async () => {
  dir = await root();
  const events: number[] = [];
  let second: Promise<void> | undefined;
  const controller = new AbortController();
  await expect(
    withWorkspaceWrite(dir, signal, async () => {
      events.push(1);
      const cancelled = withWorkspaceWrite(dir, controller.signal, async () => events.push(0));
      setTimeout(() => controller.abort(), 30);
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      second = withWorkspaceWrite(dir, signal, async () => {
        events.push(3);
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      events.push(2);
      throw Error('release');
    }),
  ).rejects.toThrow('release');
  await second;
  expect(events).toEqual([1, 2, 3]);
});
