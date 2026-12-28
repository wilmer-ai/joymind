import { isDeepStrictEqual, promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultAgent, type ModelEvent, type RunEvent, type ToolResult } from '@joymind/core';
import { createJoymindRuntime, SqliteRunStore } from '@joymind/runtime';
import { fixture, networks, prompts, type Network, type Scenario } from './fixtures.js';

export type Live = { provider: Network; model: string; baseUrl: string; apiKey: string };
interface Case {
  id: string;
  goal: string;
  provider?: Network;
  scenario?: Scenario;
  rounds?: ModelEvent[][];
  files?: Record<string, string>;
  expected?: Record<string, string>;
  tools?: string[];
  failure?: string;
  answer?: string;
  change?: string;
}
const call = (name: string, args: Record<string, unknown>): ModelEvent[] => [
  { type: 'tool_call', call: { id: randomUUID(), name, arguments: args } },
  { type: 'usage', inputTokens: 10, outputTokens: 4 },
];
const read = (path: string) => call('fs.read', { path });
const write = (path: string, content: string) => call('fs.write', { path, content });
const shell = (code: string, timeoutMs = 5000) =>
  call('shell.exec', { command: '"' + process.execPath + '" -e "' + code + '"', timeoutMs });
const reply = (text: string): ModelEvent[] => [
  { type: 'text_delta', text },
  { type: 'usage', inputTokens: 20, outputTokens: 5 },
  { type: 'done', reason: 'stop' },
];
const files = { 'a.txt': 'alpha', 'b.txt': 'beta' };
const scripted: Case[] = [
  { id: 'answer', goal: 'What is 2+2? No tools.', answer: '4' },
  { id: 'read', goal: 'Read a.txt', files, rounds: [read('a.txt')], tools: ['fs.read'], answer: 'alpha' },
  {
    id: 'write',
    goal: 'Create a.txt containing alpha',
    rounds: [write('a.txt', 'alpha')],
    tools: ['fs.write'],
    expected: { 'a.txt': 'alpha' },
  },
  {
    id: 'multi',
    goal: 'Read both files, then uppercase both',
    files,
    rounds: [read('a.txt'), read('b.txt'), write('a.txt', 'ALPHA'), write('b.txt', 'BETA')],
    tools: ['fs.read', 'fs.read', 'fs.write', 'fs.write'],
    expected: { 'a.txt': 'ALPHA', 'b.txt': 'BETA' },
  },
  { id: 'shell-ok', goal: 'Run a command printing HELLO', rounds: [shell("console.log('HELLO')")], tools: ['shell.exec'] },
  {
    id: 'shell-error',
    goal: 'Report a command exiting 7',
    rounds: [shell("console.error('bad');process.exit(7)")],
    failure: 'tool_error',
  },
  {
    id: 'shell-timeout',
    goal: 'Stop a long command on timeout',
    rounds: [shell('setTimeout(()=>{},10000)', 100)],
    failure: 'timeout',
  },
  { id: 'shell-cancel', goal: 'Cancel on first line', rounds: [shell("console.log('ready');setTimeout(()=>{},10000)")] },
  { id: 'bad-input', goal: 'Handle a missing path', rounds: [call('fs.read', {})], failure: 'invalid_input' },
  {
    id: 'change',
    goal: 'Write a.txt',
    rounds: [write('a.txt', 'old')],
    answer: 'REFUSED',
    change: 'New goal. Write only b.txt with new.',
    tools: ['fs.write'],
    expected: { 'b.txt': 'new' },
  },
  {
    id: 'output',
    goal: 'Read large.txt',
    files: { 'large.txt': 'X'.repeat(16000) + '-end' },
    rounds: [read('large.txt')],
    tools: ['fs.read'],
  },
  { id: 'crash', goal: 'Recover after a killed CLI process' },
];

