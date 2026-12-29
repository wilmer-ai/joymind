import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { electron } from './entry.js';
import { defaultAgent } from '@joymind/core';
import { createJoymindRuntime } from '@joymind/runtime';

async function prepare(script: unknown[]) {
  const dir = await mkdtemp(join(tmpdir(), 'joy-history-'));
  const data = join(dir, 'user');
  await mkdir(data);
  await writeFile(join(dir, 'script.json'), JSON.stringify(script));
  await writeFile(
    join(data, 'preferences.json'),
    JSON.stringify({ version: 1, locale: 'en-US', workspacePath: dir, provider: 'scripted', models: {}, baseUrls: {} }),
  );
  return {
    dir,
    launch: () =>
      electron.launch({
        ...(process.env.JOYMIND_EXECUTABLE
          ? { executablePath: process.env.JOYMIND_EXECUTABLE, args: [] }
          : { args: [resolve('../desktop')] }),
        env: { ...process.env, JOYMIND_DB: join(dir, 'db'), JOYMIND_USER_DATA: data, JOYMIND_SCRIPT: join(dir, 'script.json') },
      }),
  };
}

test('reload, read artifact, continue as reviewer and delete only session data', async () => {
  const { dir, launch } = await prepare([
    [{ type: 'tool_call', call: { id: '1', name: 'fs.read', arguments: { path: 'input.txt' } } }],
    [{ type: 'text_delta', text: 'Read complete' }],
    [{ type: 'text_delta', text: 'Follow up done' }],
  ]);
  await writeFile(join(dir, 'input.txt'), 'Z'.repeat(16000));
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByLabel('Goal', { exact: true }).fill('Investigate file');
    await win.getByRole('button', { name: 'Start task' }).click();
    await expect(win.getByText('Read complete', { exact: true })).toBeVisible();
    await win.reload();
    await win.getByRole('button', { name: /Investigate file/ }).click();
    await win.getByText(/View artifact/).click();
    await expect(win.locator('.tool-content pre').filter({ hasText: 'output/' })).toContainText('ZZZZZZZ');
    await win.getByRole('button', { name: 'Continue session' }).click();
    await win.locator('.run-config summary').click();
    await win.getByLabel('Agent', { exact: true }).selectOption('reviewer');
    await win.getByLabel('Model turns').fill('2');
    await win.getByLabel('Goal', { exact: true }).fill('Continue review');
    await win.getByRole('button', { name: 'Start task' }).click();
    await expect(win.getByText('Follow up done', { exact: true })).toBeVisible();
    await win.getByRole('button', { name: 'Delete session' }).click();
    await expect(win.getByRole('alertdialog')).toContainText('2 Run · 1 Artifact');
    await win.getByRole('button', { name: 'Confirm deletion' }).click();
    await expect(win.getByRole('button', { name: /Investigate file/ })).toHaveCount(0);
    expect((await readFile(join(dir, 'input.txt'))).length).toBe(16000);
  } finally {
    await app.close();
  }
});

test('pausing an approval keeps the shell blocked and preserves both output streams and the error', async () => {
  const command = `"${process.execPath}" -e "require('fs').appendFileSync('executed.txt','once');console.log('out-line');console.error('err-line');process.exitCode=7"`;
  const { dir, launch } = await prepare([
    [{ type: 'tool_call', call: { id: 'shell', name: 'shell.exec', arguments: { command } } }],
    [{ type: 'text_delta', text: 'Command failure recorded' }],
  ]);
  const marker = join(dir, 'executed.txt');
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByLabel('Goal', { exact: true }).fill('Inspect a command failure');
    await win.getByRole('button', { name: 'Start task' }).click();
    const approval = win.getByRole('button', { name: 'Approve this action' });
    await expect(approval).toBeVisible();
    await win.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(win.locator('.run-heading .status')).toHaveText('Paused');
    await expect(approval).toBeHidden();
    await win.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(approval).toBeVisible();
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await approval.click();
    await expect(win.getByText('Command failure recorded', { exact: true })).toBeVisible();
    const tool = win.locator('.tool-content');
    await expect(tool.locator('.stream-output:not(.error-text)')).toContainText('stdout · out-line');
    await expect(tool.locator('.stream-output.error-text')).toContainText('stderr · err-line');
    await expect(tool.locator('p.error-text')).toHaveText('Command exited with code 7');
    await expect(tool.getByText('exit 7', { exact: true })).toBeVisible();
    await win.getByRole('button', { name: 'Review changes' }).click();
    await expect(win.locator('.review-text')).toContainText('exit 7');
    await expect(win.locator('.review-text')).toContainText('executed.txt');
    await expect(win.locator('.file-change')).toHaveCount(0);
    expect(await readFile(marker, 'utf8')).toBe('once');
  } finally {
    await app.close();
  }
});

