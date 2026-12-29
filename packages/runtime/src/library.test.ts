import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, it, expect } from 'vitest';
import { defaultAgent, selectAgent, instantiate, parameters, type AgentDefinition } from '@joymind/core';
import { library, currentNotes, createJoymindRuntime, diagnostic, exportDiagnostic, type JoymindRuntimeContext } from './index.js';

let root: string, ctx: JoymindRuntimeContext;
const demo = await readFile(new URL('../../../examples/extensions/uppercase.json', import.meta.url), 'utf8');
const pack = await readFile(new URL('../../../examples/extensions/reviewer.json', import.meta.url), 'utf8');
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joy-library-'));
  ctx = await createJoymindRuntime({ dbPath: join(root, 'db') });
});
afterEach(async () => {
  await ctx.close();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});
async function install(source = demo) {
  await ctx.extensions.install(source, async () => true);
  const item = ctx.extensions.list()[0]!;
  expect(item.enabled).toBe(false);
  await ctx.extensions.change(item.id, item.revision, 'enable');
  return item;
}
it('requires confirmation for increased permissions and deactivates old snapshots', async () => {
  const tool = JSON.parse(demo);
  delete tool.spec.contributes.provider;
  tool.spec.permissions = ['tools.register'];
  const first = await install(JSON.stringify(tool));
  const entry = ctx.extensions.tools()[0]!;
  const next = demo.replace('1.0.0', '1.1.0');
  await expect(ctx.extensions.install(next, async (m) => !m.spec.permissions.includes('providers.register'))).rejects.toThrow(
    /cancelled/,
  );
  expect(ctx.extensions.list()[0]!.enabled).toBe(true);
  await ctx.extensions.install(next, async () => true);
  expect(ctx.extensions.tools()).toHaveLength(0);
  await expect(ctx.extensions.change(first.id, first.revision, 'enable')).rejects.toThrow(/conflict/);
  await expect(
    entry.execute({ text: 'abc' }, { approved: true, workspacePath: root, signal: new AbortController().signal }),
  ).rejects.toThrow(/revoked/);
  await expect(ctx.extensions.install(demo, async () => true)).rejects.toThrow(/conflict/);
});
it('isolates a trapped module, disables it and keeps history usable beside damaged packages', async () => {
  const bad = JSON.parse(demo);
  bad.spec.entry = 'AGFzbQEAAAABBgFgAX8BfwMCAQAFBAEBAQIHEAIGbWVtb3J5AgADcnVuAAAKBQEDAAAL';
  await install(JSON.stringify(bad));
  const tool = ctx.extensions.tools()[0]!;
  const context = { workspacePath: root, signal: new AbortController().signal };
  await expect(tool.execute({ text: 'test' }, context)).rejects.toThrow(/Approval/);
  await expect(tool.execute({ text: 'test' }, { ...context, approved: true })).rejects.toThrow();
  expect(ctx.extensions.list()[0]).toMatchObject({ enabled: false, error: expect.stringMatching(/fault/) });
  ctx.store.saveLibrary('extension', '', 'damaged', null, '{');
  expect(ctx.extensions.tools()).toHaveLength(0);
  expect(ctx.extensions.list()[1]!.error).toContain('Invalid');
  const run = await ctx.runtime.start({ workspacePath: root, agent: defaultAgent, goal: 'continue' });
  for await (const event of ctx.runtime.events(run.id)) {
    expect(event.seq).toBeGreaterThan(0);
  }
  expect((await ctx.runtime.get(run.id)).status).toBe('completed');
});
it('registers a real provider and sends an explicit note as model context without logging the input', async () => {
  await install();
  const agent = selectAgent('reviewer');
  agent.spec.model = { provider: 'ext.ascii.echo', model: 'echo' };
  const run = await ctx.runtime.start({ workspacePath: root, goal: 'read this', agent, workspaceMemory: 'Private Note' });
  for await (const event of ctx.runtime.events(run.id)) {
    expect(event.seq).toBeGreaterThan(0);
  }
  const events = JSON.stringify(await ctx.store.listEvents(run.id));
  expect(events).toContain('PRIVATE NOTE');
  expect(events).not.toContain('Private Note');
  expect(events).toContain('READ THIS');
  expect(events).not.toContain('tools.snapshot');
});
it('clamps Pack permissions and budgets, rejects an agent version conflict and does not restore grants', async () => {
  const m = JSON.parse(pack);
  const agent = m.spec.contributes.agents[0] as AgentDefinition;
  agent.spec.permissions.mode = 'autonomous';
  agent.spec.tools.allow.push('shell.exec', 'fs.delete', 'mcp.test.write');
  const entry = await install(JSON.stringify(m));
  const chosen = ctx.extensions.agent('quality', entry.revision, 'proof', { ...defaultAgent.spec.budget, maxToolCalls: 1 });
  expect(chosen.spec.permissions.mode).toBe('ask');
  expect(chosen.spec.tools.allow).toEqual(['fs.read', 'fs.list']);
  expect(chosen.spec.budget).toMatchObject({ maxSteps: 8, maxToolCalls: 1 });
  m.metadata.version = '2.0.0';
  agent.spec.prompt.template = 'Changed';
  await expect(ctx.extensions.install(JSON.stringify(m), async () => true)).rejects.toThrow(/version conflict/);
  await ctx.close();
  ctx = await createJoymindRuntime({ dbPath: join(root, 'db') });
  expect(() => ctx.extensions.agent(entry.id, entry.revision, 'proof')).toThrow();
  await ctx.extensions.change(entry.id, entry.revision, 'remove');
  expect(ctx.extensions.list()).toEqual([]);
});
it('isolates workspace notes, rejects stale edits, enforces expiry, disable and deletion', () => {
  const read = { action: 'list', root };
  const add = { action: 'memory', root, revision: null, value: { text: 'notes', days: 3, enabled: true } };
  const m = library(ctx, add).memory!;
  expect(currentNotes(ctx, root, m.revision)).toBe('notes');
  expect(library(ctx, { ...read, root: root + '2' }).memory).toBeUndefined();
  expect(() => library(ctx, add)).toThrow(/conflict/);
  const next = library(ctx, { ...add, revision: m.revision, value: { ...add.value, enabled: false } }).memory!;
  expect(() => currentNotes(ctx, root, next.revision)).toThrow(/disabled/);
  expect(() => currentNotes(ctx, root, m.revision)).toThrow(/expired/);
  library(ctx, { ...add, revision: next.revision, value: null });
  expect(ctx.store.library('memory', root)).toHaveLength(0);
  ctx.store.saveLibrary('memory', root, 'notes', null, JSON.stringify(add.value), Date.now() - 1);
  expect(library(ctx, read).memory).toBeUndefined();
  expect(() => library(ctx, { ...add, value: { ...add.value, text: 'Authorization: Bearer secret-value' } })).toThrow();
});
it('round trips a scoped template without credentials or inherited grants, substitutes parameters once', () => {
  const goal = '{{file}} and {{file}} and {{area}}';
  const value = { goal, agent: 'planner', name: 'review', budget: defaultAgent.spec.budget, permissionMode: 'auto' };
  const save = { action: 'template', root, name: value.name, revision: null, value };
  expect(() => library(ctx, { ...save, value: { ...value, delegated: true } })).toThrow();
  expect(() => library(ctx, { ...save, value: { ...value, goal: 'password=hello123' } })).toThrow();
  const template = library(ctx, save).templates[0]!;
  expect(template).toMatchObject(value);
  expect(parameters(goal)).toEqual(['file', 'area']);
  expect(() => parameters('{{bad-name}}')).toThrow();
  expect(() => instantiate(goal, new Map())).toThrow();
  expect(
    instantiate(
      goal,
      new Map([
        ['file', '{{area}}'],
        ['area', '$&'],
      ]),
    ),
  ).toBe('{{area}} and {{area}} and $&');
  const updated = library(ctx, { ...save, revision: template.revision, value: { ...value, goal: 'changed' } }).templates[0]!;
  expect(updated.goal).toBe('changed');
  expect(library(ctx, { ...save, revision: updated.revision, value: null }).templates).toHaveLength(0);
});
it('exports a private diagnostics projection with selected output only and rejects cross-run and checkpoint reads', async () => {
  const run = async () => {
    const { id } = await ctx.runtime.start({ workspacePath: root, agent: defaultAgent, goal: 'secret goal: User business note' });
    for await (const event of ctx.runtime.events(id)) {
      expect(event.seq).toBeGreaterThan(0);
    }
    return id;
  };
  const id = await run(),
    other = await run();
  const text =
    'Authorization: Bearer sample-secret\nCookie: track=user-data\nx-api-key: value\nerror on private-path\nwarning: hidden';
  const selected = await ctx.store.saveOutput(id, 'tool', text);
  const point = await ctx.store.saveOutput(id, 'checkpoint/one', 'before');
  const foreign = await ctx.store.saveOutput(other, 'tool', 'other');
  const input = { id, events: true, artifacts: [selected.id] };
  for (const a of [point, foreign]) await expect(diagnostic(ctx, { ...input, artifacts: [a.id] })).rejects.toThrow();
  const target = join(root, 'out.json');
  await exportDiagnostic(ctx, input, target);
  const file = await readFile(target, 'utf8');
  expect(file).not.toMatch(/authorization|bearer|cookie|api-key|private-path|user-data|business note|sample-secret|hidden/i);
  expect(JSON.parse(file).artifacts).toEqual([
    { id: selected.id, errors: 1, warnings: 1, lines: 5, redacted: true, bytes: Buffer.byteLength(text) },
  ]);
  expect(await diagnostic(ctx, { ...input, events: false, artifacts: [] })).toMatchObject({ timeline: [], artifacts: [] });
  await expect(exportDiagnostic(ctx, input, target)).rejects.toThrow();
});

it('does not reinstate permission if disabled during module validation', async () => {
  await ctx.extensions.install(demo, async () => true);
  const entry = ctx.extensions.list()[0]!;
  const pending = ctx.extensions.change(entry.id, entry.revision, 'enable');
  await ctx.extensions.change(entry.id, entry.revision, 'disable');
  await expect(pending).rejects.toThrow();
  expect(ctx.extensions.tools()).toEqual([]);
});
