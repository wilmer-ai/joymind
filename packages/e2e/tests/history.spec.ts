import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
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
      // The form can be visible before the saved workspace arrives over IPC.
      // Include that wait in cold start and never measure a disabled button click.
      await win.getByLabel('Goal', { exact: true }).waitFor();
      await expect(win.getByLabel('Workspace path', { exact: true })).toHaveValue(dir);
      cold.push(Date.now() - start);
      const reader = await createJoymindRuntime({ dbPath: join(dir, 'db') });
      try {
        for (let k = 0; k < 4; k++) {
          await win.getByLabel('Goal', { exact: true }).fill('Measure-' + k);
          await expect(win.locator('.start-button')).toBeEnabled();
          const result = await win.evaluate(async (k: number) => {
            const startButton = document.querySelector<HTMLButtonElement>('.start-button');
            if (!startButton || startButton.disabled) throw Error('Composer is not ready for sample ' + k);
            const started = Date.now();
            startButton.click();
            function frame(selector: string, expected: string) {
              return new Promise<number>((resolve, reject) => {
                function check() {
                  if (Date.now() - started > 5000) {
                    reject(new Error('Render timeout for ' + selector + ' on sample ' + k));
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
  const c = await createJoymindRuntime({
    dbPath: join(dir, 'db'),
    scriptedResponses: [[{ type: 'text_delta', text: 'first response' }]],
  });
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
    // Let the asynchronous template editor load before selecting the plan field.
    const templateCriteria = win.getByLabel('Template acceptance criteria', { exact: true });
    await expect(templateCriteria).toBeAttached();
    await win.getByLabel('Acceptance criteria', { exact: true }).fill('Contains New heading');
    await expect(templateCriteria).toHaveValue('');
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
    const systemClipboard = process.env.JOYMIND_TEST_CLIPBOARD === '1' && process.env.GITHUB_ACTIONS === 'true';
    if (!systemClipboard) await win.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      });
    });
    await button('Copy PR draft').click();
    if (systemClipboard) {
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('## Changes');
      console.log('System clipboard verified');
    } else expect(await win.locator('body').getAttribute('data-copied')).toContain('## Changes');
    await expect(win.getByText('Copied', { exact: true })).toBeVisible();
    await button('Restore file').click();
    await button('Confirm restore').click();
    await expect(win.locator('.file-change summary')).toContainText('restored');
    expect(await readFile(join(dir, 'doc.txt'), 'utf8')).toBe('Edited draft');
  } finally {
    await app.close();
  }
});

test('confirm a local MCP command, revisit its approval from background tasks and stop the server', async () => {
  const { dir, launch } = await prepare([
    [{ type: 'tool_call', call: { id: 'demo', name: 'mcp.local.echo', arguments: { text: 'hello' } } }],
    [{ type: 'text_delta', text: 'MCP done' }],
  ]);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    win.setDefaultTimeout(8000);
    await expect(win.getByLabel('Goal', { exact: true })).toBeVisible();
    // Isolate the native dialog only. The packaged main process still validates and spawns the server.
    await app.evaluate(({ dialog }) => {
      let attempts = 0;
      dialog.showMessageBox = async (...args: unknown[]) => {
        const detail = (args.at(-1) as { detail?: string }).detail;
        if (!detail?.includes('stdio-fixture.ts') || !detail.includes('cwd')) throw Error('Incomplete native confirmation');
        return { response: attempts++, checkboxChecked: false };
      };
    });
    const settings = win.getByRole('dialog');
    const open = async () => {
      await win.getByRole('button', { name: 'Settings', exact: true }).click();
      await settings.getByRole('button', { name: 'MCP · stdio' }).click();
    };
    await open();
    await expect(settings.getByLabel('Working directory')).toHaveValue(dir);
    await settings.getByLabel('Executable path').fill(process.execPath);
    await settings.getByLabel(/Arguments/).fill('--experimental-strip-types\n' + resolve('tests/stdio-fixture.ts'));
    const start = settings.getByRole('button', { name: 'Review and start' });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(settings.getByRole('alert')).toContainText('Cancelled');
    await start.click();
    const tool = settings.getByLabel(/echo · mcp.local.echo/);
    await expect(tool).toBeVisible();
    await expect(tool).not.toBeChecked();
    await tool.click();
    await expect(tool).toBeChecked();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await win.getByLabel('Goal', { exact: true }).fill('Use the MCP tool');
    await win.getByRole('button', { name: 'Start task' }).click();
    const approve = win.getByRole('button', { name: 'Approve this action' });
    await expect(approve).toBeVisible();
    await expect(readFile(join(dir, 'calls.txt'))).rejects.toThrow();
    await win.getByRole('button', { name: 'Background tasks' }).click();
    await expect(settings.locator('.task-item').first()).toContainText('Use the MCP tool');
    // The native close event may arrive a frame after clearing the notification.
    // Hold it until we have checked the next render, leaving real dialog behavior intact.
    await win.evaluate(() => {
      const dialog = document.querySelector<HTMLDialogElement>('.task-dialog')!;
      dialog.addEventListener(
        'close',
        (event) => {
          event.stopImmediatePropagation();
          requestAnimationFrame(() => requestAnimationFrame(() => dialog.dispatchEvent(new Event('close'))));
        },
        { capture: true, once: true },
      );
    });
    await settings.locator('.task-item').first().click();
    await expect(settings).toBeHidden();
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(win.getByText('MCP done', { exact: true })).toBeVisible();
    expect(await readFile(join(dir, 'calls.txt'), 'utf8')).toBe('hello\n');
    await win.getByRole('button', { name: 'Background tasks' }).click();
    await expect(settings.locator('.task-item').first()).toContainText('Completed');
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await open();
    await expect(settings.getByRole('button', { name: 'Stop server' })).toBeEnabled();
    await settings.getByRole('button', { name: 'Stop server' }).click();
    await expect(settings.getByText('Stopped', { exact: true })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('local wizard probes loopback only on demand and opens a read-only run without keys', async () => {
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    if (req.headers.authorization) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'tiny', digest: 'abc' }] }));
    else if (req.url === '/api/show') res.end(JSON.stringify({ model_info: { 'tiny.context_length': 8192 }, capabilities: ['tools'] }));
    else if (req.url === '/v1/chat/completions') {
      res.setHeader('content-type', 'text/event-stream');
      res.end('data: {"choices":[{"delta":{"content":"Local task complete"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else res.writeHead(400).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No port');
  const { launch } = await prepare([]);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = win.getByRole('dialog');
    await settings.getByRole('button', { name: /Local models · Ollama/ }).click();
    await settings.getByLabel('Local port').fill(String(address.port));
    expect(calls).toBe(0);
    await settings.getByRole('button', { name: 'Detect local models' }).click();
    await expect(settings.getByText(/8192/)).toBeVisible();
    await settings.getByRole('button', { name: 'Use read-only' }).click();
    await expect(settings).toBeHidden();
    await expect(win.getByRole('main').getByLabel('Permission mode', { exact: true })).toBeDisabled();
    await win.getByLabel('Goal', { exact: true }).fill('Local check');
    await win.getByRole('button', { name: 'Start task' }).click();
    await expect(win.getByText('Local task complete', { exact: true })).toBeVisible();
    expect(calls).toBe(5);
    await win.reload();
    await expect(win.getByText('Detect and select a local Ollama model')).toBeVisible();
    expect(calls).toBe(5);
  } finally {
    server.closeAllConnections();
    server.close();
    await app.close();
  }
});

