import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { defaultAgent, planningAgent, type ModelEvent } from '@joymind/core';
import { createJoymindRuntime, reviewRun, undoFile, type JoymindRuntimeContext } from './index.js';

let root: string;
let ctx: JoymindRuntimeContext;
const write = (path: string, content: string) => ({ name: 'fs.write', arguments: { path, content } });
const file = (name: string) => join(root, name);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joy-flow-'));
});
afterEach(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true });
});
async function run(calls: { name: string; arguments: unknown }[], agent = structuredClone(defaultAgent)) {
  const queue: ModelEvent[][] = calls.map((call, i) => [{ type: 'tool_call', call: { ...call, id: 'tool-' + i } }]);
  queue.push([{ type: 'text_delta', text: 'done' }]);
  ctx = await createJoymindRuntime({ dbPath: file('history.db'), scriptedResponses: queue });
  const snapshot = await ctx.runtime.start({ agent, workspacePath: root, goal: 'Edit' });
  for await (const e of ctx.runtime.events(snapshot.id)) {
    if (e.type === 'tool.approval_required') {
      const { approvalId } = e.payload as { approvalId: string };
      await ctx.runtime.command(snapshot.id, { type: 'approve', approvalId, commandId: 'allow-' + approvalId });
    }
  }
  return snapshot.id;
}

it('keeps the original before multiple writes, identifies prior edits and restores only one file after reopening', async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  await writeFile(file('notes.md'), 'base');
  git('add', 'notes.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  await writeFile(file('notes.md'), 'user draft');
  const id = await run([write('notes.md', 'agent 1'), write('notes.md', 'agent 2'), write('new.txt', 'new')]);
  await ctx.close();
  ctx = await createJoymindRuntime({ dbPath: file('history.db') });
  const review = await reviewRun(ctx, id);
  expect(review.files).toHaveLength(2);
  expect(review.files[0]).toMatchObject({ state: 'ready', origin: 'prior', action: 'changed' });
  expect(review.files[0]!.diff).toContain('-user draft');
  expect(review.files[1]).toMatchObject({ state: 'ready', action: 'created' });
  await undoFile(ctx, id, review.files[0]!.id);
  expect(await readFile(file('notes.md'), 'utf8')).toBe('user draft');
  expect(await readFile(file('new.txt'), 'utf8')).toBe('new');
  await expect(undoFile(ctx, id, review.files[0]!.id)).rejects.toThrow();
  await undoFile(ctx, id, review.files[1]!.id);
  await expect(readFile(file('new.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await reviewRun(ctx, id)).files.every((f) => f.state === 'restored')).toBe(true);
});

it('does not overwrite user changes between review and restore', async () => {
  const id = await run([write('draft', 'new')]);
  const fileId = (await reviewRun(ctx, id)).files[0]!.id;
  await writeFile(file('draft'), 'human');
  await expect(undoFile(ctx, id, fileId)).rejects.toThrow();
  expect((await reviewRun(ctx, id)).files[0]?.state).toBe('conflict');
  expect(await readFile(file('draft'), 'utf8')).toBe('human');
});
it('restores a deleted text file and refuses private checkpoint content', async () => {
  await writeFile(file('old'), 'previous');
  await writeFile(file('tokens.txt'), 'authorization: a-secret-here');
  const id = await run([{ name: 'fs.delete', arguments: { path: 'old' } }, write('tokens.txt', 'cleared')]);
  const review = await reviewRun(ctx, id);
  expect(review.files).toHaveLength(1);
  expect(review.files[0]?.action).toBe('deleted');
  await undoFile(ctx, id, review.files[0]!.id);
  expect(await readFile(file('old'), 'utf8')).toBe('previous');
  expect(JSON.stringify(review)).not.toContain('a-secret-here');
  expect(await ctx.store.listArtifacts(id)).toHaveLength(1);
});
it.each(['fs.write', 'shell.exec'])('planning prevents a forged %s call even under autonomous delegation', async (name) => {
  const agent = planningAgent();
  agent.spec.tools.allow.push(name);
  agent.spec.permissions.mode = 'autonomous';
  const id = await run([{ name, arguments: { path: 'bad', content: 'bad', command: 'echo bad' } }], agent);
  expect((await ctx.runtime.get(id)).error?.code).toBe('permission_denied');
  expect((await ctx.store.listEvents(id)).some((e) => e.type === 'tool.started')).toBe(false);
});
it('rejects unsolicited and stale answers and remembers an answered clarification', async () => {
  ctx = await createJoymindRuntime({
    dbPath: ':memory:',
    scriptedResponses: [[{ type: 'text_delta', text: 'ASK: Which file?' }], [{ type: 'text_delta', text: 'Plan ready' }]],
  });
  const { id } = await ctx.runtime.start({ agent: planningAgent(), workspacePath: root, goal: 'Plan' });
  for await (const e of ctx.runtime.events(id))
    if (e.type === 'input.requested') {
      const answer = {
        type: 'answer' as const,
        requestId: (e.payload as { requestId: string }).requestId,
        answer: 'notes.md',
        commandId: 'yes',
      };
      await expect(ctx.runtime.command(id, { ...answer, requestId: 'stale' })).rejects.toThrow();
      await ctx.runtime.command(id, { type: 'pause', commandId: 'p' });
      await ctx.runtime.command(id, { type: 'resume', commandId: 'r' });
      await ctx.runtime.command(id, answer);
      await expect(ctx.runtime.command(id, { ...answer, commandId: 'again' })).rejects.toThrow();
      break;
    }
  await expect.poll(async () => (await ctx.runtime.get(id)).status).toBe('completed');
  expect((await ctx.store.listEvents(id)).filter((e) => e.type === 'message.user')).toHaveLength(2);
});

it('reopens an unanswered clarification without replaying model calls', async () => {
  const dbPath = file('reopen.db');
  ctx = await createJoymindRuntime({ dbPath, scriptedResponses: [[{ type: 'text_delta', text: 'ASK: Pick a date' }]] });
  const { id } = await ctx.runtime.start({ agent: planningAgent(), workspacePath: root, goal: 'Plan' });
  await expect.poll(async () => (await ctx.runtime.get(id)).status).toBe('waiting_for_input');
  await ctx.close();
  ctx = await createJoymindRuntime({ dbPath, recover: true, scriptedResponses: [[{ type: 'text_delta', text: 'New plan' }]] });
  await ctx.runtime.command(id, { commandId: 'resume', type: 'resume' });
  expect((await ctx.runtime.get(id)).status).toBe('waiting_for_input');
  const questions = (await ctx.store.listEvents(id)).filter((e) => e.type === 'input.requested');
  expect(questions).toHaveLength(2);
  const { requestId } = questions[1]!.payload as { requestId: string };
  expect(requestId).not.toBe((questions[0]!.payload as { requestId: string }).requestId);
  await ctx.runtime.command(id, { commandId: 'answer', type: 'answer', requestId, answer: 'today' });
  await expect.poll(async () => (await ctx.runtime.get(id)).status).toBe('completed');
});