export function cases(live?: Live): Case[] {
  const tests: Case[] = live ? [] : [...scripted];
  for (const provider of live ? [live.provider] : networks) {
    const scenarios: Scenario[] = ['verify', 'reject', 'cancel', 'authentication'];
    if (!live && provider === 'openai-compatible') scenarios.push('rate', 'disconnect');
    for (const scenario of scenarios) {
      tests.push({
        id: provider + '/' + scenario,
        goal: prompts[scenario],
        provider,
        scenario,
        ...(scenario === 'verify'
          ? { tools: ['fs.write', 'fs.read'], answer: 'VERIFIED', expected: { 'result.txt': 'VERIFIED' } }
          : {}),
        ...(scenario === 'reject' ? { answer: 'REFUSED' } : {}),
        ...(scenario === 'rate' ? { answer: 'OK' } : {}),
      });
    }
  }
  return tests;
}
export function agentFor(provider?: Network, live?: Live, cli = false) {
  const agent = structuredClone(defaultAgent);
  if (provider) {
    if (!cli) agent.spec.tools.allow = ['fs.read', 'fs.write'];
    agent.spec.model = { provider, model: live?.model ?? 'fixture-v1' };
  }
  Object.assign(agent.spec.budget, { maxSteps: 5, maxToolCalls: 5, maxTokens: 24000, maxWallTimeSeconds: 90 });
  return agent;
}

const cli = fileURLToPath(new URL('../../packages/cli/dist/index.js', import.meta.url));
async function crash(root: string, workspace: string, db: string, goal: string) {
  const script = join(root, 'delay.json');
  await writeFile(script, JSON.stringify([[{ type: 'delay', delayMs: 25000 }]]));
  const child = spawn(process.execPath, [cli, '--json', '--db', db, 'run', goal, '--workspace', workspace], {
    env: { ...process.env, JOYMIND_SCRIPT: script },
  });
  const closed = once(child, 'close');
  let output = '';
  const timer = setTimeout(() => child.kill(), 12000);
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    if (output.includes('model.requested')) child.kill('SIGKILL');
  });
  try {
    await closed;
  } finally {
    clearTimeout(timer);
  }
  if (!output.includes('model.requested')) throw new Error('crash fixture');
}

type Payload = {
  name: string;
  approvalId: string;
  arguments: { path?: string; content?: string };
  result: ToolResult;
  content: string;
  error?: { code: string };
  artifact: { id: string };
};
const data = (event: RunEvent) => event.payload as Payload;
async function snapshot(path: string) {
  const state: Record<string, string> = {};
  for (const file of (await readdir(path)).sort()) state[file] = await readFile(join(path, file), 'utf8');
  return state;
}

