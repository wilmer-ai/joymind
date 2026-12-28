import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { beforeEach, afterEach, it, expect } from 'vitest';
import { defaultAgent, selectAgent, type ModelEvent, type RunEvent } from '@joymind/core';
import { createJoymindRuntime, type JoymindRuntimeContext } from './index.js';

let dir: string;
let dbPath: string;
const opened: JoymindRuntimeContext[] = [];
async function open(queue: ModelEvent[][] = []) {
  const ctx = await createJoymindRuntime({ dbPath, scriptedResponses: queue });
  opened.push(ctx);
  return ctx;
}
const done: ModelEvent = { type: 'done', reason: 'stop' };
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'joy-session-'));
  dbPath = join(dir, 'joy.db');
});
afterEach(async () => {
  for (const ctx of opened.splice(0)) await ctx.close();
  await rm(dir, { recursive: true, force: true });
});
async function finish(ctx: JoymindRuntimeContext, id: string) {
  const events: RunEvent[] = [];
  for await (const event of ctx.runtime.events(id)) {
    events.push(event);
    if (event.type === 'tool.approval_required')
      await ctx.runtime.command(id, {
        type: 'approve',
        approvalId: (event.payload as { approvalId: string }).approvalId,
        commandId: 'allow',
      });
  }
  return events;
}

it('continues only the selected workspace after restart and checks deletion revision', async () => {
  const c = await open([
    [{ type: 'tool_call', call: { id: 't', name: 'fs.write', arguments: { path: 'doc.txt', content: 'OK' } } }],
    [{ type: 'text_delta', text: '已采用方案 B' }, done],
  ]);
  const first = await c.runtime.start({ agent: defaultAgent, workspacePath: dir, goal: '请写文档' });
  await finish(c, first.id);
  const target = { kind: 'session' as const, id: first.sessionId };
  const stale = c.store.previewHistory(target);
  await c.close();
  const next = await open();
  let prompt = '';
  next.runtime.registerProvider('scripted', {
    async capabilities() {
      return { streaming: true, toolCalling: true, vision: false, structuredOutput: false };
    },
    async *stream(req) {
      prompt = JSON.stringify(req.messages);
      yield done;
    },
  });
  const request = { agent: selectAgent('reviewer'), workspacePath: dir, sessionId: first.sessionId, goal: '继续' };
  await expect(next.runtime.start({ ...request, workspacePath: tmpdir() })).rejects.toThrow('workspace');
  const second = await next.runtime.start(request);
  await finish(next, second.id);
  expect(prompt).toContain('approval.approved');
  expect(prompt).toContain('已采用方案 B');
  expect(prompt).toContain('doc.txt');
  expect(second.sessionId).toBe(first.sessionId);
  expect(() => next.store.deleteHistory(target, stale.revision)).toThrow('changed');
  const preview = next.store.previewHistory(target);
  expect(preview.runs).toHaveLength(2);
  next.store.deleteHistory(target, preview.revision);
  expect(await next.runtime.listRuns()).toHaveLength(0);
  expect(await readFile(join(dir, 'doc.txt'), 'utf8')).toBe('OK');
});

it('streams stdout and stderr, retains exit 3 and verifies bounded artifacts after restart', async () => {
  const command =
    '"' +
    process.execPath +
    '" -e "console.log(123);console.error(456);setTimeout(()=>{process.stdout.write(String(7).repeat(30000));process.exitCode=3},120)"';
  const c = await open([
    [{ type: 'tool_call', call: { id: 's', name: 'shell.exec', arguments: { command, maxOutputBytes: 12000 } } }],
    [done],
  ]);
  const run = await c.runtime.start({ agent: defaultAgent, workspacePath: dir, goal: 'shell' });
  const events = await finish(c, run.id);
  const streams = events.filter((e) => e.type === 'tool.output');
  expect(streams.map((e) => (e.payload as { stream: string }).stream)).toEqual(expect.arrayContaining(['stdout', 'stderr']));
  expect(streams[0]!.seq).toBeLessThan(events.find((e) => e.type === 'tool.failed')!.seq);
  expect(events.find((e) => e.type === 'tool.failed')?.payload).toMatchObject({
    result: { metadata: { exitCode: 3, truncated: true }, error: { details: { exitCode: 3 } } },
  });
  expect(events.some((e) => e.type === 'artifact.created')).toBe(true);
  expect(await c.runtime.report()).toMatchObject({ requests: 2, runs: 1, approvals: 1, approvalRate: 1, failures: 1 });
  await c.close();
  const next = await open();
  const target = { id: run.id, kind: 'run' as const };
  const preview = next.store.previewHistory(target);
  const artifact = preview.artifacts[0]!;
  expect(preview.bytes).toBeGreaterThan(11000);
  expect(next.store.readOutput(artifact.id).text).toContain('456');
  const file = join(dbPath + '.artifacts', artifact.id);
  await writeFile(file, 'X'.repeat(artifact.size));
  expect(() => next.store.readOutput(artifact.id)).toThrow('checksum');
  next.store.deleteHistory(target, preview.revision);
  await expect(readFile(file)).rejects.toThrow();
});

