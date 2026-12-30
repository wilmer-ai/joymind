import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { SuperviseRequest } from '@joymind/core';
import { createJoymindRuntime, reviewRun, undoFile, type JoymindRuntimeContext } from './index.js';
const write = (path = 'note.txt', content = 'updated') => [
  { type: 'tool_call' as const, call: { id: 'w', name: 'fs.write', arguments: { path, content } } },
];
const ok = [{ type: 'text_delta' as const, text: 'ok' }];
let dir: string;
let ctx: JoymindRuntimeContext;
const task = (id = 'edit', path = 'note.txt') => ({
  id,
  title: id,
  objective: 'update ' + path,
  agentDefinitionId: 'implementer' as const,
  writePath: path,
  acceptanceCriteria: ['write:' + path],
  budget: { maxTokens: 10000, maxSteps: 3, maxToolCalls: 2, maxWallTimeSeconds: 60 },
});
const request = (): SuperviseRequest => ({
  workspacePath: dir,
  goal: 'Improve docs',
  writePaths: ['note.txt'],
  plan: { version: 1, tasks: [task()] },
});
const filename = () => join(dir, 'note.txt');
const dbPath = () => join(dir, 'run.db');
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jm-merge-'));
  await writeFile(filename(), 'original');
  ctx = await createJoymindRuntime({ dbPath: dbPath(), scriptedResponses: [write(), ok, write('two.txt'), ok] });
});
afterEach(async () => {
  await ctx.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 4 });
});
async function drain(id: string) {
  for await (const page of ctx.runtime.pages(id)) void page;
  return ctx.runtime.graph(id);
}
async function pending(id: string) {
  return vi.waitFor(
    async () => {
      const view = await ctx.runtime.graph(id);
      expect(view.root.status, JSON.stringify(view.tasks)).toBe('running');
      const offer = view.merges.find((m) => m.state === 'pending');
      expect(offer, JSON.stringify(view.tasks)).toBeDefined();
      return offer!;
    },
    { timeout: 3000 },
  );
}
const approve = (offer: Awaited<ReturnType<typeof pending>>) =>
  ctx.runtime.command(offer.runId, { type: 'approve', approvalId: offer.approvalId, commandId: randomUUID() });
it('requires exact grants, a separate check per target and bounded write authority', async () => {
  const r = request();
  await expect(ctx.runtime.supervise({ ...r, writePaths: [] })).rejects.toThrow(/grant/);
  for (const extra of [
    { alternatives: ['again'] },
    { acceptanceCriteria: ['contains:ok'] },
    { agentDefinitionId: 'reviewer' as const },
    { writePath: '../escape' },
  ]) {
    await expect(ctx.runtime.supervise({ ...r, plan: { version: 1, tasks: [{ ...task(), ...extra }] } })).rejects.toThrow();
  }
  await expect(
    ctx.runtime.supervise({ ...r, plan: { version: 1, tasks: [task(), { ...task('other'), objective: 'other change' }] } }),
  ).rejects.toThrow(/Conflicting/);
  await expect(ctx.runtime.supervise({ ...r, model: { provider: 'ollama', model: 'local' } })).rejects.toThrow(/read-only/);
  const root = await ctx.runtime.supervise({ ...r, writePaths: ['other'], plan: { version: 1, tasks: [task('wrong', 'other')] } });
  expect((await drain(root.id)).tasks[0]?.reason).toBe('permission_denied');
  expect(await readFile(filename(), 'utf8')).toBe('original');
});
it('stages single-use proposals, serializes writers, merges exactly once and supports undo', async () => {
  const root = await ctx.runtime.supervise({
    ...request(),
    writePaths: ['note.txt', 'two.txt'],
    plan: { version: 1, tasks: [task(), task('two', 'two.txt')] },
  });
  const offer = await pending(root.id);
  expect(offer).toMatchObject({ taskId: 'edit', source: 'implementer', path: 'note.txt', diff: expect.stringContaining('+updated') });
  expect((await ctx.runtime.graph(root.id)).runs).toHaveLength(2);
  expect(await readFile(filename(), 'utf8')).toBe('original');
  await expect(
    ctx.runtime.command(offer.runId, { type: 'approve', commandId: randomUUID(), approvalId: offer.approvalId, sameFile: true }),
  ).rejects.toThrow();
  await approve(offer);
  await expect(approve(offer)).rejects.toThrow();
  const second = await pending(root.id);
  expect(second.taskId).toBe('two');
  await approve(second);
  const graph = await drain(root.id);
  expect(graph.root.status).toBe('completed');
  expect(graph.root.usage.toolCalls).toBe(2);
  expect(graph.merges.map((m) => m.state)).toEqual(['applied', 'applied']);
  const review = await reviewRun(ctx, offer.runId);
  expect(review.files[0]?.state).toBe('ready');
  await undoFile(ctx, offer.runId, review.files[0]!.id);
  expect(await readFile(filename(), 'utf8')).toBe('original');
  expect((await ctx.runtime.graph(root.id)).merges[0]?.state).toBe('restored');
});
it('preserves external changes after a stale diff even with approval', async () => {
  const root = await ctx.runtime.supervise(request());
  const offer = await pending(root.id);
  await writeFile(filename(), 'external edit');
  await approve(offer);
  const graph = await drain(root.id);
  expect(graph.merges[0]?.state).toBe('conflict');
  expect(graph.root.status).toBe('failed');
  expect(await readFile(filename(), 'utf8')).toBe('external edit');
});
it.each(['reject', 'cancel'])('discards a proposal on %s and prevents a late approval', async (action) => {
  const root = await ctx.runtime.supervise(request());
  const offer = await pending(root.id);
  if (action === 'reject')
    await ctx.runtime.command(offer.runId, { type: 'reject', approvalId: offer.approvalId, commandId: randomUUID() });
  else await ctx.runtime.command(root.id, { type: 'cancel', commandId: randomUUID() });
  const graph = await drain(root.id);
  expect(graph.root.status).toBe(action === 'reject' ? 'failed' : 'cancelled');
  expect((await ctx.store.getApproval(offer.approvalId)).decision).toBe('rejected');
  await expect(approve(offer)).rejects.toThrow();
  expect(await readFile(filename(), 'utf8')).toBe('original');
});

