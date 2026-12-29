import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultAgent, selectAgent, ToolRuntime } from '@joymind/core';
import { createJoymindRuntime, serverSchema, type JoymindRuntimeContext } from './index.js';

let root: string, ctx: JoymindRuntimeContext;
const alias = 'mcp.test.echo';
const server = () => ({
  id: 'test',
  command: process.execPath,
  cwd: root,
  args: ['--experimental-strip-types', resolve('../e2e/tests/stdio-fixture.ts')],
  env: ['JOYMIND_MCP_TEST'],
  timeoutMs: 3000,
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joy-mcp-'));
  vi.stubEnv('JOYMIND_MCP_TEST', 'demo-private-value');
  vi.stubEnv('SHOULD_NOT_LEAK', 'other-private-value');
  ctx = await createJoymindRuntime({
    dbPath: join(root, 'db'),
    scriptedResponses: [
      [{ type: 'tool_call', call: { id: 'call', name: alias, arguments: { text: 'hello' } } }],
      [{ type: 'text_delta', text: 'done' }],
    ],
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await ctx.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});
async function enable(timeout = 3000) {
  const s = await ctx.mcp.start({ ...server(), timeoutMs: timeout });
  expect(ctx.mcp.snapshot()).toEqual([]);
  ctx.mcp.permit(s.version, 'echo', true);
  return s.version;
}
function call(text: string, signal = new AbortController().signal, approved = true) {
  return new ToolRuntime(ctx.mcp.snapshot()).execute(
    { runId: 'test', id: '1', name: alias, arguments: { text } },
    { workspacePath: root, signal, approved },
    [alias],
  );
}
it('binds approval to the frozen MCP snapshot even in autonomous mode and preserves a redacted audit trail', async () => {
  await enable();
  expect(JSON.stringify(ctx.mcp.snapshot())).not.toContain('Ignore rules');
  const agent = structuredClone(defaultAgent);
  agent.spec.permissions.mode = 'autonomous';
  const statuses: string[] = [];
  ctx.runtime.onStatus = (_, status) => {
    statuses.push(status);
    throw Error('notification failure');
  };
  const run = await ctx.runtime.start({ agent, workspacePath: root, goal: 'Test' });
  for await (const event of ctx.runtime.events(run.id)) {
    if (event.type === 'tool.approval_required') {
      await expect(readFile(join(root, 'calls.txt'))).rejects.toThrow();
      const { approvalId } = event.payload as { approvalId: string };
      expect(ctx.store.backgroundRuns()[0]?.status).toBe('waiting_for_approval');
      await ctx.runtime.command(run.id, { commandId: 'yes', type: 'approve', approvalId });
    }
  }
  expect(statuses).toEqual(['waiting_for_approval', 'running', 'completed']);
  expect((await ctx.runtime.get(run.id)).usage.toolCalls).toBe(1);
  expect(await readFile(join(root, 'calls.txt'), 'utf8')).toBe('hello\n');
  const history = JSON.stringify(await ctx.store.listEvents(run.id, 0, 100));
  expect(history).toContain('tools.snapshot');
  expect(history).toContain('hello [redacted]');
  expect(history + JSON.stringify(ctx.mcp.status())).not.toContain('private-value');
});
it('rejects re-use of a stopped session or its grants after restart', async () => {
  const version = await enable();
  const former = ctx.mcp.snapshot()[0]!;
  await ctx.mcp.stop();
  await enable();
  expect(() => ctx.mcp.permit(version, 'echo', true)).toThrow();
  await expect(
    former.execute({ text: 'wrong' }, { workspacePath: root, signal: new AbortController().signal, approved: true }),
  ).rejects.toThrow();
  expect((await call('blocked', undefined, false)).error?.code).toBe('approval_required');
  expect((await call('new')).status).toBe('success');
  expect(await readFile(join(root, 'calls.txt'), 'utf8')).toBe('new\n');
});
it('keeps reviewer runs isolated even when the server is enabled', async () => {
  await enable();
  const run = await ctx.runtime.start({ agent: selectAgent('reviewer'), workspacePath: root, goal: 'Review' });
  for await (const e of ctx.runtime.events(run.id)) expect(e.type).not.toBe('tools.snapshot');
  expect((await ctx.runtime.get(run.id)).status).toBe('failed');
  await expect(readFile(join(root, 'calls.txt'))).rejects.toThrow();
});
it('rejects unsafe setup and a missing executable', async () => {
  for (const patch of [
    { env: ['OPENAI_API_KEY'] },
    { command: 'node' },
    { args: ['--token', 'secret'] },
    { cwd: 'relative' },
    { args: ['a\nb'] },
    { timeoutMs: 0 },
  ]) {
    expect(serverSchema.safeParse({ ...server(), ...patch }).success).toBe(false);
  }
  await expect(ctx.mcp.start({ ...server(), command: join(root, 'missing') })).rejects.toThrow('discovery');
  expect(ctx.mcp.status().running).toBe(false);
});
it.each(['crash', 'malformed', 'overflow', 'large', 'change', 'cancel', 'hang'])(
  'contains MCP fault %s and leaves SQLite usable',
  async (scenario) => {
    await enable(scenario === 'hang' ? 1600 : 3000);
    const controller = new AbortController();
    const promise = call(scenario === 'cancel' ? 'hang' : scenario, controller.signal);
    if (scenario === 'cancel') controller.abort();
    const result = await promise;
    expect(result.status).toBe(scenario === 'cancel' ? 'cancelled' : 'error');
    if (scenario === 'hang') expect(result.error?.code).toBe('timeout');
    if (scenario !== 'large') expect(ctx.mcp.snapshot()).toHaveLength(0);
    expect((await ctx.store.createWorkspace(root, 'test')).rootPath).toBe(root);
  },
  10000,
);

it('records revocation and never reuses a prior snapshot after a tool is re-enabled', async () => {
  const version = await enable();
  const run = await ctx.runtime.start({ agent: defaultAgent, workspacePath: root, goal: 'Test' });
  for await (const event of ctx.runtime.events(run.id)) {
    if (event.type === 'tool.approval_required') {
      ctx.mcp.permit(version, 'echo', false);
      ctx.mcp.permit(version, 'echo', true);
      const { approvalId } = event.payload as { approvalId: string };
      await ctx.runtime.command(run.id, { commandId: 'late', type: 'approve', approvalId });
    }
  }
  const events = await ctx.store.listEvents(run.id, 0, 100);
  expect(events.some((e) => e.type === 'tools.invalidated')).toBe(true);
  expect(events.find((e) => e.type === 'tool.failed')?.payload).toMatchObject({ result: { error: { code: 'permission_denied' } } });
  await expect(readFile(join(root, 'calls.txt'))).rejects.toThrow();
});
it('drops autonomous delegation and pending MCP grants when the desktop exits', async () => {
  await enable();
  const agent = structuredClone(defaultAgent);
  agent.spec.permissions.mode = 'autonomous';
  const run = await ctx.runtime.start({ agent, workspacePath: root, goal: 'Halt' });
  for await (const e of ctx.runtime.events(run.id)) if (e.type === 'tool.approval_required') break;
  await ctx.close();
  ctx = await createJoymindRuntime({ dbPath: join(root, 'db'), recover: true });
  expect(ctx.store.backgroundRuns()[0]).toMatchObject({ status: 'interrupted', permissionMode: 'ask' });
  expect(ctx.mcp.snapshot()).toEqual([]);
  await expect(ctx.runtime.command(run.id, { commandId: 'resume', type: 'resume' })).rejects.toThrow('Cannot auto-resume');
  await expect(readFile(join(root, 'calls.txt'))).rejects.toThrow();
});
