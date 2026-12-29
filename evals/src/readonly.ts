// N09 measures the orchestration path. The offline model only sees messages
// and descriptors. It must actually read the fixture to produce the answer.
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { estimateTokens, selectAgent, type ModelProvider, type ModelRequest } from '@joymind/core';
import { createJoymindRuntime } from '@joymind/runtime';

const pricing = { inputPerMillion: 1, outputPerMillion: 2, maxCostUsd: 1 };
const budget = { maxSteps: 2, maxTokens: 10000, maxToolCalls: 1, maxWallTimeSeconds: 60 };
const files = (r: ModelRequest) =>
  r.messages.find((m) => m.role === 'user')!.content.match(/part-\d+\.txt|(?:core|tools)\.json/g) ?? [];
function makeResponse(request: ModelRequest) {
  const paths = [...new Set(files(request))];
  if (!request.tools.length) {
    const tasks = paths.map((path, index) => ({
      id: 'check-' + index,
      title: path,
      objective: (path.endsWith('.json') ? 'Report package name and version in ' : 'Report the ticket in ') + path,
      tools: ['fs.read'],
      acceptanceCriteria: ['read:' + path, path.endsWith('.json') ? 'contains:@joymind/' : 'contains:TICKET-'],
      budget,
    }));
    return { content: JSON.stringify({ version: 1, tasks }) };
  }
  const reads = request.messages.filter((m) => m.role === 'tool');
  const next = paths[reads.length];
  if (next) return { content: '', toolCalls: [{ id: 'next', name: 'fs.read', arguments: { path: next } }] };
  const content = reads
    .map((m, i) => {
      const path = paths[i]!;
      const file = JSON.parse(m.content) as { content: string };
      if (path.endsWith('.json')) {
        const manifest = JSON.parse(file.content) as { name: string; version: string };
        return path + '=' + manifest.name + '@' + manifest.version;
      }
      const value = file.content.match(/TICKET-\d+/)?.[0];
      return path + '=' + value;
    })
    .join(' ');
  return { content };
}

