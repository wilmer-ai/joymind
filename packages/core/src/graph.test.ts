import { describe, it, expect } from 'vitest';
import { compilePlan, controlSchema, planSchema, transitions } from './graph.js';
import { budgetSchema } from './types.js';

const budget = { maxTokens: 5000, maxToolCalls: 2, maxWallTimeSeconds: 60, maxSteps: 4 };
const task = (id: string, opts: object = {}) => ({
  id,
  title: id,
  objective: 'inspect ' + id,
  acceptanceCriteria: ['contains:ok'],
  budget,
  ...opts,
});
const build = (tasks: unknown[], control: object = {}, cap: object = {}) =>
  compilePlan(planSchema.parse({ version: 1, tasks }), controlSchema.parse(control), budgetSchema.parse(cap));

describe('read-only plan protocol', () => {
  it.each([
    ['missing budget', [task('a', { budget: undefined })]],
    ['missing acceptance', [task('a', { acceptanceCriteria: [] })]],
    ['unverifiable', [task('a', { acceptanceCriteria: ['trust me'] })]],
    ['write', [task('a', { tools: ['fs.write'] })]],
    ['inline host override', [task('a', { limits: { maxDepth: 6 } })]],
    ['artifact outside grant', [task('a', { inputArtifactIds: ['123e4567-e89b-12d3-a456-426614174000'] })]],
    ['implicit input', [task('a'), task('b', { inputsFrom: ['a'] })]],
    ['duplicate ID', [task('a'), task('a', { objective: 'different' })]],
    ['normalized duplicate', [task('a'), task('b', { objective: 'INSPECT　Ａ!' })]],
    ['repeated alternative', [task('a', { alternatives: ['inspect A.'] })]],
    ['unknown parent', [task('a', { parentId: 'x' })]],
    ['self delegation', [task('a', { parentId: 'a' })]],
    ['cycle', [task('a', { dependsOn: ['b'] }), task('b', { dependsOn: ['a'] })]],
    ['parent cycle', [task('a', { parentId: 'b' }), task('b', { parentId: 'a' })]],
    ['cross-level dependency', [task('a'), task('b', { parentId: 'a', dependsOn: ['a'] })]],
    ['group cannot replan', [task('a', { alternatives: ['retry'] }), task('b', { parentId: 'a' })]],
  ] as const)('rejects %s', (_, tasks) => expect(() => build([...tasks])).toThrow());
  it('schedules diamonds deterministically and propagates blocking', () => {
    const g = build([
      task('d', { dependsOn: ['c', 'b'] }),
      task('b', { dependsOn: ['a'] }),
      task('c', { dependsOn: ['a'] }),
      task('a'),
    ]);
    const advance = () => transitions(g).map((t) => t.spec.id);
    expect(advance()).toEqual(['a']);
    expect(advance()).toEqual([]);
    g.tasks[0]!.status = 'succeeded';
    expect(advance()).toEqual(['b', 'c']);
    g.tasks[1]!.status = 'failed';
    expect(advance()).toEqual(['d']);
    expect(g.tasks[3]?.status).toBe('blocked');
  });
  it('reserves all retries, parent budgets and costs before scheduling', () => {
    const plans = [task('a', { alternatives: ['retry'] }), task('b')];
    for (const limits of [{ maxChildren: 2 }, { maxTotalRuns: 3 }, { maxReplans: 0 }])
      expect(() => build(plans, { limits })).toThrow(/limit/);
    for (const cap of [{ maxSteps: 11 }, { maxToolCalls: 5 }, { maxTokens: 14999 }, { maxWallTimeSeconds: 59 }])
      expect(() => build(plans, {}, cap)).toThrow(/budget|deadline/);
    expect(() => build(plans, { pricing: { inputPerMillion: 1, outputPerMillion: 10, maxCostUsd: 0.1 } })).toThrow(/cost/);
    expect(() => build([task('a'), task('b', { parentId: 'a' }), task('c', { parentId: 'a' })])).toThrow(/budget/);
  });
  it('intersects grants down the entire parent chain', () => {
    const nested = [task('a', { tools: ['fs.read'] }), task('b', { parentId: 'a', tools: ['fs.search', 'fs.read'] })];
    expect(build(nested).tasks[1]?.tools).toEqual(['fs.read']);
    expect(() => build(nested, { tools: ['fs.search'] })).toThrow(/permission/);
    expect(() => build(nested, { limits: { maxDepth: 1 } })).toThrow(/depth/);
  });
});
