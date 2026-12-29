import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { it, expect, afterEach, vi } from 'vitest';
import { selectAgent, type ModelProvider, type ModelRequest, type SuperviseRequest } from '@joymind/core';
import {
  backupDatabase,
  restoreDatabase,
  createBuiltinTools,
  createJoymindRuntime,
  DefaultAgentRuntime,
  MemoryRunStore,
  ScriptedProvider,
  type JoymindRuntimeContext,
} from './index.js';

const budget = { maxTokens: 12000, maxToolCalls: 2, maxWallTimeSeconds: 60, maxSteps: 4 };
const task = (id: string) => ({ id, title: id, objective: 'inspect ' + id, acceptanceCriteria: ['contains:ok'], budget });
const plan = (...tasks: NonNullable<SuperviseRequest['plan']>['tasks']) => ({ version: 1 as const, tasks });
const text = (value: string) => [{ type: 'text_delta' as const, text: value }];
let dir: string;
let ctx: JoymindRuntimeContext;
async function setup(scriptedResponses: ConstructorParameters<typeof ScriptedProvider>[0] = []) {
  dir = await mkdtemp(join(tmpdir(), 'joymind-dag-'));
  ctx = await createJoymindRuntime({ dbPath: join(dir, 'state.db') });
  ctx.runtime.registerProvider('scripted', new ScriptedProvider(scriptedResponses));
  return { workspacePath: dir, goal: 'PRIVATE PARENT CONVERSATION' };
}
afterEach(async () => {
  await ctx.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});
async function settled(id: string, runtime = ctx.runtime) {
  for await (const page of runtime.pages(id)) void page;
  return runtime.graph(id);
}
const pricing = { inputPerMillion: 1, outputPerMillion: 2, maxCostUsd: 2 };
function provider(answer: (r: ModelRequest) => string, delay = 0) {
  return {
    capabilities: async () => ({ streaming: true, toolCalling: true, structuredOutput: false, vision: false }),
    async *stream(r) {
      const result = answer(r);
      if (delay) await sleep(delay, undefined, { signal: r.signal });
      yield { type: 'text_delta' as const, text: result };
      yield { type: 'usage' as const, inputTokens: 10, outputTokens: 5 };
    },
  } satisfies ModelProvider;
}

it('transfers only explicit inputs and audits multi-level usage without double counting', async () => {
  const request = await setup();
  const requests: ModelRequest[] = [];
  ctx.runtime.registerProvider(
    'scripted',
    provider((r) => {
      requests.push(r);
      return 'ok ' + requests.length;
    }),
  );
  const run = await ctx.runtime.supervise({
    ...request,
    pricing,
    plan: plan(
      { ...task('group'), tools: ['fs.read'], budget: { ...budget, maxTokens: 24000, maxSteps: 8, maxToolCalls: 4 } },
      { ...task('a'), parentId: 'group' },
      { ...task('b'), parentId: 'group', dependsOn: ['a'], inputsFrom: ['a'] },
      { ...task('c'), dependsOn: ['group'] },
    ),
  });
  const view = await settled(run.id);
  expect(view.root.status).toBe('completed');
  expect(view.runs).toHaveLength(5);
  const [group, a, b] = view.tasks;
  expect(view.runs.find((r) => r.id === a?.runId)).toMatchObject({
    parentRunId: group?.runId,
    rootRunId: run.id,
    sessionId: run.sessionId,
  });
  expect(group?.results[0]?.usage.steps).toBe(2);
  expect(view.root.usage).toMatchObject({ steps: 3, inputTokens: 30, outputTokens: 15, estimatedCostUsd: 0.00006 });
  expect((await ctx.runtime.report()).usage.steps).toBe(3);
  expect(requests[0]?.tools.map((t) => t.name)).toEqual(['fs.read']);
  expect(JSON.stringify(requests)).not.toContain(request.goal);
  expect(JSON.stringify(requests[1])).toContain('ok 1');
  expect(JSON.stringify(requests[2])).not.toContain('ok 1');
  const events = await ctx.store.listEvents(b!.runId!);
  expect(events.find((e) => e.type === 'subagent.assigned')?.payload).toMatchObject({
    inputs: [{ source: a!.runId, id: a!.results[0]!.artifactId, checksum: a!.results[0]!.checksum }],
  });
  expect((await ctx.runtime.graph(b!.runId!)).tasks).toEqual(view.tasks);
  await expect(ctx.runtime.start({ ...request, agent: selectAgent('reviewer'), parentRunId: run.id })).rejects.toThrow(/supervise/);
});