test('notification clicks return to the right task after minimizing without revealing its goal', async () => {
  const { launch } = await prepare([
    [{ type: 'tool_call', call: { id: 'write', name: 'fs.write', arguments: { path: 'approved.txt', content: 'ok' } } }],
    [{ type: 'text_delta', text: 'Task fulfilled' }],
  ]);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await app.evaluate(({ Notification }) => {
      Notification.isSupported = () => true;
      Notification.prototype.show = function () {
        Object.assign(globalThis, { testToast: { title: this.title, body: this.body, click: () => this.emit('click') } });
      };
      Notification.prototype.close = function () {
        this.emit('close');
      };
    });
    await win.getByRole('button', { name: 'Background tasks' }).click();
    const panel = win.getByRole('dialog');
    const opt = panel.getByLabel('System notifications for this session');
    await expect(opt).toBeEnabled();
    await opt.click();
    await expect(opt).toBeChecked();
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await win.getByLabel('Goal', { exact: true }).fill('Private test goal');
    await win.getByRole('button', { name: 'Start task' }).click();
    const approve = win.getByRole('button', { name: 'Approve this action' });
    await expect(approve).toBeVisible();
    const clickNotice = async () =>
      app.evaluate(() => {
        const t = (globalThis as unknown as { testToast: { title: string; body: string; click: () => void } }).testToast;
        t.click();
        return t.title + ' ' + t.body;
      });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.send('joymind:menu:action', { action: 'new-task' }),
    );
    await expect(approve).toBeHidden();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMinimized())).toBe(true);
    const title = await clickNotice();
    expect(title).toContain('waiting for approval');
    expect(title).not.toContain('Private test goal');
    await expect(approve).toBeVisible();
    await approve.click();
    await expect(win.getByText('Task fulfilled', { exact: true })).toBeVisible();
    await expect.poll(clickNotice).toContain('completed');
  } finally {
    await app.close();
  }
});

