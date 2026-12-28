import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { defaultAgent } from '@joymind/core';
import { createJoymindRuntime } from '@joymind/runtime';

test('Desktop reads the same SQLite run history used by the shared runtime and CLI', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'joymind-shared-store-'));
  const dbPath = join(directory, 'joymind.db');
  const seed = await createJoymindRuntime({
    dbPath,
    recover: false,
    scriptedResponses: [
      [
        { type: 'text_delta', text: 'seed complete' },
        { type: 'done', reason: 'stop' },
      ],
    ],
  });
  try {
    const run = await seed.runtime.start({
      workspacePath: directory,
      goal: 'Shared SQLite history seed',
      agent: structuredClone(defaultAgent),
    });
    for await (const event of seed.runtime.events(run.id)) if (event.type === 'run.completed') break;
  } finally {
    await seed.close();
  }
  const application = await electron.launch({
    ...(process.env.JOYMIND_EXECUTABLE
      ? { executablePath: process.env.JOYMIND_EXECUTABLE, args: [] }
      : { args: [resolve('../../packages/desktop')] }),
    env: { ...process.env, JOYMIND_DB: dbPath, JOYMIND_USER_DATA: join(directory, 'user-data') },
  });
  try {
    const window = await application.firstWindow();
    await expect(window.getByRole('button', { name: /Shared SQLite history seed/ })).toBeVisible();
    await window.getByRole('button', { name: /Shared SQLite history seed/ }).click();
    await expect(window.getByText('seed complete', { exact: true })).toBeVisible();
  } finally {
    await application.close();
  }
});

test('desktop leaves a live CLI owner alone and stops it within 500ms', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joy-owner-'));
  const script = join(dir, 'slow.json');
  await writeFile(
    script,
    JSON.stringify([
      [
        { type: 'delay', delayMs: 25000 },
        { type: 'text_delta', text: 'too late' },
      ],
    ]),
  );
  const dbPath = join(dir, 'test.db');
  const cli = spawn(
    process.execPath,
    [resolve('../cli/dist/index.js'), '--json', '--db', dbPath, 'run', 'Live owner', '--workspace', dir],
    { env: { ...process.env, JOYMIND_SCRIPT: script } },
  );
  const done = new Promise<number | null>((resolve) => cli.once('exit', resolve));
  let output = '';
  cli.stdout.on('data', (b: Buffer) => {
    output += b.toString();
  });
  try {
    await expect.poll(() => output).toContain('run.started');
    const app = await electron.launch({
      ...(process.env.JOYMIND_EXECUTABLE
        ? { executablePath: process.env.JOYMIND_EXECUTABLE, args: [] }
        : { args: [resolve('../desktop')] }),
      env: { ...process.env, JOYMIND_DB: dbPath, JOYMIND_USER_DATA: join(dir, 'data') },
    });
    try {
      const win = await app.firstWindow();
      await win.getByRole('button', { name: /Live owner/ }).click();
      const cancel = win.getByRole('button', { name: /^(取消|Cancel|取消任务)$/ }).first();
      await expect(cancel).toBeVisible();
      const start = Date.now();
      await cancel.click();
      await expect.poll(() => output, { intervals: [10, 20, 30] }).toContain('run.cancelled');
      expect(Date.now() - start).toBeLessThan(500);
      expect(await done).toBe(2);
      expect(output).not.toContain('too late');
      expect(output).toContain('run.stopped');
    } finally {
      await app.close();
    }
  } finally {
    if (cli.exitCode === null) cli.kill();
  }
});

test('only one runtime claims a CLI task after abrupt process death', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joy-dead-'));
  const script = join(dir, 'slow.json');
  await writeFile(script, JSON.stringify([[{ type: 'delay', delayMs: 25000 }]]));
  const dbPath = join(dir, 'test.db');
  const cli = spawn(
    process.execPath,
    [resolve('../cli/dist/index.js'), '--json', '--db', dbPath, 'run', 'Crash owner', '--workspace', dir],
    { env: { ...process.env, JOYMIND_SCRIPT: script } },
  );
  const closed = new Promise((resolve) => cli.once('exit', resolve));
  let output = '';
  cli.stdout.on('data', (b: Buffer) => {
    output += b.toString();
  });
  try {
    await expect.poll(() => output).toContain('model.requested');
  } finally {
    cli.kill('SIGKILL');
    await closed;
  }
  const a = await createJoymindRuntime({ dbPath });
  const b = await createJoymindRuntime({ dbPath });
  try {
    const recovered = (await Promise.all([a.runtime.recoverInterrupted(), b.runtime.recoverInterrupted()])).flat();
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.status).toBe('interrupted');
  } finally {
    await a.close();
    await b.close();
  }
});
