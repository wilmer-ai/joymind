import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { isTerminal, type FileCheckpoint, type RunReview, type ToolResult } from '@joymind/core';
import { checkpointDiff, restoreCheckpoint } from '@joymind/tools';
import type { JoymindRuntimeContext } from './index.js';

type Point = FileCheckpoint & { artifactId: string };
type Chain = { first: Point; last: Point; interrupted: boolean };
type Payload = { toolCallId?: string; name?: string; result?: ToolResult; checkpoint?: Point; artifactId?: string };

async function origin(root: string, file: Point, original: string): Promise<'prior' | 'clean' | 'unknown'> {
  // Compare the preimage to HEAD without invoking filters, hooks or remote fetches.
  try {
    const { stdout } = await promisify(execFile)(
      'git',
      [
        '-C',
        root,
        '--no-optional-locks',
        '--literal-pathspecs',
        '--no-replace-objects',
        'ls-tree',
        '-z',
        'HEAD',
        '--',
        file.path.replaceAll('\\', '/'),
      ],
      {
        timeout: 1800,
        maxBuffer: 4096,
        windowsHide: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      },
    );
    if (!stdout) return file.before === null ? 'clean' : 'prior';
    const hash = /^\d+ blob ([a-f0-9]+)\t/.exec(stdout)?.[1];
    if (!hash) return 'unknown';
    if (file.before === null) return 'prior';
    const blob = createHash(hash.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + Buffer.byteLength(original) + '\0')
      .update(original)
      .digest('hex');
    return hash === blob ? 'clean' : 'prior';
  } catch {
    return 'unknown';
  }
}

async function collect(ctx: JoymindRuntimeContext, id: string) {
  const { store } = ctx;
  const run = await store.getRun(id);
  if (!isTerminal(run.status) && !(run.status === 'interrupted' && run.mode === 'subagent' && run.agentDefinitionId === 'implementer'))
    throw new Error('Wait for the run to finish');
  const root = (await store.getWorkspace(run.workspaceId)).rootPath;
  const chains = new Map<string, Chain>();
  const restored = new Set<string>();
  const pending = new Set<string>();
  const review: RunReview = { goal: run.goal, status: run.status, files: [], commands: [], outputs: [], outstanding: [] };
  let cursor = 0;
  while (true) {
    const page = await store.listEvents(id, cursor, 200);
    for (const event of page) {
      cursor = event.seq;
      const p = event.payload as Payload;
      if (event.type === 'workspace.restored' && p.artifactId) restored.add(p.artifactId);
      if (event.type === 'tool.started' && p.toolCallId) pending.add(p.toolCallId);
      if (event.type === 'approval.rejected') review.outstanding.push('Approval rejected');
      if (event.type === 'merge.recovered') {
        const outcome = (event.payload as { outcome: string }).outcome;
        review.outstanding.push('Interrupted merge · ' + outcome);
        if (outcome !== 'applied') continue;
      }
      if (!p.toolCallId || !['tool.completed', 'tool.failed', 'merge.recovered'].includes(event.type)) continue;
      pending.delete(p.toolCallId);
      const args = (await store.getToolCall(p.toolCallId)).arguments as { path?: string; command?: string };
      if (p.name === 'shell.exec') {
        review.commands.push({ command: args.command ?? '?', exitCode: p.result?.metadata.exitCode ?? null });
      }
      if (event.type === 'tool.failed') {
        review.outstanding.push((p.name ?? 'Tool') + ' · ' + (p.result?.error?.code ?? 'failed'));
        continue;
      }
      const point = p.checkpoint;
      if (point) {
        const prior = chains.get(point.path);
        if (prior) {
          prior.interrupted ||= prior.last.after !== point.before || (point.before !== null && prior.last.afterMode !== point.mode);
          prior.last = point;
        } else chains.set(point.path, { first: point, last: point, interrupted: false });
      } else if (p.name === 'fs.write' || p.name === 'fs.delete') {
        review.outstanding.push('No restorable snapshot · ' + (args.path ?? '?'));
        const prior = chains.get(args.path ?? '');
        if (prior) prior.interrupted = true;
      }
    }
    if (page.length < 200) break;
  }
  if (run.status !== 'completed') review.outstanding.push(run.error?.message ?? run.finishReason ?? run.status);
  if (pending.size) review.outstanding.push('Check unfinished tool calls · ' + pending.size);
  review.outputs = (await store.listArtifacts(id))
    .filter((a) => !a.kind.startsWith('output/checkpoint/'))
    .map((a) => a.kind + ' · ' + a.id);
  return { run, root, chains, restored, review };
}

function preimage(ctx: JoymindRuntimeContext, runId: string, point: Point) {
  const { artifact, text } = ctx.store.readOutput(point.artifactId);
  if (
    artifact.runId !== runId ||
    !artifact.kind.startsWith('output/checkpoint/') ||
    (point.before === null ? text !== '' : point.before !== artifact.checksum)
  )
    throw new Error('Checkpoint unavailable');
  return text;
}

export async function reviewRun(ctx: JoymindRuntimeContext, id: string): Promise<RunReview> {
  const { root, chains, restored, review } = await collect(ctx, id);
  for (const { first, last, interrupted } of chains.values()) {
    const row: RunReview['files'][number] = {
      id: last.artifactId,
      path: first.path,
      action: first.before === null ? 'created' : last.after === null ? 'deleted' : 'changed',
      origin: 'unknown',
      state: 'unavailable',
      diff: '',
    };
    review.files.push(row);
    if (restored.has(row.id)) {
      row.state = 'restored';
      continue;
    }
    if (interrupted) {
      row.state = 'conflict';
      continue;
    }
    if (first.before === last.after) {
      row.state = 'unchanged';
      continue;
    }
    try {
      const original = preimage(ctx, id, first);
      row.origin = await origin(root, first, original);
      row.state = 'conflict';
      const diff = await checkpointDiff(root, last, original);
      if (!diff) {
        row.state = 'unavailable';
        continue;
      }
      row.diff = ctx.runtime.protectText(diff.slice(0, 65536)) + (diff.length > 65536 ? '\n…' : '');
      row.state = 'ready';
    } catch {
      /* A missing backup or a changed file must not break the rest of the review. */
    }
  }
  for (const row of review.files) {
    if (['conflict', 'unavailable'].includes(row.state)) review.outstanding.push(row.state + ' · ' + row.path);
  }
  return review;
}

export async function undoFile(ctx: JoymindRuntimeContext, id: string, artifactId: string) {
  const { run, root, chains, restored } = await collect(ctx, id);
  if (run.mode === 'subagent' && !isTerminal((await ctx.runtime.get(run.rootRunId)).status))
    throw Error('Finish or cancel the supervisor before undoing a merge');
  const chain = [...chains.values()].find((c) => c.last.artifactId === artifactId);
  if (!chain || chain.interrupted || restored.has(artifactId) || chain.first.before === chain.last.after)
    throw new Error('Stale or unavailable checkpoint');
  if (!ctx.store.claim(id, run.version)) throw new Error('Run changed or is still active');
  try {
    const original = preimage(ctx, id, chain.first);
    await restoreCheckpoint(root, { ...chain.last, before: chain.first.before, mode: chain.first.mode }, original);
    await ctx.store.commit(id, run.version, {}, [
      { type: 'workspace.restored', actor: 'user', payload: { artifactId, path: chain.first.path } },
    ]);
  } finally {
    ctx.store.release(id);
  }
}