test('install an isolated extension, approve one tool call, export diagnostics and revoke it', async () => {
  const { dir, launch } = await prepare([
    [{ type: 'tool_call', call: { id: 'demo', name: 'ext.ascii.uppercase', arguments: { text: 'real wasm output' } } }],
    [{ type: 'text_delta', text: 'Extension ready' }],
  ]);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await expect(win.getByLabel('Workspace path', { exact: true })).toHaveValue(dir);
    const target = join(dir, 'support.json');
    await app.evaluate(
      ({ dialog }, [source, target]) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source!] });
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: target! });
        dialog.showMessageBox = async (...args: unknown[]) => {
          const detail = (args.at(-1) as { detail: string }).detail;
          if (!detail.includes('tools.register') || !detail.includes('providers.register')) throw Error('Missing permissions');
          return { response: 1, checkboxChecked: false };
        };
      },
      [resolve('../../examples/extensions/uppercase.json'), target],
    );
    const panel = win.getByRole('dialog');
    const open = async () => {
      await win.getByRole('button', { name: 'Settings', exact: true }).click();
      await panel.getByRole('button', { name: 'Workspace & extensions' }).click();
    };
    await open();
    await panel.getByRole('button', { name: 'Install or upgrade JSON' }).click();
    await panel.getByRole('button', { name: 'Enable · ascii' }).click();
    await expect(panel.getByRole('button', { name: 'Disable · ascii' })).toBeVisible();
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await win.getByLabel('Goal', { exact: true }).fill('Call uppercase');
    await win.getByRole('button', { name: 'Start task' }).click();
    await win.getByRole('button', { name: 'Approve this action' }).click();
    await expect(win.getByText('Extension ready', { exact: true })).toBeVisible();
    await open();
    await panel.getByLabel('Include timeline').check();
    await panel.getByRole('button', { name: 'Export diagnostics' }).click();
    await expect(panel.getByText(/Saved to .*support\.json/)).toBeVisible();
    const data = await readFile(target, 'utf8');
    expect(data).toContain('tool.completed');
    expect(data).not.toContain('REAL WASM OUTPUT');
    const ctx = await createJoymindRuntime({ dbPath: join(dir, 'db') });
    try {
      const [r] = await ctx.runtime.listRuns(1);
      expect(JSON.stringify(await ctx.store.listEvents(r!.id))).toContain('REAL WASM OUTPUT');
      expect(ctx.extensions.list()[0]?.enabled).toBe(false);
    } finally {
      await ctx.close();
    }
    await panel.getByRole('button', { name: 'Disable · ascii' }).click();
    await expect(panel.getByRole('button', { name: 'Enable · ascii' })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('review a pack, insert template arguments and attach a workspace note only once', async () => {
  const { dir, launch } = await prepare([[{ type: 'text_delta', text: 'Review done' }]]);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await expect(win.getByLabel('Workspace path', { exact: true })).toHaveValue(dir);
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }, resolve('../../examples/extensions/reviewer.json'));
    await win.getByRole('button', { name: 'Settings', exact: true }).click();
    const panel = win.getByRole('dialog');
    await panel.getByRole('button', { name: 'Workspace & extensions' }).click();
    await panel.getByRole('button', { name: 'Install or upgrade JSON' }).click();
    await panel.getByRole('button', { name: 'Enable · quality' }).click();
    await expect(panel.getByRole('button', { name: 'Disable · quality' })).toBeVisible();
    await panel.getByLabel('Project notes').fill('Use UK spelling');
    await panel.getByLabel('Enable memory').check();
    await panel.getByRole('button', { name: 'Save memory' }).click();
    await expect(panel.getByText(/Saved until/)).toBeVisible();
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    const goal = win.getByLabel('Goal', { exact: true });
    await goal.fill('Review {{section}}');
    await win.locator('.workspace-library summary').click();
    await win.getByLabel('Template name', { exact: true }).fill('Editorial');
    await win.getByRole('button', { name: 'Save template' }).click();
    await win.getByLabel('{{section}}', { exact: true }).fill('headings');
    await win.getByRole('button', { name: 'Apply to draft' }).click();
    await expect(goal).toHaveValue('Review headings');
    await win.getByLabel('Include memory in this request').check();
    await win.getByLabel('Read-only agent pack', { exact: true }).selectOption('quality.proof');
    await win.getByRole('button', { name: 'Start task' }).click();
    await expect(win.getByText('Review done', { exact: true })).toBeVisible();
    const ctx = await createJoymindRuntime({ dbPath: join(dir, 'db') });
    try {
      const [r] = await ctx.runtime.listRuns(1);
      expect(r).toMatchObject({ agentDefinitionId: 'pack.quality.proof', budget: { maxSteps: 8 }, permissionMode: 'ask' });
      expect(JSON.stringify(await ctx.store.listEvents(r!.id))).not.toContain('UK spelling');
    } finally {
      await ctx.close();
    }
    await expect(win.locator('.workspace-library summary')).not.toContainText('Memory attached');
  } finally {
    await app.close();
  }
});