test('measure fresh profiles, local feedback and committed event visibility', async () => {
  test.setTimeout(90000);
  const cold: number[] = [],
    feedback: number[] = [],
    confirmed: number[] = [],
    delivery: number[] = [];
  for (let i = 0; i < 5; i++) {
    const { dir, launch } = await prepare(
      Array.from({ length: 4 }, (_, k) => [
        { type: 'delay', delayMs: 100 },
        { type: 'text_delta', text: 'Visible-' + k },
      ]),
    );
    const start = Date.now();
    const app = await launch();
    try {
      const win = await app.firstWindow();
      await win.getByLabel('Goal', { exact: true }).waitFor();
      cold.push(Date.now() - start);
      const reader = await createJoymindRuntime({ dbPath: join(dir, 'db') });
      try {
        for (let k = 0; k < 4; k++) {
          await win.getByLabel('Goal', { exact: true }).fill('Measure-' + k);
          const result = await win.evaluate(async (k: number) => {
            const started = Date.now();
            document.querySelector<HTMLButtonElement>('.start-button')!.click();
            function frame(selector: string, expected: string) {
              return new Promise<number>((resolve, reject) => {
                function check() {
                  if (Date.now() - started > 5000) {
                    reject(new Error('Render timeout ' + expected));
                    return;
                  }
                  const node = document.querySelector(selector);
                  if (node?.textContent?.includes(expected) && node.getBoundingClientRect().height > 0) resolve(Date.now());
                  else requestAnimationFrame(check);
                }
                requestAnimationFrame(check);
              });
            }
            // Keep timing the persisted snapshot even when the pending UI is visible.
            const [shown, snapshot, final] = await Promise.all([
              frame('.run-heading h2', 'Measure-' + k),
              frame('[data-run-id] .run-heading h2', 'Measure-' + k),
              frame('.message-assistant .message-body', 'Visible-' + k),
            ]);
            return { local: shown - started, confirmed: snapshot - started, final };
          }, k);
          const run = (await reader.runtime.listRuns(1))[0]!;
          const event = reader.store.tail(run.id).find((e) => e.type === 'message.assistant.delta')!;
          feedback.push(result.local);
          confirmed.push(result.confirmed);
          delivery.push(result.final - Date.parse(event.occurredAt));
        }
      } finally {
        await reader.close();
      }
    } finally {
      await app.close();
    }
  }
  const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!;
  console.log(
    'Local P95 ms',
    JSON.stringify({
      cold: p95(cold),
      feedback: p95(feedback),
      confirmed: p95(confirmed),
      delivery: p95(delivery),
      samples: [cold.length, feedback.length, delivery.length],
    }),
  );
  expect(delivery.every((v) => v >= 0)).toBe(true);
  if (process.env.JOYMIND_PERF === '1') {
    expect(p95(cold)).toBeLessThan(3000);
    expect(p95(feedback)).toBeLessThan(100);
    expect(p95(confirmed)).toBeLessThan(100);
    expect(p95(delivery)).toBeLessThan(200);
  }
});