it('clips and redacts explicit artifacts while refusing cross-workspace and checkpoint inputs', async () => {
  const request = await setup([text('ok')]);
  const parent = await ctx.runtime.supervise({ ...request, plan: plan(task('a')) });
  const source = (await settled(parent.id)).tasks[0]!.runId!;
  const secret = 'sensitive-string-31415';
  ctx.runtime.protectCredential(secret);
  const input = await ctx.store.saveOutput(source, 'test', secret + 'a'.repeat(8000) + 'end123');
  const hidden = await ctx.store.saveOutput(source, 'checkpoint/x', 'hidden');
  const requests: ModelRequest[] = [];
  ctx.runtime.registerProvider(
    'scripted',
    provider((r) => {
      requests.push(r);
      return 'ok';
    }),
  );
  const execute = async (id: string, path = dir) =>
    settled(
      (
        await ctx.runtime.supervise({
          ...request,
          workspacePath: path,
          allowedArtifactIds: [id],
          plan: plan({ ...task('x'), inputArtifactIds: [id] }),
        })
      ).id,
    );
  const passed = await execute(input.id);
  expect(passed.root.status).toBe('completed');
  expect((await execute(hidden.id)).root.status).toBe('failed');
  expect((await execute(input.id, tmpdir())).root.status).toBe('failed');
  expect(requests).toHaveLength(1);
  const received = JSON.stringify(requests[0]);
  expect(received).not.toContain(secret);
  expect(received).toContain('[redacted]');
  expect(received).toContain('end123');
  expect(received).not.toContain('a'.repeat(4096));
  const audit = JSON.stringify(await ctx.store.listEvents(passed.tasks[0]!.runId!));
  expect(audit).not.toContain(secret);
  expect(audit).toContain('"truncated":true');
});

it('rejects unauthorized calls and unsupported evidence, blocking only dependent tasks', async () => {
  const request = await setup([
    [{ type: 'tool_call', call: { id: 'w', name: 'fs.write', arguments: { path: 'no', content: 'x' } } }],
    text('ok fake'),
    text('ok'),
  ]);
  const run = await ctx.runtime.supervise({
    ...request,
    limits: { maxParallelRuns: 1 },
    plan: plan(task('a'), { ...task('b'), dependsOn: ['a'] }, { ...task('c'), acceptanceCriteria: ['evidence:fake'] }, task('d')),
  });
  const view = await settled(run.id);
  expect(view.tasks.map((t) => t.status)).toEqual(['failed', 'blocked', 'failed', 'succeeded']);
  expect(view.tasks[0]?.reason).toBe('permission_denied');
  await expect(readFile(join(dir, 'no'))).rejects.toThrow();
  expect(view.tasks[2]?.results[0]?.checks[0]?.passed).toBe(false);
  expect(view.root.status).toBe('failed');
});

it('charges model planning and bounded replanning and stops on a repeated result', async () => {
  const generated = plan({ ...task('a'), alternatives: ['second approach', 'third approach'] });
  const request = await setup([text(JSON.stringify(generated)), text('wrong'), text('wrong'), text('ok')]);
  const view = await settled((await ctx.runtime.supervise(request)).id);
  expect(view.root.usage.steps).toBe(3);
  expect(view.planning.steps).toBe(1);
  expect(view.tasks[0]?.reason).toBe('No progress');
  expect(view.tasks[0]?.results).toHaveLength(2);
  const types = (await ctx.store.listEvents(view.root.id)).map((e) => e.type);
  expect(types.filter((t) => t === 'supervisor.replanned')).toHaveLength(1);
  expect(types).toContain('supervisor.intervention');
});

it('accepts the next verified attempt and keeps both artifacts', async () => {
  const request = await setup([text('wrong'), text('ok')]);
  const view = await settled(
    (await ctx.runtime.supervise({ ...request, plan: plan({ ...task('a'), alternatives: ['better approach'] }) })).id,
  );
  expect(view.root.status).toBe('completed');
  expect(new Set(view.tasks[0]?.results.map((r) => r.artifactId)).size).toBe(2);
  expect(view.root.usage.steps).toBe(2);
});

it('refuses invalid generated plans and accounts for planning before reservation', async () => {
  const request = await setup([text('not json'), text(JSON.stringify(plan(task('a'))))]);
  for (let n = 0; n < 2; n++) {
    const view = await settled((await ctx.runtime.supervise({ ...request, budget })).id);
    expect(view.root.status).toBe('failed');
    expect(view.runs).toHaveLength(1);
    expect(view.root.usage.steps).toBe(1);
    expect((await ctx.store.listEvents(view.root.id)).map((e) => e.type)).toContain('supervisor.intervention');
  }
});

it('limits concurrent work across roots sharing one provider', async () => {
  const request = await setup();
  let active = 0,
    peak = 0;
  const model = provider(() => 'ok', 25);
  ctx.runtime.registerProvider('scripted', {
    ...model,
    async *stream(r) {
      peak = Math.max(peak, ++active);
      try {
        yield* model.stream(r);
      } finally {
        active--;
      }
    },
  });
  const views = await Promise.all(
    [1, 2].map(async () =>
      settled(
        (
          await ctx.runtime.supervise({
            ...request,
            limits: { providerConcurrency: 2, maxParallelRuns: 3 },
            plan: plan(task('a'), task('b'), task('c')),
          })
        ).id,
      ),
    ),
  );
  expect(peak).toBe(2);
  expect(views.every((v) => v.root.status === 'completed' && v.runs.length === 4)).toBe(true);
});

