import { describe, expect, it } from 'vitest';
import {
  commandSchema,
  desktopGraphSchema,
  listRunsSchema,
  mcpSchema,
  connectionTestSchema,
  preferencesInputSchema,
  secretSaveSchema,
  startRunSchema,
  subscribeSchema,
} from './contracts.js';

describe('desktop IPC schemas', () => {
  it('bounds task history queries and accepts only known statuses', () => {
    const page = { offset: 0, limit: 20 };
    expect(listRunsSchema.parse({ ...page, status: 'waiting_for_input', query: '  测试  ' }).query).toBe('测试');
    expect(() => listRunsSchema.parse({ ...page, status: 'unknown' })).toThrow();
    expect(() => listRunsSchema.parse({ ...page, query: 'x'.repeat(201) })).toThrow();
  });

  it('binds a confirmed plan to a session and requires fresh approvals', () => {
    const base = { workspacePath: '.', goal: 'Plan', provider: 'scripted', model: 'test', permissionMode: 'ask' };
    const plan = { id: 'e97135e2-66e7-4f1c-bd3f-97b3d52bbc5b', scope: 'docs', criteria: 'tested' };
    expect(() => startRunSchema.parse({ ...base, plan })).toThrow();
    expect(() => startRunSchema.parse({ ...base, plan, sessionId: 'x', permissionMode: 'auto' })).toThrow();
    expect(startRunSchema.parse({ ...base, plan, sessionId: 'x' }).plan).toEqual(plan);
    expect(() => startRunSchema.parse({ ...base, agent: 'planner', permissionMode: 'auto' })).toThrow();
    expect(() => startRunSchema.parse({ ...base, reference: { content: 'unverified' } })).toThrow();
  });

  it('separates MCP control, local models and shared credentials', () => {
    expect(() => mcpSchema.parse({ action: 'start', command: 'node' })).toThrow();
    expect(() => mcpSchema.parse({ action: 'permit', name: 'echo', allow: true })).toThrow();
    expect(() => mcpSchema.parse({ action: 'status', env: { HOME: 'x' } })).toThrow();
    expect(() => secretSaveSchema.parse({ provider: 'ollama', apiKey: 'private' })).toThrow();
  });

  it('rejects unknown fields and malformed run commands', () => {
    expect(() =>
      startRunSchema.parse({
        workspacePath: '.',
        goal: 'test',
        provider: 'scripted',
        model: 'scripted-default',
        permissionMode: 'ask',
        apiKey: 'not-allowed',
      }),
    ).toThrow();
    expect(() => commandSchema.parse({ runId: 'run', command: { commandId: 'command', type: 'approve' } })).toThrow();
    expect(() => subscribeSchema.parse({ subscriptionId: 'sub', runId: 'run', afterSeq: -1 })).toThrow();
  });

  it('requires a per-run delegation and rejects malformed budget or agent', () => {
    const base = { workspacePath: '.', goal: 'goal', model: 'offline', provider: 'scripted', permissionMode: 'autonomous' };
    expect(() => startRunSchema.parse(base)).toThrow();
    expect(startRunSchema.parse({ ...base, delegated: true }).permissionMode).toBe('autonomous');
    expect(() => startRunSchema.parse({ ...base, delegated: true, budget: { maxSteps: -1 } })).toThrow();
    expect(() => startRunSchema.parse({ ...base, delegated: true, agent: 'custom' })).toThrow();
  });

  it('accepts provider secrets only through the dedicated schema', () => {
    expect(secretSaveSchema.parse({ provider: 'openai', apiKey: 'secret' })).toEqual({ provider: 'openai', apiKey: 'secret' });
    expect(secretSaveSchema.parse({ provider: 'deepseek', apiKey: 'secret' })).toMatchObject({ provider: 'deepseek' });
    expect(() => secretSaveSchema.parse({ provider: 'scripted', apiKey: 'secret' })).toThrow();
    expect(() => secretSaveSchema.parse({ provider: 'openai', apiKey: '' })).toThrow();
  });

  it('validates bilingual preferences and DeepSeek connection settings', () => {
    expect(
      preferencesInputSchema.parse({
        locale: 'en-US',
        workspacePath: 'C:\\Projects\\demo',
        provider: 'deepseek',
        models: { deepseek: 'deepseek-v4-pro' },
        baseUrls: { deepseek: 'https://api.deepseek.com' },
        modelListBaseUrls: { qwen: 'https://workspace.cn-beijing.maas.aliyuncs.com' },
        permissionMode: 'auto',
        runDetail: 'compact',
        showToolTimeline: false,
      }),
    ).toMatchObject({ locale: 'en-US', provider: 'deepseek' });
    expect(connectionTestSchema.parse({ provider: 'deepseek', model: 'deepseek-flash' })).toMatchObject({ provider: 'deepseek' });
    expect(
      connectionTestSchema.parse({
        provider: 'qwen',
        model: 'qwen3.7-plus',
        modelListBaseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com',
      }),
    ).toMatchObject({ provider: 'qwen' });
    expect(() => connectionTestSchema.parse({ provider: 'deepseek', model: 'x', baseUrl: 'not-a-url' })).toThrow();
    expect(() =>
      preferencesInputSchema.parse({ locale: 'fr-FR', workspacePath: '', provider: 'openai', models: {}, baseUrls: {} }),
    ).toThrow();
  });
});

it('does not allow extension selections to inherit write authority or override a cloud destination', () => {
  const selection = { id: 'demo', name: 'test', revision: '0d4cd4d2-7ad2-4de6-8647-d4343e3b0771' };
  const input = {
    workspacePath: '.',
    goal: 'read',
    model: 'echo',
    provider: 'scripted',
    permissionMode: 'ask',
    agent: 'reviewer',
    extensionProvider: selection,
  };
  expect(startRunSchema.parse(input)).toMatchObject(input);
  for (const change of [
    { delegated: true },
    { agent: 'coding-assistant' },
    { provider: 'openai' },
    { permissionMode: 'auto' },
    { pack: { ...selection, permissions: ['execute'] } },
  ])
    expect(() => startRunSchema.parse({ ...input, ...change })).toThrow();
});

it('accepts only explicit host-authorized graph inputs on desktop IPC', () => {
  const base = { workspacePath: '.', goal: 'Review', model: { provider: 'scripted', model: 'demo' } };
  expect(desktopGraphSchema.parse(base).limits.providerConcurrency).toBe(2);
  for (const unsafe of [
    { permissionMode: 'autonomous' },
    { writePaths: ['doc.txt'] },
    { tools: ['fs.write'] },
    { sessionId: 'old' },
    { model: { provider: 'ext.example', model: 'demo' } },
    { allowedArtifactIds: [] },
    { limits: { maxDepth: 9 } },
  ]) {
    expect(() => desktopGraphSchema.parse({ ...base, ...unsafe })).toThrow();
  }
});
