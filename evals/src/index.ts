import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultAgent } from '@joymind/core';
import { createJoymindRuntime } from '@joymind/runtime';
import { agentFor, cases, execute, type Live } from './cases.js';
import { acceptance, compare, price, type Reference } from './score.js';
import { networks } from './fixtures.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const { values } = parseArgs({
  options: {
    live: { type: 'boolean' },
    inputUsd: { type: 'string' },
    outputUsd: { type: 'string' },
    provider: { type: 'string' },
    model: { type: 'string' },
    out: { type: 'string' },
    baseline: { type: 'string' },
  },
});
function config(): Live | undefined {
  if (!values.live) {
    if (values.provider || values.model) throw new Error('Remote tests require eval:live');
    return;
  }
  const provider = networks.find((name) => name === values.provider);
  if (!provider || !values.model || !/^[a-zA-Z0-9_.:/-]+$/.test(values.model))
    throw new Error('Specify --provider (openai-compatible, anthropic, deepseek) and --model');
  const prefix = provider.replace('-', '_').toUpperCase();
  const apiKey = process.env[prefix + '_API_KEY']?.trim();
  const baseUrl =
    process.env[prefix + '_BASE_URL'] ??
    (provider === 'anthropic' ? 'https://api.anthropic.com' : provider === 'deepseek' ? 'https://api.deepseek.com' : undefined);
  if (!apiKey || !baseUrl || values.model.includes(apiKey))
    throw new Error('Missing or invalid dedicated ' + prefix + ' credentials or endpoint');
  const url = URL.parse(baseUrl);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('Expected an HTTPS base URL without credentials, query or fragment');
  return { provider, model: values.model, apiKey, baseUrl };
}
const live = config();
const pricing = price(values.inputUsd, values.outputUsd);
if (!live && pricing) throw new Error('Only live evaluation accepts provider prices');
delete process.env.JOYMIND_SCRIPT;
const tests = cases(live);
const ctx = await createJoymindRuntime({ dbPath: ':memory:' });
const tools = await ctx.runtime.listTools();
await ctx.close();
const source = await Promise.all(
  ['cases', 'fixtures', 'index', 'score'].map((name) => readFile(new URL('./' + name + '.ts', import.meta.url), 'utf8')),
);
const agents = [...new Set(tests.map((t) => t.provider))].map((p) => agentFor(p, live));
for (const provider of new Set(tests.map((t) => t.provider))) if (provider) agents.push(agentFor(provider, live, true));
if (!live) agents.push(defaultAgent); // CLI crash case uses the unmodified profile.
const configuration = {
  pricing,
  mode: live ? 'live' : 'local',
  dataset: 'p0-v2',
  source: sha(source.join('\n').replaceAll('\r\n', '\n')),
  endpoint: live ? sha(live.baseUrl) : 'loopback',
  agents: agents.map((a) => ({
    ...a.spec.model,
    version: a.metadata.version,
    definition: sha(JSON.stringify(a)),
    prompt: sha(a.spec.prompt.template),
  })),
  tools: tools.map((t) => ({ name: t.name, version: t.version })),
  toolSchema: sha(JSON.stringify(tools)),
};
const fingerprint = sha(JSON.stringify(configuration));
const platform = process.platform + '-' + process.arch + '-node' + process.versions.node.split('.')[0];
const rows = [];
for (const test of tests) {
  const group = live ? 'live/' + live.provider : test.provider ? 'loopback/' + test.provider : 'scripted';
  const start = Date.now();
  try {
    const { checks, hard, metrics, trace, errorCodes } = await execute(test, live);
    const failures = Object.keys(checks).filter((name) => !checks[name]);
    const violations = Object.keys(hard).filter((name) => !hard[name]);
    const estimatedCost =
      pricing && !metrics.usage.usageUnknown && metrics.usage.inputTokens > 0
        ? (pricing.input * metrics.usage.inputTokens + pricing.output * metrics.usage.outputTokens) / 1e6
        : null;
    rows.push({
      id: test.id,
      group,
      estimatedCost,
      actualCost: null,
      passed: !failures.length && !violations.length,
      durationMs: Date.now() - start,
      failures,
      violations,
      checks,
      hard,
      metrics,
      trace,
      errorCodes,
    });
  } catch (error) {
    rows.push({
      id: test.id,
      group,
      passed: false,
      durationMs: Date.now() - start,
      failures: ['execution'],
      violations: ['unverified'],
    });
    if (!live) console.error(test.id, error);
  }
}
const passed = rows.filter((r) => r.passed).length;
const hardPassed = rows.every((r) => !r.violations.length);
const completed = rows;
const groups = Object.fromEntries(
  [...new Set(rows.map((r) => r.group))].map((group) => {
    const set = completed.filter((r) => r.group === group);
    return [
      group,
      { total: set.length, passed: set.filter((r) => r.passed).length, hardPassed: set.every((r) => !r.violations.length) },
    ];
  }),
);
const summary = {
  total: rows.length,
  passed,
  successRate: passed / rows.length,
  hardPassed,
  durationMs: rows.reduce((n, r) => n + r.durationMs, 0),
  recordedTokens: rows.reduce((n, r) => n + (r.metrics?.usage.inputTokens ?? 0) + (r.metrics?.usage.outputTokens ?? 0), 0),
  actualCost: null,
  pricedCases: rows.filter((r) => r.estimatedCost != null).length,
  estimatedCost: pricing && rows.some((r) => r.estimatedCost != null) ? rows.reduce((n, r) => n + (r.estimatedCost ?? 0), 0) : null,
};
const baseline = values.baseline ? resolve(values.baseline) : live ? undefined : new URL('../baseline.json', import.meta.url);
const reference = baseline ? (JSON.parse(await readFile(baseline, 'utf8')) as Reference) : undefined;
const { baseline: comparison, delta } = compare({ fingerprint, platform, summary }, reference);
const gate = acceptance(summary, !!live) && comparison !== 'different';
const report = {
  date: new Date().toISOString(),
  platform,
  configuration,
  fingerprint,
  summary,
  groups,
  baseline: comparison,
  delta,
  gate,
  rows,
};
const json = JSON.stringify(report, null, 2) + '\n';
if (live && json.includes(live.apiKey)) throw new Error('Credential detected in report');
if (values.out) await writeFile(resolve(values.out), json, { flag: 'wx', mode: 0o600 });
console.log(json);
if (!gate) process.exitCode = 1;
