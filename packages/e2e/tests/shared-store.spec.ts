import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { electron, cliEntry } from './entry.js';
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
  const cli = spawn(process.execPath, [cliEntry, '--json', '--db', dbPath, 'run', 'Live owner', '--workspace', dir], {
    env: { ...process.env, JOYMIND_SCRIPT: script },
  });
  const done = new Promise<number | null>((resolve) => cli.once('exit', resolve));
  let output = '';
  let cancelledAt: number | undefined;
  cli.stdout.on('data', (b: Buffer) => {
    output += b.toString();
    if (cancelledAt === undefined && output.includes('"type":"run.cancelled"')) cancelledAt = Date.now();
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
      // Playwright waits for stable animation frames before dispatching a real click.
      // Start at the input event, and stop at the CLI stream rather than the next poll.
      await win.evaluate(() => {
        window.addEventListener('click', (event) => {
          performance.mark('cancel-click', { startTime: event.timeStamp });
          const observer = new MutationObserver(() => {
            const header = document.querySelector<HTMLElement>('.run-header');
            if (header && /正在取消|Cancelling|已取消|Cancelled/.test(header.innerText)) {
              performance.mark('cancel-visible');
              observer.disconnect();
            }
          });
          observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        }, {
          capture: true,
          once: true,
        });
      });
      const requestedAt = Date.now();
      await cancel.click();
      const clickedAt = await win.evaluate(() =>
        Math.round(performance.timeOrigin + performance.getEntriesByName('cancel-click', 'mark')[0]!.startTime),
      );
      await expect.poll(() => cancelledAt, { intervals: [10, 20, 30] }).toBeDefined();
      const feedbackMs = cancelledAt! - clickedAt;
      console.log('Cancel timing ms', JSON.stringify({ beforeClick: clickedAt - requestedAt, feedback: feedbackMs }));
      expect(feedbackMs).toBeGreaterThanOrEqual(0);
      expect(feedbackMs).toBeLessThan(500);
      await expect(win.locator('.run-heading .status')).toHaveText(/^(已取消|Cancelled)$/);
      const uiMs = await win.evaluate(() => performance.measure('ui-cancel', 'cancel-click', 'cancel-visible').duration);
      console.log('Cancel UI feedback ms', uiMs);
      expect(uiMs).toBeLessThan(500);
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
  const cli = spawn(process.execPath, [cliEntry, '--json', '--db', dbPath, 'run', 'Crash owner', '--workspace', dir], {
    env: { ...process.env, JOYMIND_SCRIPT: script },
  });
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

const upgradeDir = process.env.JOYMIND_UPGRADE_DIR;
if (upgradeDir)
  test('installed application retains a prior version run and artifact on restart', async () => {
    test.setTimeout(60000);
    const exe = process.env.JOYMIND_EXECUTABLE;
    const phase = process.env.JOYMIND_UPGRADE_PHASE;
    if (!exe || !['seed', 'upgrade'].includes(phase ?? '')) throw new Error('Expected installation path and upgrade phase');
    const data = join(upgradeDir, 'profile');
    const db = join(upgradeDir, 'db');
    const script = join(upgradeDir, 'script.json');
    const seed = phase === 'seed';
    if (seed) {
      await mkdir(data, { recursive: true });
      await writeFile(
        join(data, 'preferences.json'),
        JSON.stringify({ version: 1, locale: 'en-US', workspacePath: upgradeDir, provider: 'scripted', models: {}, baseUrls: {} }),
      );
      await writeFile(join(upgradeDir, 'sample.txt'), 'Y'.repeat(16000));
      await writeFile(
        script,
        JSON.stringify([
          [{ type: 'tool_call', call: { id: 'read', name: 'fs.read', arguments: { path: 'sample.txt' } } }],
          [{ type: 'text_delta', text: 'Persisted result' }],
        ]),
      );
    }
    const expected = seed ? '0.4.0' : process.env.JOYMIND_UPGRADE_VERSION;
    for (let i = 0; i < 2; i++) {
      const app = await electron.launch({
        executablePath: exe,
        args: [],
        env: { ...process.env, JOYMIND_USER_DATA: data, JOYMIND_DB: db, JOYMIND_SCRIPT: script },
      });
      try {
        expect(await app.evaluate(({ app }) => app.getVersion())).toBe(expected);
        const win = await app.firstWindow();
        if (seed && !i) {
          await win.getByLabel('Goal', { exact: true }).fill('Migration evidence');
          await win.getByRole('button', { name: 'Start task' }).click();
        } else await win.getByRole('button', { name: /Migration evidence/ }).click();
        await expect(win.getByText('Persisted result', { exact: true })).toBeVisible();
        await win.getByText(/View artifact/).click();
        await expect(win.locator('.tool-content pre').filter({ hasText: 'output/' })).toContainText('YYYYYYY');
      } finally {
        await app.close();
      }
    }
    if (!seed) expect((await readdir(db + '.backups')).filter((name) => name.startsWith('v4-'))).toHaveLength(1);
  });