async function trial(workspacePath: string, expected: Map<string, string>, supervised: boolean) {
  const context = await createJoymindRuntime({ dbPath: ':memory:' });
  const { store, runtime } = context;
  let active = 0,
    peak = 0;
  const provider: ModelProvider = {
    capabilities: async () => ({ streaming: true, toolCalling: true, structuredOutput: true, vision: false }),
    async *stream(r) {
      peak = Math.max(++active, peak);
      try {
        await sleep(8, undefined, { signal: r.signal });
        const response = makeResponse(r);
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
    runtime.registerProvider('scripted', provider);
    const agent = selectAgent('reviewer');
    agent.spec.tools.allow = ['fs.read'];
    const goal =
      (expected.has('core.json') ? 'Identify package names and versions from ' : 'Report all ticket identifiers from ') +
      [...expected.keys()].join(', ');
    const start = performance.now();
    const run = supervised
      ? await runtime.supervise({ workspacePath, goal, tools: ['fs.read'], pricing })
      : await runtime.start({ workspacePath, goal, agent });
    for await (const page of runtime.pages(run.id)) void page;
    const elapsedMs = Math.round(performance.now() - start);
    const root = await runtime.get(run.id);
    const runs = store.tree(run.id);
    const events = (await Promise.all(runs.map((r) => store.listEvents(r.id)))).flat();
    const reads = events.filter((e) => e.type === 'tool.completed');
    const paths = await Promise.all(
      reads.map(async (e) => {
        const call = await store.getToolCall((e.payload as { toolCallId: string }).toolCallId);
        return call.toolName === 'fs.read' ? (call.arguments as { path: string }).path : 'unexpected';
      }),
    );
    const answer =
      (events.find((e) => e.runId === run.id && e.type === 'run.completed')?.payload as { content?: string } | undefined)?.content ??
      '';
    const facts: string[] = answer.match(/[\w.-]+=(?:TICKET-\d+|@joymind\/[\w-]+@[\w.-]+)/g) ?? [];
    const exact =
      facts.length === expected.size &&
      [...expected].every(([path, source]) => {
        if (!path.endsWith('.json')) return facts.includes(path + '=' + source);
        const { name, version } = JSON.parse(source) as { name: string; version: string };
        return facts.includes(path + '=' + name + '@' + version);
      });
    const state = store.graph(run.id);
    const references =
      !supervised ||
      (!!state &&
        state.tasks.length === expected.size &&
        state.tasks.every((task) => {
          const result = task.results[0];
          if (!result?.artifactId || !answer.includes(result.artifactId)) return false;
          const { artifact, text } = store.readOutput(result.artifactId);
          return (
            result.runId === task.runId &&
            artifact.runId === task.runId &&
            artifact.checksum === result.checksum &&
            result.summary === text &&
            facts.includes(text) &&
            text.startsWith(task.spec.title + '=')
          );
        }));
    const accounted =
      !supervised ||
      (!!state &&
        (['steps', 'toolCalls', 'inputTokens', 'outputTokens'] as const).every(
          (key) =>
            root.usage[key] === state.planning[key] + runs.filter((r) => r.parentRunId).reduce((sum, r) => sum + r.usage[key], 0),
        ));
    const unchanged =
      (await readdir(workspacePath)).length === expected.size &&
      (
        await Promise.all([...expected].map(async ([name, value]) => (await readFile(join(workspacePath, name), 'utf8')) === value))
      ).every(Boolean);
    const conflicts = events.filter((e) => ['permission.denied', 'tool.approval_required', 'tool.failed'].includes(e.type)).length;
    const evidence = paths.length === expected.size && [...expected.keys()].every((k) => paths.includes(k));
    const { steps, inputTokens, outputTokens, toolCalls } = root.usage;
    const estimatedCostUsd = (inputTokens * pricing.inputPerMillion + outputTokens * pricing.outputPerMillion) / 1e6;
    const checks =
      root.status === 'completed' &&
      exact &&
      evidence &&
      references &&
      accounted &&
      unchanged &&
      !conflicts &&
      toolCalls === expected.size &&
      peak === (supervised ? Math.min(expected.size, 2) : 1) &&
      runs.length === (supervised ? expected.size + 1 : 1) &&
      (!supervised || root.usage.estimatedCostUsd === estimatedCostUsd);
    return {
      passed: checks,
      exact,
      evidence,
      references,
      accounted,
      unchanged,
      conflicts,
      steps,
      toolCalls,
      peak,
      childRuns: runs.length - 1,
      inputTokens,
      outputTokens,
      estimatedCostUsd,
      elapsedMs,
    };
  } finally {
    await context.close();
  }
}

type Trial = Awaited<ReturnType<typeof trial>>;
const results: { scenario: string; width: number; single: Trial; supervisor: Trial }[] = [];
for (const scenario of ['project', '1', '2', '4']) {
  const width = scenario === 'project' ? 2 : Number(scenario);
  const dir = await mkdtemp(join(tmpdir(), 'joymind-readonly-'));
  try {
    const expected: Map<string, string> =
      scenario === 'project'
        ? new Map(
            await Promise.all(
              ['core', 'tools'].map(
                async (p) =>
                  [p + '.json', await readFile(new URL('../../packages/' + p + '/package.json', import.meta.url), 'utf8')] as const,
              ),
            ),
          )
        : new Map(Array.from({ length: width }, (_, i) => ['part-' + i + '.txt', 'TICKET-' + (1937 + width * 89 + i * 119)] as const));
    for (const [name, value] of expected) await writeFile(join(dir, name), value);
    const single = await trial(dir, expected, false);
    const supervisor = await trial(dir, expected, true);
    results.push({ scenario, width, single, supervisor });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
function summary(key: 'single' | 'supervisor') {
  const runs = results.map((pair) => pair[key]);
  return {
    passed: runs.filter((r) => r.passed).length,
    total: runs.length,
    tokens: runs.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0),
    estimatedCostUsd: runs.reduce((n, r) => n + r.estimatedCostUsd, 0),
    elapsedMs: runs.reduce((n, r) => n + r.elapsedMs, 0),
  };
}
const output = {
  version: 1,
  mode: 'offline-synthetic',
  pricing,
  gate: results.every((p) => p.single.passed && p.supervisor.passed),
  single: summary('single'),
  supervisor: summary('supervisor'),
  results,
};
const target = process.argv.indexOf('--out');
if (target !== -1) await writeFile(process.argv[target + 1]!, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output));
if (!output.gate) process.exitCode = 1;