it('redacts credentials in deltas, commands, persisted SQLite records and diagnostics', async () => {
  const secret = 'syntheticValue-176231';
  const marker = 'API_KEY=' + secret;
  const c = await open([
    [
      { type: 'text_delta', text: 'Authorization: Bea' },
      { type: 'text_delta', text: 'rer ' + secret + '\n' },
      { type: 'tool_call', call: { name: 'fs.write', id: 'a', arguments: { path: 'a', content: marker } } },
    ],
    [done],
  ]);
  const r = await c.runtime.start({ agent: defaultAgent, workspacePath: dir, goal: marker });
  const events = await finish(c, r.id);
  expect(JSON.stringify([events, await c.runtime.report(), await c.store.listRuns()])).not.toContain(secret);
  expect(events.some((e) => JSON.stringify(e.payload).includes('[redacted]'))).toBe(true);
  await c.close();
  expect((await readFile(dbPath)).includes(Buffer.from(secret))).toBe(false);
});

it('correlates failure, retry and request then counts abnormal termination', async () => {
  const c = await open();
  c.runtime.registerProvider('scripted', {
    async capabilities() {
      return { streaming: true, toolCalling: true, vision: false, structuredOutput: false };
    },
    async *stream(req) {
      await req.onRetry?.(1, '429');
      yield { type: 'text_delta', text: 'start' };
      throw new Error('service unavailable');
    },
  });
  const run = await c.runtime.start({ agent: defaultAgent, workspacePath: dir, goal: 'fail' });
  const events = (await finish(c, run.id)).filter((e) => e.type.startsWith('model.'));
  expect(events.map((e) => e.type)).toEqual(['model.requested', 'model.retry', 'model.failed']);
  expect(new Set(events.map((e) => e.correlationId)).size).toBe(1);
  expect(await c.runtime.report()).toMatchObject({ abnormal: 1, requests: 1, retries: 1, successRate: 0, failures: 1 });
});

it('refuses a write even if a read-only agent receives a valid tool request', async () => {
  const c = await open([[{ type: 'tool_call', call: { name: 'fs.write', id: 'a', arguments: { path: 'test', content: 'x' } } }]]);
  const run = await c.runtime.start({ agent: selectAgent('reviewer'), workspacePath: dir, goal: 'audit' });
  await finish(c, run.id);
  expect((await c.runtime.get(run.id)).error?.code).toBe('permission_denied');
  await expect(readFile(join(dir, 'test'))).rejects.toThrow();
});

it('filters known credentials and nested secrets before writing artifacts', async () => {
  const c = await open([[{ type: 'tool_call', call: { name: 'fs.read', id: 'x', arguments: { path: 'in.txt' } } }], [done]]);
  const marker = 'SYNTHETIC-HIDDEN-ABCD';
  const other = 'example-hidden-123';
  c.runtime.protectCredential(marker);
  await writeFile(join(dir, 'in.txt'), JSON.stringify({ apiKey: other, text: 'x'.repeat(13000) + marker }));
  const run = await c.runtime.start({ agent: defaultAgent, workspacePath: dir, goal: 'analyze' });
  const events = await finish(c, run.id);
  const [saved] = await c.store.listArtifacts(run.id);
  const serialized = JSON.stringify([events, c.store.readOutput(saved!.id)]);
  expect(serialized).not.toContain(marker);
  expect(serialized).not.toContain(other);
});