it('cancels live descendants and queued siblings from a second executor', async () => {
  const request = await setup();
  let started = 0;
  ctx.runtime.registerProvider(
    'scripted',
    provider(() => {
      started++;
      return 'ok';
    }, 60000),
  );
  const run = await ctx.runtime.supervise({
    ...request,
    limits: { maxParallelRuns: 1 },
    plan: plan(task('a'), { ...task('b'), parentId: 'a' }, { ...task('c'), dependsOn: ['a'] }),
  });
  await vi.waitFor(() => expect(started).toBe(1));
  const peer = await createJoymindRuntime({ dbPath: join(dir, 'state.db'), recover: true });
  try {
    await peer.runtime.command(run.id, { type: 'cancel', commandId: randomUUID() });
    const view = await settled(run.id);
    expect(view.runs).toHaveLength(3);
    expect(view.runs.every((r) => r.status === 'cancelled')).toBe(true);
    expect(view.tasks.every((t) => t.status === 'cancelled')).toBe(true);
  } finally {
    await peer.close();
  }
});

it('recovers in a new executor without replaying completed or uncertain calls', async () => {
  const request = await setup([text('ok'), [{ type: 'delay', delayMs: 60000 }]]);
  const run = await ctx.runtime.supervise({ ...request, limits: { maxParallelRuns: 1 }, plan: plan(task('a'), task('b'), task('c')) });
  await vi.waitFor(async () => {
    const task = (await ctx.runtime.graph(run.id)).tasks[1]!;
    expect(task.status).toBe('running');
    expect((await ctx.store.listEvents(task.runId!)).some((e) => e.type === 'model.requested')).toBe(true);
  });
  await ctx.close();
  ctx = await createJoymindRuntime({ dbPath: join(dir, 'state.db'), recover: true, scriptedResponses: [text('ok')] });
  const command = { type: 'resume' as const, commandId: randomUUID() };
  await ctx.runtime.command(run.id, command);
  await ctx.runtime.command(run.id, command);
  const view = await settled(run.id);
  expect(view.runs).toHaveLength(4);
  expect(view.tasks.map((t) => t.status)).toEqual(['succeeded', 'failed', 'succeeded']);
  expect(view.root.status).toBe('failed');
});

it('uses the same projection and read evidence on the in-memory store', async () => {
  const request = await setup();
  await writeFile(join(dir, 'sample.txt'), 'verified');
  const runtime = new DefaultAgentRuntime({
    store: new MemoryRunStore(),
    providers: {
      scripted: new ScriptedProvider([
        [{ type: 'tool_call', call: { id: 'r', name: 'fs.read', arguments: { path: 'sample.txt' } } }],
        text('verified'),
      ]),
    },
    tools: createBuiltinTools(),
  });
  const run = await runtime.supervise({
    ...request,
    plan: plan({ ...task('a'), acceptanceCriteria: ['read:sample.txt', 'evidence:verified'] }),
  });
  const view = await settled(run.id, runtime);
  expect(view.root.status).toBe('completed');
  expect(view.tasks[0]?.results[0]?.artifactId).toBeTruthy();
  runtime.dispose();
});

it('stops further dispatch when the provider exceeds a reserved share', async () => {
  const request = await setup([[{ type: 'usage', inputTokens: 12001, outputTokens: 5 }, ...text('ok')], text('ok')]);
  const run = await ctx.runtime.supervise({ ...request, limits: { maxParallelRuns: 1 }, plan: plan(task('a'), task('b')) });
  const view = await settled(run.id);
  expect(view.root.error?.code).toBe('budget_exceeded');
  expect(view.runs).toHaveLength(2);
  expect(view.root.usage.inputTokens).toBe(12001);
  expect(view.tasks[1]?.status).toBe('cancelled');
});

it('refuses a model request before dispatch if the context cannot fit', async () => {
  const request = await setup([text('ok')]);
  const run = await ctx.runtime.supervise({ ...request, plan: plan({ ...task('a'), budget: { ...budget, maxTokens: 1 } }) });
  const view = await settled(run.id);
  expect(view.tasks[0]?.reason).toBe('budget_exceeded');
  expect(view.root.usage.steps).toBe(0);
  expect((await ctx.store.listEvents(view.tasks[0]!.runId!)).some((e) => e.type === 'model.requested')).toBe(false);
});

it('preserves finalized artifacts through database backup and rejects partial graph deletion', async () => {
  const request = await setup([text('ok')]);
  const view = await settled((await ctx.runtime.supervise({ ...request, plan: plan(task('a')) })).id);
  const child = view.tasks[0]!.runId!;
  const target = { kind: 'run' as const, id: child };
  const preview = ctx.store.previewHistory(target);
  expect(() => ctx.store.deleteHistory(target, preview.revision)).toThrow(/supervisor/);
  const backup = backupDatabase(join(dir, 'state.db'));
  const copy = join(dir, 'copy.db');
  restoreDatabase(backup, copy);
  const reader = await createJoymindRuntime({ dbPath: copy });
  try {
    expect((await reader.runtime.graph(child)).tasks).toEqual(view.tasks);
    expect(reader.store.readOutput(view.tasks[0]!.results[0]!.artifactId!).text).toBe('ok');
  } finally {
    await reader.close();
  }
});