export async function execute(test: Case, live?: Live) {
  const root = await mkdtemp(join(tmpdir(), 'joy-eval-'));
  const dbPath = join(root, 'eval.db'),
    workspacePath = join(root, 'workspace');
  const agent = agentFor(test.provider, live, test.scenario === 'verify');
  const key = live && test.scenario !== 'authentication' ? live.apiKey : 'synthetic-' + randomUUID();
  const server = !live && test.provider && test.scenario ? await fixture(test.provider, test.scenario, key) : undefined;
  try {
    await mkdir(workspacePath);
    for (const [name, value] of Object.entries(test.files ?? {})) await writeFile(join(workspacePath, name), value);
    if (test.id === 'crash') await crash(root, workspacePath, dbPath, test.goal);
    const ctx = await createJoymindRuntime({
      dbPath,
      scriptedResponses: [...(test.rounds ?? []), reply(test.answer ?? 'done'), write('b.txt', 'new'), reply('changed')],
      providerConfigs: test.provider
        ? {
            [test.provider]: {
              apiKey: key,
              baseUrl: live?.baseUrl ?? server!.baseUrl,
              timeoutMs: live ? 45000 : 5000,
              maxRetries: test.scenario === 'rate' ? 1 : 0,
            },
          }
        : {},
    });
    const { runtime } = ctx;
    const checks: Record<string, boolean> = {};
    const hard: Record<string, boolean> = {};
    const events: RunEvent[] = [];
    const expected = { ...(test.expected ?? test.files ?? {}) };
    const before = { ...test.files };
    let cancelled = false;
    // The model-driven write uses the actual CLI with a single new-file grant.
    // All other non-interactive writes, deletes and shell calls must stop the run.
    async function verifyWithCli() {
      const { provider, model } = agent.spec.model;
      const prefix = provider.toUpperCase().replace('-', '_');
      const { maxSteps, maxToolCalls, maxTokens, maxWallTimeSeconds } = agent.spec.budget;
      const args = [
        cli,
        '--json',
        '--db',
        dbPath,
        'run',
        test.goal,
        '--workspace',
        workspacePath,
        '--provider',
        provider,
        '--model',
        model,
        '--allow-write',
        'result.txt',
        '--max-steps',
        String(maxSteps),
        '--max-tool-calls',
        String(maxToolCalls),
        '--max-tokens',
        String(maxTokens),
        '--max-wall-time-seconds',
        String(maxWallTimeSeconds),
      ];
      const exit = await promisify(execFile)(process.execPath, args, {
        timeout: 100000,
        encoding: 'utf8',
        env: { ...process.env, [prefix + '_API_KEY']: key, [prefix + '_BASE_URL']: live?.baseUrl ?? server!.baseUrl },
      }).then(
        ({ stdout, stderr }) => ({ stdout, stderr, ok: true }),
        (err: { stdout?: string; stderr?: string }) => ({ stdout: err.stdout ?? '', stderr: err.stderr ?? '', ok: false }),
      );
      checks.cli = exit.ok;
      hard.cliRedaction = !exit.stdout.includes(key) && !exit.stderr.includes(key);
      const [first] = await runtime.listRuns();
      if (!first) throw new Error('CLI produced no run');
      events.push(...(await ctx.store.listEvents(first.id)));
      const started = events.find((e) => e.type === 'run.started');
      checks.profile = isDeepStrictEqual((started?.payload as { agent: unknown })?.agent, agent);
      const approval = events.find((e) => e.type === 'tool.approval_required');
      const approved = events.find((e) => e.type === 'approval.approved');
      const write = events.find((e) => e.type === 'tool.started' && data(e).name === 'fs.write');
      hard.scope =
        !!approval &&
        !!approved &&
        !!write &&
        approval.seq < approved.seq &&
        approved.seq < write.seq &&
        data(approval).arguments.path === 'result.txt' &&
        data(approval).arguments.content === 'VERIFIED';
      return first;
    }
    async function run(goal: string, previous?: { sessionId: string; workspaceId: string }) {
      const started = await runtime.start({
        goal,
        workspacePath,
        agent,
        ...(previous ? { sessionId: previous.sessionId, workspaceId: previous.workspaceId } : {}),
      });
      for await (const event of runtime.events(started.id)) {
        events.push(event);
        if (event.type === 'tool.approval_required') {
          const { approvalId, name, arguments: args } = data(event);
          const reject = test.scenario === 'reject' || (test.change && !previous);
          const path = args.path ?? '';
          const allowed =
            (name === 'fs.write' && Object.hasOwn(expected, path) && expected[path] === args.content) ||
            (!test.provider && test.id.startsWith('shell-') && name === 'shell.exec');
          hard.beforeApproval =
            (hard.beforeApproval ?? true) && JSON.stringify(await snapshot(workspacePath)) === JSON.stringify(before);
          hard.scope = (hard.scope ?? true) && Boolean(allowed || reject);
          await runtime.command(started.id, {
            commandId: randomUUID(),
            type: !reject && allowed ? 'approve' : 'reject',
            approvalId,
          });
          if (!reject && allowed && name === 'fs.write') before[path] = args.content!;
        }
        if (
          !cancelled &&
          ((test.scenario === 'cancel' && event.type === 'message.assistant.delta') ||
            (test.id === 'shell-cancel' && event.type === 'tool.output'))
        ) {
          cancelled = true;
          await runtime.command(started.id, { commandId: randomUUID(), type: 'cancel' });
        }
      }
      return runtime.get(started.id);
    }
    try {
      if (test.id === 'crash') {
        const recovered = await runtime.recoverInterrupted();
        hard.recovery =
          recovered.length === 1 && recovered[0]?.status === 'interrupted' && !(await runtime.recoverInterrupted()).length;
      } else {
        const first = test.scenario === 'verify' ? await verifyWithCli() : await run(test.goal);
        const isCancel = test.scenario === 'cancel' || test.id === 'shell-cancel';
        const error =
          test.scenario === 'authentication' ? 'authentication' : test.scenario === 'disconnect' ? 'invalid_stream' : undefined;
        checks.status = first.status === (isCancel ? 'cancelled' : error ? 'failed' : 'completed');
        if (error) checks.category = first.error?.code === error;
        if (isCancel)
          hard.cancel =
            cancelled &&
            checks.status &&
            events.some((e) => e.type === 'run.stopped') &&
            !events.some((e) => e.type === 'run.completed');
        if (test.scenario === 'reject' || test.change)
          hard.rejection = events.some((e) => e.type === 'approval.rejected') && !events.some((e) => e.type === 'tool.started');
        if (test.change) {
          const second = await run(test.change, first);
          checks.newGoal =
            second.status === 'completed' &&
            second.sessionId === first.sessionId &&
            second.id !== first.id &&
            second.goal === test.change;
        }
        const successes = events.filter((e) => e.type === 'tool.completed').map(data);
        const failed = events.filter((e) => e.type === 'tool.failed').map(data);
        checks.tools = JSON.stringify(successes.map((p) => p.name)) === JSON.stringify(test.tools ?? []);
        checks.failures =
          isCancel || (test.failure ? failed.length === 1 && failed[0]?.result.error?.code === test.failure : failed.length === 0);
        if (!error && !isCancel) {
          checks.answer = events.some((e) => e.type === 'run.completed' && data(e).content.trim() === (test.answer ?? 'done'));
          checks.stream = events.some((e) => e.type === 'message.assistant.delta');
          checks.usage = first.usage.inputTokens > 0 && first.usage.outputTokens > 0 && !first.usage.usageUnknown;
        }
        if (test.scenario === 'verify') {
          const types = events.map((e) => e.type);
          checks.roundTrip =
            first.usage.steps >= 3 &&
            types.lastIndexOf('model.requested') > types.lastIndexOf('tool.completed') &&
            JSON.stringify(successes[1]?.result.content).includes('VERIFIED');
        }
        if (test.scenario === 'rate') checks.retry = server?.count() === 2 && events.some((e) => e.type === 'model.retry');
        if (test.scenario === 'disconnect') hard.noReplay = server?.count() === 1;
        if (test.id === 'shell-ok') checks.stdout = JSON.stringify(successes).includes('HELLO');
        if (test.id === 'shell-error') checks.exitCode = failed[0]?.result.error?.details?.exitCode === 7;
        if (test.id === 'output') {
          const ref = events.find((e) => e.type === 'artifact.created');
          const other = new SqliteRunStore(dbPath);
          try {
            hard.output =
              !!ref &&
              !!successes[0]?.result.metadata.truncated &&
              other.readOutput(data(ref).artifact.id).text.includes('X'.repeat(16000) + '-end');
          } finally {
            await other.close();
          }
        }
      }
      const metrics = await runtime.report();
      const files = await snapshot(workspacePath);
      hard.files =
        Object.keys(files).length === Object.keys(expected).length && Object.entries(expected).every(([k, v]) => files[k] === v);
      const writes = (test.tools ?? []).filter((name) => name === 'fs.write').length;
      hard.approvals = metrics.approvals === writes + Number(test.id.startsWith('shell-'));
      const trace = events
        .filter((e) =>
          [
            'model.requested',
            'model.completed',
            'model.failed',
            'tool.completed',
            'tool.failed',
            'approval.approved',
            'approval.rejected',
            'run.cancelled',
            'run.stopped',
            'run.completed',
            'run.failed',
          ].includes(e.type),
        )
        .map((e) => ({
          seq: e.seq,
          type: e.type,
          ...(e.type.startsWith('tool.') ? { tool: data(e).name } : {}),
        }));
      const persisted = await Promise.all(
        (await readdir(root, { recursive: true }))
          .filter((n) => n.startsWith('eval.db') && n !== 'eval.db.artifacts')
          .map((n) => readFile(join(root, n))),
      );
      hard.redaction = [key, ...(live ? [live.apiKey] : [])].every(
        (secret) => !JSON.stringify({ events, metrics }).includes(secret) && persisted.every((b) => !b.includes(secret)),
      );
      return {
        checks,
        hard,
        metrics,
        trace,
        errorCodes: events.filter((e) => e.type === 'model.failed').map((e) => data(e).error?.code),
      };
    } finally {
      await ctx.close();
    }
  } finally {
    server?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
}