test('opens a 100k-event history at the tail and pages backwards without replaying old state', async () => {
  test.setTimeout(45000);
  const { dir, launch } = await prepare([]);
  const c = await createJoymindRuntime({ dbPath: join(dir, 'db'), scriptedResponses: [[{ type: 'text_delta', text: 'first response' }]] });
  const run = await c.runtime.start({ workspacePath: dir, goal: 'Large history', agent: defaultAgent });
  for await (const event of c.runtime.events(run.id)) if (event.type === 'run.completed') break;
  let version = (await c.runtime.get(run.id)).version;
  // Batch fixture creation separately from the two 200-event reads under test.
  const page = Array.from({ length: 50_000 }, () => ({ type: 'heartbeat', actor: 'system' as const, payload: {} }));
  await c.store.commit(run.id, version++, {}, page);
  await c.store.commit(run.id, version++, {}, page);
  await c.store.commit(run.id, version, {}, [
    { type: 'message.assistant.completed', actor: 'agent', payload: { content: 'Older page' } },
    ...page.slice(0, 200),
    { type: 'message.assistant.completed', actor: 'agent', payload: { content: 'Latest page' } },
  ]);
  await c.close();
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByRole('button', { name: /Large history/ }).click();
    await expect(win.getByText('Latest page', { exact: true })).toBeVisible();
    await expect(win.getByText('Older page', { exact: true })).toHaveCount(0);
    await win.getByRole('button', { name: 'Earlier events' }).click();
    await expect(win.getByText('Older page', { exact: true })).toBeVisible();
    await expect(win.getByText('Latest page', { exact: true })).toHaveCount(1);
    await expect(win.locator('.run-heading .status')).toContainText('Completed');
  } finally {
    await app.close();
  }
});

test('preview trusted references, clarify a plan, execute with approval and restore one file', async () => {
  const { dir, launch } = await prepare([
    [{ type: 'text_delta', text: 'ASK: Which heading?' }],
    [{ type: 'text_delta', text: 'Update doc.txt using the chosen heading' }],
    [{ type: 'tool_call', call: { id: 'edit-plan', name: 'fs.write', arguments: { path: 'doc.txt', content: 'New heading' } } }],
    [{ type: 'text_delta', text: 'Changed the heading' }],
  ]);
  await writeFile(join(dir, 'doc.txt'), 'Original draft');
  await writeFile(join(dir, 'AGENTS.md'), 'Use plain text.');
  const app = await launch();
  try {
    const win = await app.firstWindow();
    const button = (name: string) => win.getByRole('button', { name, exact: true });
    await button('Plan only').click();
    await win.getByText('Project references', { exact: false }).first().click();
    await win.getByLabel('Reference paths').fill('doc.txt');
    await win.getByLabel(/Include AGENTS/).check();
    await win.getByLabel('Goal', { exact: true }).fill('Change the heading');
    await expect(button('Create plan')).toBeDisabled();
    await button('Preview references').click();
    await expect(win.locator('.project-files pre')).toContainText('Use plain text.');
    await writeFile(join(dir, 'doc.txt'), 'Edited draft');
    await button('Create plan').click();
    await expect(win.getByText(/References changed/)).toBeVisible();
    await button('Preview references').click();
    await expect(win.locator('.project-files pre')).toContainText('Edited draft');
    await button('Create plan').click();
    await win.getByLabel('Clarification').fill('New heading');
    await button('Answer and continue planning').click();
    const steps = win.getByLabel('Plan steps');
    await expect(steps).toHaveValue('Update doc.txt using the chosen heading');
    await steps.fill('Replace only the heading');
    await win.getByLabel('Scope', { exact: true }).fill('doc.txt');
    await win.getByLabel('Acceptance criteria').fill('Contains New heading');
    await button('Confirm plan and execute').click();
    const approve = win.getByRole('button', { name: 'Approve this action' });
    await expect(approve).toBeVisible();
    expect(await readFile(join(dir, 'doc.txt'), 'utf8')).toBe('Edited draft');
    await approve.click();
    await expect(win.getByText('Changed the heading', { exact: true })).toBeVisible();
    await expect(win.locator('.run-heading h2')).toContainText('Replace only the heading');
    await expect(win.locator('.run-heading h2')).toContainText('Contains New heading');
    await button('Review changes').click();
    await win.locator('.file-change summary').click();
    await expect(win.locator('.file-change pre')).toContainText('-Edited draft');
    await win.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      });
    });
    await button('Copy PR draft').click();
    expect(await win.locator('body').getAttribute('data-copied')).toContain('## Changes');
    await expect(win.getByText('Copied', { exact: true })).toBeVisible();
    await button('Restore file').click();
    await button('Confirm restore').click();
    await expect(win.locator('.file-change summary')).toContainText('restored');
    expect(await readFile(join(dir, 'doc.txt'), 'utf8')).toBe('Edited draft');
  } finally {
    await app.close();
  }
});