test('verify a static page in isolated Chromium, expand details and attach the checked text', async () => {
  const { dir, launch } = await prepare([[{ type: 'text_delta', text: 'Read checked page' }]]);
  const file = join(dir, 'test.html');
  await writeFile(
    file,
    '<title>Handbook</title><script>document.body.innerHTML="unexpected"</script><details><summary>Section</summary><p id="answer" onclick="alert(1)">Expected answer</p></details><img src="file:///not-loaded">',
  );
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await expect(win.getByLabel('Workspace path', { exact: true })).toHaveValue(dir);
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, file);
    await win.locator('.workspace-library summary').click();
    await win.getByLabel('Tag, #id or .class').fill('#answer');
    await win.getByLabel('Expected text').fill('Expected answer');
    await win.getByLabel('Expand details').check();
    await win.getByRole('button', { name: 'Read and verify' }).click();
    await expect(win.locator('.workspace-library')).toContainText('Check passed · Handbook · 1 matches · 1 expanded');
    await win.getByLabel('Send this snapshot', { exact: false }).check();
    await win.getByLabel('Goal', { exact: true }).fill('Read selection');
    await win.getByRole('button', { name: 'Start task' }).click();
    await expect(win.getByText('Read checked page', { exact: true })).toBeVisible();
    const ctx = await createJoymindRuntime({ dbPath: join(dir, 'db') });
    try {
      const [r] = await ctx.runtime.listRuns(1);
      const events = JSON.stringify(await ctx.store.listEvents(r!.id));
      expect(events).toContain('Expected answer');
      expect(events).not.toMatch(/onclick|unexpected|file:\/\/\//);
    } finally {
      await ctx.close();
    }
  } finally {
    await app.close();
  }
});

const proposeNote = [
  { type: 'tool_call', call: { id: 'w', name: 'fs.write', arguments: { path: 'note.txt', content: 'edited draft' } } },
];
const mergedAnswer = [{ type: 'text_delta', text: 'change complete' }];
async function graphEdit(win: Page, goal: string) {
  await win.getByRole('button', { name: 'Super Agent', exact: true }).click();
  await win.getByRole('button', { name: 'Remove last' }).click();
  await win.getByLabel('Task objective t1').fill('Edit note.txt');
  await win.getByLabel('Check t1').selectOption('write');
  await win.getByLabel('Target t1').fill('note.txt');
  await win.getByLabel('Goal', { exact: true }).fill(goal);
  await win.getByRole('button', { name: 'Start graph' }).click();
  await expect(win.getByRole('button', { name: 'Review merge' })).toBeVisible();
}

