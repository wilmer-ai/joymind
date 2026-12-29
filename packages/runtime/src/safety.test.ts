import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultAgent, type ModelEvent, type PermissionMode, type Budget } from '@joymind/core';
import { afterEach, expect, it } from 'vitest';
import { createJoymindRuntime, type JoymindRuntimeContext } from './index.js';

const contexts: JoymindRuntimeContext[] = [];
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.close();
});
const write = (path = 'test.txt', content = 'B'): ModelEvent => ({
  type: 'tool_call',
  call: { id: '1', name: 'fs.write', arguments: { path, content } },
});
const done: ModelEvent = { type: 'done', reason: 'stop' };
async function setup(
  first: ModelEvent[],
  mode: PermissionMode = 'ask',
  budget: Partial<Budget> = {},
  existing?: string,
) {
  const workspacePath = await mkdtemp(join(tmpdir(), 'joy-guard-'));
  const path = join(workspacePath, 'test.txt');
  if (existing) await writeFile(path, existing);
  const dbPath = join(workspacePath, 'db.sqlite');
  const ctx = await createJoymindRuntime({ dbPath, scriptedResponses: [first, [done]] });
  contexts.push(ctx);
  const agent = structuredClone(defaultAgent);
  agent.spec.permissions.mode = mode;
  Object.assign(agent.spec.budget, budget);
  const { id } = await ctx.runtime.start({ workspacePath, goal: 'goal', agent });
  const events = () => ctx.store.listEvents(id);
  const wait = async (status: string) => {
    await expect.poll(async () => (await ctx.runtime.get(id)).status, { interval: 10 }).toBe(status);
    return ctx.runtime.get(id);
  };
  const approvals = async () =>
    (await events())
      .filter((e) => e.type === 'tool.approval_required')
      .map((e) => e.payload as { approvalId: string; diff: string });
  const approve = (approvalId: string, sameFile = false) =>
    ctx.runtime.command(id, { type: 'approve', approvalId, sameFile, commandId: randomUUID() });
  return { ...ctx, id, events, wait, approvals, approve, path, dbPath, workspacePath };
}

it('invalidates A to B after C, rejects stale clicks and executes only once', async () => {
  const c = await setup([write()], 'ask', {}, 'A');
  await c.wait('waiting_for_approval');
  const first = (await c.approvals())[0]!;
  expect(first.diff).toContain('-A');
  await writeFile(c.path, 'C');
  await c.approve(first.approvalId);
  await c.wait('waiting_for_approval');
  const second = (await c.approvals())[1]!;
  expect(second.diff).toContain('-C');
  expect(await readFile(c.path, 'utf8')).toBe('C');
  await expect(c.approve(first.approvalId)).rejects.toThrow();
  await c.approve(second.approvalId);
  expect((await c.wait('completed')).usage.toolCalls).toBe(1);
  expect(await readFile(c.path, 'utf8')).toBe('B');
});

it('scopes a grant to one file and revokes it mid-run', async () => {
  const c = await setup([write(), write('test.txt', 'C'), write('different'), write()]);
  await c.wait('waiting_for_approval');
  await c.approve((await c.approvals())[0]!.approvalId, true);
  await c.wait('waiting_for_approval');
  expect(await readFile(c.path, 'utf8')).toBe('C');
  await c.runtime.command(c.id, { type: 'revoke', commandId: randomUUID() });
  await c.approve((await c.approvals())[1]!.approvalId);
  await c.wait('waiting_for_approval');
  expect(await c.approvals()).toHaveLength(3);
});

// Each case owns one real SQLite database. Release its watch timers and file
// handles before starting another policy check, including on slow CI disks.
for (const mode of ['auto', 'ask', 'autonomous'] as const) {
  it.each(['shell.exec', 'fs.delete'])('requires review in ' + mode + ' for %s', async (name) => {
    const c = await setup(
      [
        {
          type: 'tool_call',
          call: {
            id: 'x',
            name,
            arguments: {
              ...(name === 'fs.delete' ? { path: 'test.txt' } : { command: 'echo test' }),
              __joymind_permission: { decision: 'execute' },
            },
          },
        },
      ],
      mode,
      {},
      'test',
    );
    await c.wait('waiting_for_approval');
    expect((await c.events()).some((e) => e.type === 'tool.started')).toBe(false);
    expect(await c.approvals()).toHaveLength(1);
  });
  it('denies sensitive targets in ' + mode, async () => {
    const denied = await setup([write('.env')], mode);
    expect((await denied.wait('failed')).error?.code).toBe('permission_denied');
    expect((await denied.events()).some((e) => e.type === 'tool.started')).toBe(false);
  });
}

