import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

import {cliEntry as cli} from './entry.js';

async function execute(args: string[], env: NodeJS.ProcessEnv = {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NO_COLOR;
  delete childEnv.FORCE_COLOR;
  const child = spawn(process.execPath, [cli, ...args], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const code = await new Promise<number>((resolveExit) => child.once('exit', (value) => resolveExit(value ?? 1)));
  return { code, stdout, stderr };
}

test('CLI blocks unapproved writes and executes an approved real workspace task', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'joymind-e2e-'));
  const workspace = join(directory, 'workspace');
  const db = join(directory, 'joymind.db');
  const script = join(directory, 'script.json');
  await import('node:fs/promises').then(({ mkdir }) => mkdir(workspace));
  await writeFile(
    script,
    JSON.stringify([
      [{ type: 'tool_call', call: { id: 'write-1', name: 'fs.write', arguments: { path: 'result.txt', content: 'Joymind E2E passed' } } }],
      [
        { type: 'text_delta', text: 'File created' },
        { type: 'done', reason: 'stop' },
      ],
    ]),
  );
  const env = { JOYMIND_SCRIPT: script };
  const denied = await execute(['run', 'write result', '--workspace', workspace, '--db', db, '--json'], env);
  expect((await execute(['run', 'write', '--workspace', workspace, '--db', db, '--approve'], env)).code).toBe(3);
  expect(
    denied.stdout
      .trim()
      .split('\n')
      .every((line) => JSON.parse(line)),
  ).toBe(true);
  expect(denied.code, `${denied.stdout}\n${denied.stderr}`).toBe(5);
  await expect(readFile(join(workspace, 'result.txt'), 'utf8')).rejects.toThrow();

  const approved = await execute(
    ['run', 'write result', '--workspace', workspace, '--db', db, '--allow-write', 'result.txt', '--json'],
    env,
  );
  expect(approved.stderr).toBe('');
  expect(approved.code).toBe(0);
  expect(await readFile(join(workspace, 'result.txt'), 'utf8')).toBe('Joymind E2E passed');
  const events = approved.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { type: string });
  expect(events.filter((event) => event.type === 'tool.completed')).toHaveLength(1);

  const history = await execute(['runs', 'list', '--db', db, '--json']);
  expect(history.code).toBe(0);
  const runs = JSON.parse(history.stdout) as Array<{ id: string; status: string }>;
  expect(runs).toHaveLength(2);
  const completed = runs.find(run => run.status === 'completed')!;
  expect(completed).toBeTruthy();
  const file = join(directory, 'support.json');
  const diagnosis = await execute(['diagnose', completed.id, file, '--events', '--db', db, '--json']);
  expect(diagnosis.code, diagnosis.stderr).toBe(0);
  const bundle = await readFile(file, 'utf8');
  expect((JSON.parse(bundle) as { timeline: { type: string }[] }).timeline.some((e) => e.type === 'tool.completed')).toBe(true);
  expect(bundle).not.toContain('result.txt');
  expect(bundle).not.toContain('Joymind E2E passed');
  const review = await execute(['runs','review',completed.id,'--db',db,'--json']);
  expect(review.code, review.stderr).toBe(0);
  expect(JSON.parse(review.stdout).files).toMatchObject([{path:'result.txt', state:'ready', action:'created'}]);
});

test('CLI exposes the extended provider catalog and English runtime output', async () => {
  const listed = await execute(['providers', 'list', '--db', ':memory:', '--json']);
  expect(listed.code, listed.stderr).toBe(0);
  const catalog = JSON.parse(listed.stdout) as Array<{ id: string; models: string[] }>;
  expect(catalog.map((provider) => provider.id)).toEqual(
    expect.arrayContaining(['openai', 'deepseek', 'anthropic', 'gemini', 'moonshot', 'qwen', 'zhipu', 'openai-compatible']),
  );
  expect(catalog.find((provider) => provider.id === 'deepseek')?.models).toEqual(['deepseek-flash', 'deepseek-v4-pro']);

  const run = await execute(['run', 'offline smoke', '--workspace', '.', '--db', ':memory:', '--locale', 'en-US']);
  expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(0);
  expect(run.stdout).toContain('completed:');
  expect(run.stderr).toBe('');
});

test('CLI validates profiles, budgets and strict JSON output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joy-cli-profile-'));
  const args = ['--db', join(dir, 'db'), '--json', 'run', 'profile', '--workspace', dir, '--agent', 'reviewer', '--max-steps'];
  const preview = await execute([...args, '2', '--preview']);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    agent: 'reviewer',
    tools: ['fs.list', 'fs.read', 'fs.search'],
    budget: { maxSteps: 2 },
  });
  expect((await execute([...args, '0'])).code).toBe(3);
  const run = await execute([...args, '2']);
  expect(run.code).toBe(0);
  expect(
    run.stdout
      .trim()
      .split('\n')
      .every((line) => JSON.parse(line)),
  ).toBe(true);
  const report = await execute(['--db', join(dir, 'db'), '--json', 'report']);
  expect(JSON.parse(report.stdout)).toMatchObject({ runs: 1, successRate: 1 });
});
