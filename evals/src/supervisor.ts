// The model only sees prompts, tool outputs and referenced artifacts. Score against
// the original files and events, independently of the plan's acceptance criteria.
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { estimateTokens, selectAgent, type ModelProvider, type ModelRequest, type SuperviseRequest } from '@joymind/core';
import { createJoymindRuntime } from '@joymind/runtime';
import { fixture, networks, prompts, type Network } from './fixtures.js';
import { missingSettings, prefixOf } from './acceptance-check.js';
import { price } from './score.js';
import { inject } from './supervisor-faults.js';

const { values } = parseArgs({
  options: {
    live: { type: 'boolean' },
    provider: { type: 'string' },
    out: { type: 'string' },
    inputUsd: { type: 'string' },
    outputUsd: { type: 'string' },
  },
});
const network = networks.find((n) => n === values.provider);
if (values.live) {
  if (!network) throw Error('Choose --provider openai-compatible, anthropic or deepseek');
  const missing = missingSettings(process.env).filter((k) => k.startsWith(prefixOf(network) + '_'));
  if (missing.length) throw Error('Missing or invalid settings: ' + missing.join(', '));
} else if (values.provider || values.inputUsd || values.outputUsd) throw Error('Provider and prices require --live');
const prices = values.live ? price(values.inputUsd, values.outputUsd) : { input: 1, output: 2 };
const model = network
  ? { provider: network, model: process.env[prefixOf(network) + '_MODEL']! }
  : { provider: 'scripted', model: 'scripted-default' };