test('Super Agent runs independent readers, exposes artifacts and preserves failed checks', async () => {
  const read = (path: string) => [{ type: 'tool_call', delayMs: 1500, call: { id: 'r', name: 'fs.read', arguments: { path } } }];
  const { dir, launch } = await prepare([
    read('a.txt'),
    read('b.txt'),
    [{ type: 'text_delta', text: 'verified' }],
    [{ type: 'text_delta', text: 'verified' }],
  ]);
  await writeFile(join(dir, 'a.txt'), 'alpha');
  await writeFile(join(dir, 'b.txt'), 'beta');
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByRole('button', { name: 'Super Agent', exact: true }).click();
    await win.getByLabel('Task objective t1').fill('Review alpha');
    await win.getByLabel('Target t1').fill('a.txt');
    await win.getByLabel('Task objective t2').fill('Review beta');
    await win.getByLabel('Check t2').selectOption('contains');
    await win.getByLabel('Target t2').fill('never returned');
    await win.getByLabel('Goal', { exact: true }).fill('Independent reports');
    await win.getByRole('button', { name: 'Start graph' }).click();
    const graph = win.getByRole('region', { name: 'Task graph' });
    await expect(graph.locator('.graph-meters')).toContainText('2 / 2');
    const first = graph.locator('[data-task=t1]');
    await expect(first.locator('.graph-state')).toHaveText('Passed');
    await expect(graph.locator('[data-task=t2] .graph-state')).toHaveText('Failed');
    await first.getByText(/Check results/).click();
    await first.getByText(/View artifact/).click();
    await expect(first.locator('pre')).toContainText('verified');
    await first.getByRole('button', { name: 'Open task' }).click();
    await expect(win.locator('.run-heading')).toContainText('Review alpha');
    await win.getByRole('button', { name: 'Back to root' }).click();
    await expect(graph).toContainText('1/2 passed');
  } finally {
    await app.close();
  }
});
test('Super Agent presents the parent, preimage and source before a one-time merge, then detects a competing edit', async () => {
  const { dir, launch } = await prepare([
    proposeNote,
    mergedAnswer,
    [{ type: 'tool_call', call: { id: 'w2', name: 'fs.write', arguments: { path: 'note.txt', content: 'second edit' } } }],
  ]);
  const file = join(dir, 'note.txt');
  await writeFile(file, 'before');
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await graphEdit(win, 'Improve a note');
    expect(await readFile(file, 'utf8')).toBe('before');
    await win.getByRole('button', { name: 'Review merge' }).click();
    await expect(win.locator('.merge-source')).toContainText('Improve a note');
    await expect(win.locator('.merge-source')).toContainText('implementer');
    await expect(win.locator('.approval-card .diff')).toContainText('-before');
    await expect(win.locator('.approval-card .diff')).toContainText('+edited draft');
    await expect(win.locator('.approval-card input[type=checkbox]')).toHaveCount(0);
    await win.getByRole('button', { name: 'Approve merge' }).click();
    await expect(win.locator('.run-heading .status')).toHaveText('Completed');
    expect(await readFile(file, 'utf8')).toBe('edited draft');
    await win.getByRole('button', { name: 'Back to root' }).click();
    await expect(win.locator('.task-graph')).toContainText('1/1 passed');
    await graphEdit(win, 'Another update');
    await win.getByRole('button', { name: 'Review merge' }).click();
    await writeFile(file, 'editor wins');
    await win.getByRole('button', { name: 'Approve merge' }).click();
    await expect(win.locator('.graph-merge')).toContainText('Merge conflict');
    expect(await readFile(file, 'utf8')).toBe('editor wins');
  } finally {
    await app.close();
  }
});
test('Super Agent root cancellation discards pending changes after renderer reload', async () => {
  const { dir, launch } = await prepare([proposeNote]);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await graphEdit(win, 'Discard pending draft');
    await win.reload();
    await win
      .getByRole('button', { name: /Discard pending draft/ })
      .first()
      .click();
    await win.getByRole('button', { name: 'Review merge' }).click();
    await win.getByRole('button', { name: 'Cancel root' }).click();
    await expect(win.locator('.run-heading .status')).toHaveText('Cancelled');
    await expect(win.getByRole('button', { name: 'Approve merge' })).toHaveCount(0);
    await expect(readFile(join(dir, 'note.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await app.close();
  }
});
test('Super Agent resumes after application restart without reusing the old approval', async () => {
  const { dir, launch } = await prepare([proposeNote]);
  const app = await launch();
  try {
    await graphEdit(await app.firstWindow(), 'Resume existing graph');
  } finally {
    await app.close();
  }
  const restarted = await launch();
  try {
    const win = await restarted.firstWindow();
    await win
      .getByRole('button', { name: /Resume existing graph/ })
      .first()
      .click();
    await win.getByRole('button', { name: 'Resume graph' }).click();
    await expect(win.locator('[data-task=t1] .graph-state')).toHaveText('Failed');
    await expect(win.getByRole('button', { name: 'Approve merge' })).toHaveCount(0);
    await expect(readFile(join(dir, 'note.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await restarted.close();
  }
});

test('turn a successful task into a bounded template, reload, preview presets and reapply', async () => {
  const { dir, launch } = await prepare([
    [{ type: 'text_delta', text: 'Initial report' }],
    [{ type: 'text_delta', text: 'Reused report' }],
  ]);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    const goal = win.getByLabel('Goal', { exact: true });
    await goal.fill('Read sample.txt');
    await win.getByRole('button', { name: 'Start task' }).click();
    await expect(win.getByText('Initial report', { exact: true })).toBeVisible();
    await win.locator('.workspace-library summary').click();
    const menu = win.getByLabel('Select template', { exact: true });
    await menu.selectOption({ label: 'Repository review' });
    await expect(win.getByText('Required tools · fs.read, fs.list, fs.search')).toBeVisible();
    await menu.selectOption({ label: 'Organize sources' });
    await expect(win.getByLabel('{{topic}}', { exact: true })).toBeVisible();
    await win.getByRole('button', { name: 'From completed task' }).click();
    const text = win.getByLabel('Template goal', { exact: true });
    await expect(text).toHaveValue('Read sample.txt');
    await text.fill('Read {{file}}');
    await win.getByLabel('Template acceptance criteria', { exact: true }).fill('Report on {{file}}');
    for (const box of await win.locator('.template-tools label').all())
      if ((await box.innerText()).trim() !== 'fs.read') await box.locator('input').uncheck();
    await win.getByLabel('Template name', { exact: true }).fill('Reader');
    await win.getByRole('button', { name: 'Save template' }).click();
    await expect(win.getByText('Template saved', { exact: true })).toBeVisible();
    await win.reload();
    await win.locator('.workspace-library summary').click();
    await menu.selectOption({ label: 'Reader' });
    await win.getByLabel('{{file}}', { exact: true }).fill('example.txt');
    await win.getByRole('button', { name: 'Apply to draft' }).click();
    await expect(goal).toHaveValue('Read example.txt');
    await expect(win.locator('.template-limits')).toContainText('Report on example.txt');
    await win.getByRole('button', { name: 'Start task' }).click();
    await expect(win.getByText('Reused report', { exact: true })).toBeVisible();
    await win.locator('.workspace-library summary').click();
    await win.getByRole('button', { name: 'From completed task' }).click();
    await expect(text).toHaveValue('Read {{file}}');
    await expect(win.getByLabel('Template acceptance criteria', { exact: true })).toHaveValue('Report on {{file}}');
    await expect(win.locator('.template-tools input')).toHaveCount(1);
    const ctx = await createJoymindRuntime({ dbPath: join(dir, 'db') });
    try {
      const [second, first] = await ctx.runtime.listRuns(2);
      expect(second!.sessionId).not.toBe(first!.sessionId);
      const events = await ctx.store.listEvents(second!.id);
      expect(events[0]?.payload).toMatchObject({
        agent: { spec: { tools: { allow: ['fs.read'] } } },
        criteria: 'Report on example.txt',
      });
    } finally {
      await ctx.close();
    }
  } finally {
    await app.close();
  }
});

test('desktop composer fits scaled windows and history filters remain independent of the selected task', async () => {
  const { dir, launch } = await prepare([]);
  const runtime = await createJoymindRuntime({ dbPath: join(dir, 'db') });
  const goals = ['梳理当前项目还有哪些待完成的任务', '检查登录模块的异常处理', '更新本地开发文档', '分析构建失败原因', '补充工作区相关测试'];
  try {
    const ws = await runtime.store.createWorkspace(dir);
    const session = await runtime.store.createSession(ws.id, goals[0]!);
    for (const [index, goal] of goals.entries()) {
      const id = crypto.randomUUID();
      const date = new Date();
      date.setHours(15 - index, 12 + index * 8, 0, 0);
      if (index > 2) date.setDate(date.getDate() - 1);
      const createdAt = date.toISOString();
      await runtime.store.createRun({
        id, rootRunId: id, workspaceId: ws.id, sessionId: session.id, goal, createdAt, updatedAt: createdAt,
        agentDefinitionId: 'coding-assistant', mode: 'single', permissionMode: 'ask', version: 0,
        status: index === 3 ? 'failed' : 'completed', budget: defaultAgent.spec.budget,
        usage: { steps: 1, toolCalls: 0, inputTokens: 5, outputTokens: 10 },
      });
    }
  } finally {
    await runtime.close();
  }
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await expect(win.locator('.history-item')).toHaveCount(goals.length);
    await win.locator('.top-language select').selectOption('zh-CN');
    const goal = win.getByLabel('目标', { exact: true });
    await win.locator('#workspace-path').fill('C:\\Coding\\EditorProjects\\markion');
    await win.getByLabel('权限审批模式', { exact: true }).selectOption('autonomous');
    const confirm = win.locator('.autonomous-notice input');
    await expect(confirm).toBeVisible();
    async function checkLayout() {
      const result = await win.evaluate(() => {
        const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const notice = bounds('.autonomous-notice');
        const checkbox = bounds('.autonomous-notice input');
        const copy = bounds('.autonomous-notice span');
        const textFits = [...document.querySelectorAll<HTMLSelectElement>('.composer-fields select, .sidebar select')].every(select => {
          const css = getComputedStyle(select);
          // Chromium reports "normal" for native selects. Measure the actual translated label in the same font.
          const probe = document.createElement('span');
          probe.style.cssText = 'position:fixed;visibility:hidden;white-space:nowrap;';
          probe.style.font = css.font;
          probe.textContent = select.selectedOptions[0]!.label;
          document.body.append(probe);
          const height = probe.offsetHeight;
          probe.remove();
          return height > 0 && height + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom) <= select.clientHeight + 1;
        });
        return {
          checkbox: checkbox.width <= 18 && checkbox.height <= 18 && checkbox.width >= 14,
          contained: checkbox.left >= notice.left && checkbox.right < copy.left && copy.right <= notice.right
            && copy.bottom <= notice.bottom && checkbox.bottom <= notice.bottom && notice.bottom < bounds('.composer-actions').top,
          textFits,
          overflow: ['html', '.main-content', '.sidebar', '.composer', '.history-list'].filter(selector => {
            const pane = document.querySelector(selector)!;
            return pane.scrollWidth > pane.clientWidth + 1;
          }),
        };
      });
      expect(result).toEqual({ checkbox: true, contained: true, textFits: true, overflow: [] });
    }
    await win.screenshot({ path: test.info().outputPath('workspace.png') });
    await checkLayout();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 650));
    await expect.poll(() => win.evaluate(() => innerWidth)).toBeLessThanOrEqual(900);
    await checkLayout();
    await expect(win.locator('.start-button')).toBeInViewport();
    await win.screenshot({ path: test.info().outputPath('compact.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1.25));
    await expect.poll(() => win.evaluate(() => innerWidth)).toBeLessThanOrEqual(720);
    await checkLayout();
    await win.locator('.top-language select').selectOption('en-US');
    await checkLayout();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    await win.locator('.top-language select').selectOption('zh-CN');
    await win.getByRole('button', { name: /梳理项目结构/ }).click();
    await expect(goal).toBeFocused();
    await expect(goal).toHaveValue(/检查当前项目的结构/);
    await expect(win.locator('.start-button')).toBeDisabled();
    await confirm.check();
    await expect(win.locator('.start-button')).toBeEnabled();
    await win.getByRole('button', { name: '收起侧栏' }).click();
    await expect(win.locator('.sidebar')).toBeHidden();
    await win.keyboard.press('ControlOrMeta+k');
    const search = win.getByRole('searchbox');
    await expect(search).toBeFocused();
    await search.fill('构建');
    await expect(win.locator('.history-item')).toHaveCount(1);
    await win.locator('.history-item').click();
    await expect(win.locator('.run-heading h2')).toHaveText(goals[3]!);
    await win.getByLabel('状态', { exact: true }).selectOption('completed');
    await expect(win.getByText('未找到匹配的任务')).toBeVisible();
    await win.getByRole('button', { name: '清除搜索和状态' }).click();
    await expect(win.locator('.history-item')).toHaveCount(goals.length);
    await win.getByRole('button', { name: '本地统计' }).click();
    await expect(win.locator('.stats-grid dd').first()).toHaveText('5');
    await win.keyboard.press('Escape');
    await win.getByRole('button', { name: '新会话', exact: true }).click();
    await expect(goal).toHaveValue('');
    await expect(goal).toBeFocused();
    await expect(confirm).not.toBeChecked();
  } finally {
    await app.close();
  }
});
