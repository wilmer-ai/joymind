import { describe, expect, it } from 'vitest';
import {
  agentDefinitionSchema,
  budgetSchema,
  defaultAgent,
  estimateTokens,
  ContextManager,
  assertTransition,
  JoymindError,
} from './index.js';

describe('domain contracts', () => {
  it('applies budgets and rejects unknown fields', () => {
    expect(budgetSchema.parse({}).maxSteps).toBe(40);
    expect(() => agentDefinitionSchema.parse({ ...defaultAgent, unexpected: true })).toThrow();
    expect(agentDefinitionSchema.parse(defaultAgent).spec.budget.maxToolCalls).toBe(60);
  });

  it('enforces terminal states and legal resume', () => {
    expect(() => assertTransition('running', 'paused')).not.toThrow();
    expect(() => assertTransition('completed', 'running')).toThrow(JoymindError);
    expect(() => assertTransition('interrupted', 'running')).not.toThrow();
  });
});

describe('ContextManager', () => {
  it('retains system instructions and the current goal under pressure', () => {
    const messages = [
      { role: 'system' as const, content: 'safety' },
      { role: 'user' as const, content: 'original goal' },
      ...Array.from({ length: 100 }, (_, index) => ({ role: 'assistant' as const, content: `-${index}-`.repeat(500) })),
      { role: 'tool' as const, toolCallId: 'last', content: 'recent result' },
    ];
    const result = new ContextManager().build(messages, {
      streaming: true,
      toolCalling: true,
      structuredOutput: false,
      vision: false,
      maxContextTokens: 2000,
    });
    expect(estimateTokens(result)).toBeLessThanOrEqual(2100);
    expect(result[0]?.content).toBe('safety');
    expect(result.some((message) => message.content === 'original goal')).toBe(true);
    expect(result.at(-1)?.content).toContain('recent result');
    expect(result.at(-1)?.role).not.toBe('tool');
  });
});

it('keeps parallel tool results together in a bilingual context and rejects oversized goals', () => {
  const caps = { streaming: true, toolCalling: true, structuredOutput: false, vision: false, maxContextTokens: 1000, maxOutputTokens: 100 };
  const calls = ['A', 'B'].map((id) => ({ id, name: 'fs.read', arguments: { path: id } }));
  const manager = new ContextManager();
  const result = manager.build(
    [
      { role: 'system', content: '中文 system' },
      { role: 'user', content: '目标 goal' },
      { role: 'assistant', content: 'x'.repeat(20000) },
      { role: 'assistant', content: '', toolCalls: calls },
      ...calls.map((c) => ({ role: 'tool' as const, toolCallId: c.id, content: '返回 result'.repeat(4000) })),
    ],
    caps,
  );
  expect(result.filter((m) => m.role === 'tool').map((m) => m.toolCallId)).toEqual(['A', 'B']);
  expect(result.find((m) => m.toolCalls)?.toolCalls).toEqual(calls);
  expect(estimateTokens(result)).toBeLessThanOrEqual(900);
  expect(() => manager.build([{ role: 'user', content: '长'.repeat(15000) }], caps)).toThrow('Shorten');
});