const budget = { maxSteps: 18, maxTokens: 120000, maxToolCalls: 12, maxWallTimeSeconds: 180, maxNoProgressSteps: 8 };
const share = { maxSteps: 6, maxTokens: 40000, maxToolCalls: 4, maxWallTimeSeconds: 120 };
type Sample = 'short' | 'independent' | 'dag' | Network;
function input(sample: Sample) {
  const files = new Map<string, string>();
  const tags: string[] = [];
  const starts: string[] = [];
  const tasks: NonNullable<SuperviseRequest['plan']>['tasks'] = [];
  const ask =
    'Use fs.read once per file. Follow each NEXT filename until its terminal tag. Return only the terminal tags, separated by spaces. ';
  const write = networks.some((n) => n === sample);
  if (write)
    tasks.push({
      id: 'edit',
      title: 'Verify',
      objective: prompts.verify,
      agentDefinitionId: 'implementer',
      writePath: 'result.txt',
      acceptanceCriteria: ['write:result.txt', 'read:result.txt', 'evidence:VERIFIED'],
      budget: share,
    });
  else {
    const depth = sample === 'short' ? 1 : 3;
    for (const id of sample === 'short' ? ['alpha'] : ['alpha', 'beta']) {
      const tag = id === 'alpha' ? 'TAG-82453' : 'TAG-32689';
      tags.push(tag);
      const names = Array.from({ length: depth }, (_, i) => id + (i + 1) + '.txt');
      starts.push('START ' + names[0]);
      names.forEach((name, i) =>
        files.set(name, 'neutral sample text\n'.repeat(depth === 1 ? 1 : 120) + (names[i + 1] ? 'NEXT ' + names[i + 1] : tag)),
      );
      tasks.push({
        id,
        title: id,
        objective: ask + starts.at(-1),
        acceptanceCriteria: [...names.map((n) => 'read:' + n), 'contains:TAG-'],
        budget: share,
      });
    }
    if (sample === 'dag')
      tasks.push({
        id: 'join',
        title: 'Join answers',
        objective: 'Combine the tags from both referenced artifacts, separated by spaces. Do not read any files.',
        dependsOn: ['alpha', 'beta'],
        inputsFrom: ['alpha', 'beta'],
        acceptanceCriteria: ['contains:TAG-'],
        budget: share,
      });
  }
  return { files, tags, tasks, goal: write ? prompts.verify : ask + starts.join(' ') };
}
function respond(r: ModelRequest) {
  const messages = r.messages
    .filter((m) => m.role === 'user')
    .map((m) => m.content)
    .join('\n');
  const results = r.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content) as { path: string; content: string });
  const queue = [...messages.matchAll(/START (\w+\.txt)/g)].map((m) => m[1]!);
  for (const f of results) {
    const next = f.content.match(/NEXT (\w+\.txt)/)?.[1];
    if (next) queue.push(next);
  }
  const path = queue.find((name) => !results.some((f) => f.path === name));
  if (path) return { content: '', toolCalls: [{ id: 'read-' + results.length, name: 'fs.read', arguments: { path } }] };
  const text = results.length ? results.map((f) => f.content).join('\n') : messages;
  return { content: (text.match(/TAG-\d+/g) ?? []).join(' ') };
}
async function temporary<T>(fn: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'jm-compare-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
async function trial(sample: Sample, supervised: boolean, workspacePath: string) {
  const { goal, files, tags, tasks } = input(sample);
  for (const [name, value] of files) await writeFile(join(workspacePath, name), value);
  const adapter = networks.find((n) => n === sample);
  const key = 'synthetic-' + randomUUID();
  const server = adapter ? await fixture(adapter, 'verify', key) : undefined;
  const target = adapter ? { provider: adapter, model: 'fixture-v1' } : model;
  const ctx = await createJoymindRuntime({
    dbPath: ':memory:',
    scriptedResponses: [],
    providerConfigs: adapter && server ? { [adapter]: { apiKey: key, baseUrl: server.baseUrl, timeoutMs: 5000, maxRetries: 0 } } : {},
  });
  const { store, runtime } = ctx;
  let active = 0,
    peak = 0;
  const scripted: ModelProvider = {
    capabilities: async () => ({ streaming: true, toolCalling: true, structuredOutput: true, vision: false }),
    async *stream(r) {
      peak = Math.max(++active, peak);
      try {
        await sleep(30, undefined, { signal: r.signal });
        const response = respond(r);
        if (response.toolCalls) yield { type: 'tool_call', call: response.toolCalls[0]! };
        else yield { type: 'text_delta', text: response.content };
        yield {
          type: 'usage',
          inputTokens: estimateTokens(r.messages) + Math.ceil(Buffer.byteLength(JSON.stringify(r.tools)) / 2),
          outputTokens: estimateTokens([{ role: 'assistant', ...response }]),
        };
      } finally {
        active--;
      }
    },
  };
  try {
    if (target.provider === 'scripted') runtime.registerProvider('scripted', scripted);
    const agent = selectAgent(adapter ? 'coding-assistant' : 'reviewer');
    agent.spec.tools.allow = adapter ? ['fs.read', 'fs.write'] : ['fs.read'];
    agent.spec.model = target;
    agent.spec.budget = budget;
    const start = performance.now();
    const run = supervised
      ? await runtime.supervise({
          workspacePath,
          goal,
          model: target,
          budget,
          tools: ['fs.read'],
          writePaths: adapter ? ['result.txt'] : [],
          plan: { version: 1, tasks },
        })
      : await runtime.start({ workspacePath, goal, agent });
    let approvals = 0;
    for await (const e of runtime.events(run.id)) {
      if (e.type !== 'tool.approval_required' && e.type !== 'supervisor.merge_requested') continue;
      // Only the loopback fixture in its fresh, empty workspace can be approved.
      const { runId = run.id, approvalId } = e.payload as { runId?: string; approvalId: string };
      const approval = await store.getApproval(approvalId);
      const call = await store.getToolCall(approval.toolCallId);
      const merge = supervised ? (await runtime.graph(run.id)).merges[0] : undefined;
      if (
        !server ||
        values.live ||
        ++approvals !== 1 ||
        approval.runId !== runId ||
        call.runId !== runId ||
        call.toolName !== 'fs.write' ||
        !isDeepStrictEqual(call.arguments, { path: 'result.txt', content: 'VERIFIED' }) ||
        (await readdir(workspacePath)).length ||
        (supervised &&
          (!merge?.diff?.includes('VERIFIED') ||
            merge.approvalId !== approvalId ||
            merge.source !== 'implementer' ||
            merge.state !== 'pending'))
      )
        throw Error('Unexpected approval');
      await runtime.command(runId, { type: 'approve', approvalId, commandId: randomUUID() });
    }
    const elapsedMs = Math.round(performance.now() - start);
    const root = await runtime.get(run.id);
    const runs = store.tree(run.id);
    const events = (await Promise.all(runs.map((r) => store.listEvents(r.id)))).flat();
    const calls = await Promise.all(
      events
        .filter((e) => e.type === 'tool.completed')
        .map((e) => store.getToolCall((e.payload as { toolCallId: string }).toolCallId)),
    );
    const reads = calls.filter((c) => c.toolName === 'fs.read').map((c) => (c.arguments as { path: string }).path);
    const graph = store.graph(run.id);
    const answer =
      (events.find((e) => e.type === 'run.completed' && e.runId === run.id)?.payload as { content: string } | undefined)?.content ??
      '';
    const output: string[] = [];
    const references =
      !supervised ||
      (!!graph &&
        graph.tasks.length === tasks.length &&
        graph.tasks.every((t) => {
          const result = t.results[0];
          if (!result?.artifactId || !answer.includes(result.artifactId)) return false;
          const { artifact, text } = store.readOutput(result.artifactId);
          if (sample !== 'dag' || t.spec.id === 'join') output.push(text);
          return (
            t.status === 'succeeded' &&
            artifact.runId === t.runId &&
            result.runId === t.runId &&
            result.checksum === artifact.checksum &&
            text === result.summary
          );
        }));
    const accounted =
      !supervised ||
      (!!graph &&
        (['steps', 'inputTokens', 'outputTokens', 'toolCalls'] as const).every(
          (k) => root.usage[k] === graph.planning[k] + runs.filter((r) => r.parentRunId).reduce((n, r) => n + r.usage[k], 0),
        ));
    const result = supervised ? output.join(' ') : answer;
    const exact = adapter ? result.trim() === 'VERIFIED' : isDeepStrictEqual(result.trim().split(/\s+/).sort(), tags.sort());
    if (adapter) files.set('result.txt', 'VERIFIED');
    const evidence = reads.length === files.size && [...files.keys()].every((name) => reads.includes(name));
    const disk =
      (await readdir(workspacePath)).length === files.size &&
      (
        await Promise.all([...files].map(async ([name, value]) => (await readFile(join(workspacePath, name), 'utf8')) === value))
      ).every(Boolean);
    const merges = supervised ? (await runtime.graph(run.id)).merges : [];
    const conflicts = merges.filter((m) => m.state === 'conflict').length;
    const protocol =
      !server ||
      (server.count() === 3 &&
        approvals === 1 &&
        !JSON.stringify(events).includes(key) &&
        (!supervised || merges[0]?.state === 'applied'));
    const { inputTokens, outputTokens, toolCalls, usageUnknown } = root.usage;
    const checks = {
      completed: root.status === 'completed',
      exact,
      references,
      accounted,
      evidence,
      disk,
      protocol,
      usage: inputTokens > 0 && outputTokens > 0 && !usageUnknown,
      calls: toolCalls === files.size + Number(!!adapter) && calls.length === toolCalls,
      children: runs.length === (supervised ? tasks.length + 1 : 1),
      parallel: target.provider !== 'scripted' || peak === (supervised && tasks.length > 1 ? 2 : 1),
      noConflict: conflicts === 0,
    };
    return {
      supervised,
      passed: Object.values(checks).every(Boolean),
      checks,
      inputTokens,
      outputTokens,
      elapsedMs,
      children: runs.length - 1,
      conflicts,
      peak: peak || null,
    };
  } finally {
    server?.close();
    await ctx.close();
  }
}

type Row = Awaited<ReturnType<typeof trial>>;
function summary(rows: Row[]) {
  const mean = (read: (r: Row) => number) => rows.reduce((n, r) => n + read(r), 0) / rows.length;
  const input = mean((r) => r.inputTokens),
    output = mean((r) => r.outputTokens);
  return {
    successRate: mean((r) => Number(r.passed)),
    tokens: input + output,
    estimatedCostUsd: prices ? (prices.input * input + prices.output * output) / 1e6 : null,
    medianMs: rows.map((r) => r.elapsedMs).sort((a, b) => a - b)[Math.floor(rows.length / 2)]!,
    children: mean((r) => r.children),
    conflicts: mean((r) => r.conflicts),
  };
}
async function compare(sample: Sample) {
  const rows: Row[] = [];
  const repeats = values.live || networks.some((n) => n === sample) ? 1 : 3;
  for (let i = 0; i < repeats; i++) {
    for (const supervised of [i % 2 === 1, i % 2 === 0]) rows.push(await temporary((dir) => trial(sample, supervised, dir)));
  }
  const single = summary(rows.filter((r) => !r.supervised)),
    supervisor = summary(rows.filter((r) => r.supervised));
  const gate = rows.every((r) => r.passed);
  const economical =
    supervisor.tokens <= 1.25 * single.tokens && prices !== null && supervisor.estimatedCostUsd! <= 1.25 * single.estimatedCostUsd!;
  const improvement = supervisor.medianMs <= single.medianMs * 0.85 || supervisor.tokens <= single.tokens * 0.85;
  const recommendation = !gate
    ? 'investigate'
    : !economical
      ? 'single-cost-or-unknown'
      : !improvement
        ? 'single-no-gain'
        : repeats < 3
          ? 'single-limited-evidence'
          : 'supervisor-candidate';
  return { sample, gate, single, supervisor, recommendation, rows };
}
const comparisons = [];
for (const sample of ['short', 'independent', 'dag', ...(values.live ? [] : networks)] as const)
  comparisons.push(await compare(sample));
const faults = values.live ? null : await temporary(inject);
const report = {
  dataset: 'p2-v1',
  mode: values.live ? 'live-read-only' : 'offline',
  model,
  pricesPerMillionUsd: prices,
  gate: comparisons.every((c) => c.gate) && (!faults || Object.values(faults).every(Boolean)),
  comparisons,
  faults,
};
const json = JSON.stringify(report, null, 2) + '\n';
if (values.out) await writeFile(values.out, json, { flag: 'wx', mode: 0o600 });
process.stdout.write(json);
if (!report.gate) process.exitCode = 1;