it.each(['merge.prepared', 'tool.completed'])(
  'reconciles an abrupt exit near %s without resending a write',
  async (phase) => {
    const program = `
  import {createJoymindRuntime} from './dist/index.js';
  import {setTimeout as sleep} from 'node:timers/promises';
  const c=await createJoymindRuntime({dbPath:process.argv[1],scriptedResponses:[JSON.parse(process.argv[2])]});
  const commit=c.store.commit.bind(c.store);
  c.store.commit=async (...args)=>{
    const stop=args[3].some(e=>e.type===process.argv[4]);
    if(stop&&process.argv[4]==='tool.completed')process.exit(31);
    const result=await commit(...args);
    if(stop)process.exit(31);
    return result;
  };
  const root=await c.runtime.supervise(JSON.parse(process.argv[3]));
  console.log(root.id);
  for(let i=0;i<100;i++){
    const m=(await c.runtime.graph(root.id)).merges[0];
    if(m?.state==='pending'){
      await c.runtime.command(m.runId,{type:'approve',commandId:crypto.randomUUID(),approvalId:m.approvalId});
      break;
    }
    await sleep(10);
  }
  for await(const page of c.runtime.pages(root.id))void page;
 `;
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', program, dbPath(), JSON.stringify(write()), JSON.stringify(request()), phase],
      { timeout: 12000, encoding: 'utf8' },
    );
    expect(child.status, child.stderr).toBe(31);
    const id = child.stdout.trim();
    await ctx.runtime.recoverInterrupted(id);
    await ctx.runtime.command(id, { type: 'resume', commandId: randomUUID() });
    const graph = await drain(id);
    expect(graph.root.status).toBe('failed');
    const offer = graph.merges[0]!;
    expect((await readdir(dir)).filter((file) => file.startsWith('.joymind-write-'))).toEqual([]);
    const changed = phase === 'tool.completed';
    expect(offer.state).toBe(changed ? 'applied' : 'unchanged');
    expect(await readFile(filename(), 'utf8')).toBe(changed ? 'updated' : 'original');
    if (changed) {
      const review = await reviewRun(ctx, offer.runId);
      expect(review.files[0]?.state).toBe('ready');
      await undoFile(ctx, offer.runId, review.files[0]!.id);
      expect(await readFile(filename(), 'utf8')).toBe('original');
    }
  },
  20000,
);
it('cancels the root after the checkpoint is durable but before replacement', async () => {
  const root = await ctx.runtime.supervise(request());
  const offer = await pending(root.id);
  const commit = ctx.store.commit.bind(ctx.store);
  let cancelled = false;
  ctx.store.commit = async (...args) => {
    const result = await commit(...args);
    if (args[3].some((e) => e.type === 'merge.prepared')) {
      cancelled = true;
      await ctx.runtime.command(root.id, { type: 'cancel', commandId: randomUUID() });
    }
    return result;
  };
  await approve(offer);
  const view = await drain(root.id);
  expect(cancelled).toBe(true);
  expect(view.runs.map((r) => r.status)).toEqual(['cancelled', 'cancelled']);
  expect(view.merges[0]?.state).toBe('cancelled');
  expect(await readFile(filename(), 'utf8')).toBe('original');
  expect((await readdir(dir)).filter((f) => f.startsWith('.joymind-write-'))).toEqual([]);
});

it('allows exactly one competing proposal across independent databases', async () => {
  const second = await createJoymindRuntime({ dbPath: ':memory:', scriptedResponses: [write('note.txt', 'second'), ok] });
  try {
    const a = await ctx.runtime.supervise(request());
    const b = await second.runtime.supervise(request());
    const first = await pending(a.id);
    const other = await vi.waitFor(
      async () => {
        const m = (await second.runtime.graph(b.id)).merges[0];
        expect(m?.state).toBe('pending');
        return m!;
      },
      { timeout: 3000 },
    );
    await Promise.all([
      approve(first),
      second.runtime.command(other.runId, { type: 'approve', approvalId: other.approvalId, commandId: randomUUID() }),
    ]);
    const left = await drain(a.id);
    for await (const page of second.runtime.pages(b.id)) void page;
    const right = await second.runtime.graph(b.id);
    expect([left.merges[0]?.state, right.merges[0]?.state].sort()).toEqual(['applied', 'conflict']);
    expect(await readFile(filename(), 'utf8')).toBe(left.root.status === 'completed' ? 'updated' : 'second');
  } finally {
    await second.close();
  }
});

it('invalidates a pending approval when the child deadline expires', async () => {
  const root = await ctx.runtime.supervise({
    ...request(),
    plan: { version: 1, tasks: [{ ...task(), budget: { ...task().budget, maxWallTimeSeconds: 1 } }] },
  });
  const offer = await pending(root.id);
  const view = await drain(root.id);
  expect(view.root.status).toBe('failed');
  expect((await ctx.store.getApproval(offer.approvalId)).decision).toBe('rejected');
  await expect(approve(offer)).rejects.toThrow();
  expect(await readFile(filename(), 'utf8')).toBe('original');
});