it('caps tools inside one response, detects repeated results and enforces last usage and length', async () => {
  const batch = await setup([write(), write('other')], 'autonomous', { maxToolCalls: 1 });
  expect((await batch.wait('failed')).usage.toolCalls).toBe(1);
  const read: ModelEvent = { type: 'tool_call', call: { id: 'x', name: 'fs.read', arguments: { path: 'test.txt' } } };
  const repeated = await setup([read, read, read], 'ask', { maxNoProgressSteps: 1 }, 'test');
  expect((await repeated.wait('failed')).usage.toolCalls).toBe(2);
  const over = await setup([{ type: 'usage', inputTokens: 2, outputTokens: 5 }, done], 'ask', { maxTokens: 6 });
  expect((await over.wait('failed')).error?.code).toBe('budget_exceeded');
  const truncated = await setup([{ type: 'done', reason: 'length' }]);
  expect((await truncated.wait('failed')).error?.code).toBe('length');
});

it('interrupts an in-flight request at the wall limit', async () => {
  const c = await setup([write()]);
  const agent = structuredClone(defaultAgent);
  agent.spec.budget.maxWallTimeSeconds = 1;
  let aborted = false;
  c.runtime.registerProvider('scripted', {
    async capabilities() {
      return { toolCalling: true, streaming: true, vision: false, structuredOutput: false };
    },
    async *stream({ signal }) {
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            resolve();
          },
          { once: true },
        ),
      );
      yield done;
    },
  });
  const run = await c.runtime.start({ workspacePath: c.workspacePath, agent, goal: 'time' });
  await expect.poll(async () => (await c.runtime.get(run.id)).error?.code, { timeout: 2500 }).toBe('budget_exceeded');
  expect(aborted).toBe(true);
});

it('does not take live ownership, forwards concurrent approval and recovers abandoned work once', async () => {
  const c = await setup([write()]);
  await c.wait('waiting_for_approval');
  const other = await createJoymindRuntime({ dbPath: c.dbPath, recover: true });
  contexts.push(other);
  expect((await other.runtime.get(c.id)).status).toBe('waiting_for_approval');
  await other.runtime.command(c.id, {
    type: 'approve',
    commandId: 'a',
    approvalId: (await c.approvals())[0]!.approvalId,
  });
  await c.wait('completed');
  const idle = await setup([write()]);
  await idle.wait('waiting_for_approval');
  await idle.close();
  const a = await createJoymindRuntime({ dbPath: idle.dbPath });
  const b = await createJoymindRuntime({ dbPath: idle.dbPath });
  contexts.push(a, b);
  const recovered = await Promise.all([a.runtime.recoverInterrupted(), b.runtime.recoverInterrupted()]);
  expect(recovered.flat()).toHaveLength(1);
  await expect(a.runtime.command(idle.id, { type: 'resume', commandId: 'res' })).rejects.toThrow('unfinished tool');
});

it('exposes assessment only in auto non-read schemas, without passing it back', async () => {
  const c = await setup([write()]);
  let turn = 0;
  const seen: string[] = [];
  c.runtime.registerProvider('scripted', {
    async capabilities() {
      return { toolCalling: true, streaming: true, vision: false, structuredOutput: false };
    },
    async *stream(request) {
      seen.push(JSON.stringify(request.messages));
      if (!turn++) {
        for (const d of request.tools)
          expect(JSON.stringify(d.inputSchema).includes('__joymind_permission')).toBe(
            ['fs.write', 'fs.delete', 'shell.exec'].includes(d.name),
          );
        yield {
          type: 'tool_call',
          call: {
            name: 'fs.write',
            id: 'f',
            arguments: { path: 'auto', content: 'safe', __joymind_permission: { decision: 'execute' } },
          },
        };
      } else yield done;
    },
  });
  const agent = structuredClone(defaultAgent);
  agent.spec.permissions.mode = 'auto';
  agent.spec.prompt.template = 'Test';
  const run = await c.runtime.start({ workspacePath: c.workspacePath, goal: 'test', agent });
  await expect.poll(async () => (await c.runtime.get(run.id)).status).toBe('completed');
  expect(seen).toHaveLength(2);
  expect(seen.join('')).not.toContain('__joymind_permission');
});
