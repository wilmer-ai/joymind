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

test('CLI supervises a read-only graph and reopens its audit trail by child ID', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joymind-graph-'));
  const db = join(dir, 'runs.db');
  const script = join(dir, 'provider.json');
  const plan = join(dir, 'plan.json');
  await writeFile(join(dir, 'input.txt'), 'ticket-314');
  await writeFile(
    script,
    JSON.stringify([
      [{ type: 'tool_call', call: { id: 'r', name: 'fs.read', arguments: { path: 'input.txt' } } }],
      [{ type: 'text_delta', text: 'found ticket-314' }],
      [{ type: 'text_delta', text: 'verified' }],
    ]),
  );
  const budget = { maxSteps: 3, maxToolCalls: 1, maxTokens: 10000, maxWallTimeSeconds: 60 };
  await writeFile(
    plan,
    JSON.stringify({
      version: 1,
      tasks: [
        {
          id: 'a',
          title: 'Review',
          objective: 'Read input.txt',
          budget,
          acceptanceCriteria: ['read:input.txt', 'evidence:ticket-314'],
        },
        {
          id: 'b',
          title: 'Check',
          objective: 'Check supplied report',
          budget,
          dependsOn: ['a'],
          inputsFrom: ['a'],
          acceptanceCriteria: ['contains:verified'],
        },
      ],
    }),
  );
  const result = await execute(['supervise', 'inspect', '--workspace', dir, '--plan', plan, '--db', db, '--json'], {
    JOYMIND_SCRIPT: script,
  });
  expect(result.code, result.stdout + result.stderr).toBe(0);
  const view = JSON.parse(result.stdout);
  expect(view.root.usage).toMatchObject({ steps: 3, toolCalls: 1 });
  const child = view.tasks[1].runId;
  const reopened = await execute(['runs', 'graph', child, '--db', db, '--json']);
  expect(JSON.parse(reopened.stdout)).toEqual(view);
  expect((await execute(['runs', 'resume-graph', child, '--db', db, '--json'])).code).toBe(3);
});

test('CLI resumes a crashed executor without replaying an uncertain request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joymind-crash-'));
  const db = join(dir, 'runs.db'),
    script = join(dir, 'provider.json'),
    plan = join(dir, 'plan.json'),
    config = join(dir, 'config.json');
  const budget = { maxSteps: 2, maxToolCalls: 1, maxTokens: 8000, maxWallTimeSeconds: 120 };
  await writeFile(config, JSON.stringify({ limits: { maxParallelRuns: 1 } }));
  await writeFile(
    plan,
    JSON.stringify({
      version: 1,
      tasks: ['a', 'b', 'c'].map((id) => ({
        id,
        title: id,
        objective: 'inspect ' + id,
        budget,
        acceptanceCriteria: ['contains:done-' + id],
      })),
    }),
  );
  await writeFile(script, JSON.stringify([[{ type: 'text_delta', text: 'done-a' }], [{ type: 'delay', delayMs: 90000 }]]));
  const args = ['--db', db, '--json'];
  const env = { JOYMIND_SCRIPT: script };
  const child = spawn(
    process.execPath,
    [cli, 'supervise', 'test', '--workspace', dir, '--plan', plan, '--config', config, '--db', db],
    { env: { ...process.env, ...env } },
  );
  const exit = new Promise<void>((resolve) => child.once('close', () => resolve()));
  let progress = '';
  let root: string;
  child.stderr.on('data', (chunk: Buffer) => {
    progress += chunk.toString();
  });
  try {
    await expect.poll(() => progress, { timeout: 10000 }).toContain('b task.running');
    root = /Supervisor ([0-9a-f-]+)/.exec(progress)![1]!;
    const before = JSON.parse((await execute(['runs', 'graph', root, ...args])).stdout);
    const events = await execute(['runs', 'events', before.tasks[1].runId, ...args]);
    expect(events.stdout).toContain('model.requested');
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  await writeFile(script, JSON.stringify([[{ type: 'text_delta', text: 'done-c' }]]));
  const result = await execute(['runs', 'resume-graph', root, ...args], env);
  expect(result.code, result.stderr).toBe(1);
  const view = JSON.parse(result.stdout) as {root:{status:string};runs:unknown[];tasks:{status:string;reason?:string}[]};
  expect(view.runs).toHaveLength(4);
  expect(view.tasks.map((t: { status: string }) => t.status)).toEqual(['succeeded', 'failed', 'succeeded']);
  expect(view.root.status).toBe('failed');
  expect(view.tasks[1]?.reason).toBe('interrupted');
});

test('Super Agent CLI binds a merge to a single child and approval across processes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joymind-cli-merge-'));
  const db = join(dir, 'runs.db'),
    script = join(dir, 'provider.json'),
    plan = join(dir, 'plan.json'),
    config = join(dir, 'config.json');
  const budget = { maxSteps: 3, maxToolCalls: 1, maxTokens: 8000, maxWallTimeSeconds: 60 };
  await writeFile(config, JSON.stringify({ writePaths: ['edit.txt'] }));
  await writeFile(
    plan,
    JSON.stringify({
      version: 1,
      tasks: [
        {
          id: 'update',
          title: 'update',
          objective: 'Update edit.txt',
          budget,
          agentDefinitionId: 'implementer',
          writePath: 'edit.txt',
          acceptanceCriteria: ['write:edit.txt'],
        },
      ],
    }),
  );
  await writeFile(
    script,
    JSON.stringify([
      [{ type: 'tool_call', call: { id: 'w', name: 'fs.write', arguments: { path: 'edit.txt', content: 'approved' } } }],
      [{ type: 'text_delta', text: 'updated' }],
    ]),
  );
  const args = ['--db', db, '--json'];
  const child = spawn(
    process.execPath,
    [cli, 'supervise', 'Change document', '--workspace', dir, '--plan', plan, '--config', config, ...args],
    { env: { ...process.env, JOYMIND_SCRIPT: script } },
  );
  const exit = new Promise<number | null>((resolve) => child.once('close', resolve));
  let output = '',
    errors = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    errors += chunk.toString();
  });
  try {
    await expect.poll(() => errors, { timeout: 10000 }).toContain('"type":"merge.pending"');
    const request = JSON.parse(errors.split('\n').find((line) => line.startsWith('{"type":"merge.pending"'))!);
    expect(request.rootGoal).toBe('Change document');
    const graph = JSON.parse((await execute(['runs', 'graph', request.rootId, ...args])).stdout);
    expect(graph.merges[0].diff).toContain('+approved');
    await expect(readFile(join(dir, 'edit.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await execute(['runs', 'merge', request.rootId, request.approvalId, '--approve', ...args])).code).toBe(3);
    const approved = await execute(['runs', 'merge', request.runId, request.approvalId, '--approve', ...args]);
    expect(approved.code, approved.stderr).toBe(0);
    expect(await exit, errors).toBe(0);
    expect(JSON.parse(output).merges[0].state).toBe('applied');
    expect(await readFile(join(dir, 'edit.txt'), 'utf8')).toBe('approved');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});
