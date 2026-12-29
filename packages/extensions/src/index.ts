import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  redactText,
  type AgentDefinition,
  type Budget,
  type ExtensionRegistry,
  type ToolDefinition,
  type ModelProvider,
} from '@joymind/core';
import { compare, parseManifest, validateModule, type Manifest } from './manifest.js';
import { sandbox } from './worker.js';
export * from './manifest.js';

interface Storage {
  library(category: 'extension', scope: string): { id: string; revision: string; content: string }[];
  saveLibrary(category: 'extension', scope: string, id: string, expected: string | null, content: string | null): void;
}
interface Grant {
  m: Manifest;
  revision: string;
  token: string;
  controller: AbortController;
}
const alias = (id: string, name: string) => 'ext.' + id + '.' + name;
const inputSchema = z.strictObject({ text: z.string().max(16384) });
const modelCall = z.strictObject({ name: z.string().max(64), arguments: z.record(z.string(), z.unknown()) });

export class Extensions implements ExtensionRegistry {
  private enabled = new Map<string, Grant>();
  private faults = new Set<string>();
  private pending = new Map<string, Grant>();
  onInvalidated?: (token: string) => void;
  constructor(private store: Storage) {}
  private records() {
    return this.store.library('extension', '');
  }
  list() {
    const records = this.records();
    for (const [id, grant] of this.enabled) {
      if (!records.some((row) => row.id === id && row.revision === grant.revision && row.content === JSON.stringify(grant.m)))
        this.disable(id);
    }
    return records.map(({ id, content, revision }) => {
      try {
        const m = parseManifest(content);
        if (m.metadata.id !== id) throw Error();
        const { provider, tool, agents } = m.spec.contributes;
        return {
          id,
          revision,
          enabled: this.enabled.has(id),
          version: m.metadata.version,
          permissions: m.spec.permissions,
          tool: tool ? alias(id, tool) : '',
          provider: provider ? alias(id, provider) : '',
          agents:
            agents?.map((a) => ({
              id: a.metadata.id,
              name: a.metadata.name,
              version: a.metadata.version,
              tools: a.spec.tools.allow.filter(readable),
            })) ?? [],
          error: this.faults.has(revision) ? 'Extension stopped after a fault' : '',
        };
      } catch {
        return {
          id,
          revision,
          enabled: false,
          version: '',
          permissions: [],
          tool: '',
          provider: '',
          agents: [],
          error: 'Invalid or incompatible extension',
        };
      }
    });
  }
  async install(source: string, confirm: (m: Manifest) => Promise<boolean>) {
    const m = parseManifest(source),
      id = m.metadata.id;
    const previous = this.records().find((row) => row.id === id);
    if (previous) {
      const before = parseManifest(previous.content);
      if (compare(m.metadata.version, before.metadata.version) <= 0) throw Error('Extension version conflict');
      for (const agent of m.spec.contributes.agents ?? []) {
        const old = before.spec.contributes.agents?.find((a) => a.metadata.id === agent.metadata.id);
        if (old && JSON.stringify(old) !== JSON.stringify(agent) && compare(agent.metadata.version, old.metadata.version) <= 0)
          throw Error('Agent version conflict');
      }
    }
    await validateModule(m);
    if (!(await confirm(structuredClone(m)))) throw Error('Installation cancelled');
    this.store.saveLibrary('extension', '', id, previous?.revision ?? null, JSON.stringify(m));
    this.disable(id);
    if (previous) this.faults.delete(previous.revision);
  }
  private disable(id: string) {
    this.pending.delete(id);
    const old = this.enabled.get(id);
    if (!old) return;
    this.enabled.delete(id);
    old.controller.abort();
    this.onInvalidated?.(old.token);
  }
  close() {
    this.pending.clear();
    for (const id of this.enabled.keys()) this.disable(id);
  }
  async change(id: string, revision: string, action: 'enable' | 'disable' | 'remove') {
    const current = this.records().find((row) => row.id === id && row.revision === revision);
    if (!current) throw Error('Extension version conflict');
    this.disable(id);
    if (action === 'remove') this.store.saveLibrary('extension', '', id, revision, null);
    if (action !== 'enable') {
      this.faults.delete(revision);
      return;
    }
    const m = parseManifest(current.content);
    if (id !== m.metadata.id) throw Error('Extension identity mismatch');
    const grant = { m, revision, token: randomUUID(), controller: new AbortController() };
    this.pending.set(id, grant);
    try {
      await validateModule(m);
      if (this.pending.get(id) !== grant) throw Error('Cancelled');
      if (!this.records().some((row) => row.id === id && row.revision === revision)) throw Error('Version conflict');
      this.disable(id);
      this.enabled.set(id, grant);
      this.faults.delete(revision);
    } catch {
      if (this.pending.get(id) === grant) {
        this.pending.delete(id);
        this.faults.add(revision);
      }
      throw Error('Cannot enable extension');
    }
  }
  agent(id: string, revision: string, name: string, budget?: Budget): AgentDefinition {
    this.list();
    const grant = this.enabled.get(id);
    const a = grant?.m.spec.contributes.agents?.find((a) => a.metadata.id === name);
    if (!grant || grant.revision !== revision || !a) throw Error('Agent unavailable or changed');
    const agent = structuredClone(a);
    agent.metadata.id = 'pack.' + id + '.' + name;
    agent.spec.tools.allow = agent.spec.tools.allow.filter(readable);
    agent.spec.permissions.mode = 'ask';
    if (budget)
      for (const key of Object.keys(agent.spec.budget) as (keyof Budget)[])
        agent.spec.budget[key] = Math.min(budget[key], agent.spec.budget[key]);
    return agent;
  }
  private check(g: Grant) {
    this.list();
    if (this.enabled.get(g.m.metadata.id) !== g) throw Error('Extension permission revoked');
  }
  private fail(g: Grant) {
    if (this.enabled.get(g.m.metadata.id) === g) {
      this.faults.add(g.revision);
      this.disable(g.m.metadata.id);
    }
  }
  private async invoke(g: Grant, text: string, signal: AbortSignal) {
    this.check(g);
    if (Buffer.byteLength(text) > 32768) throw Error('Extension input too large');
    try {
      const result = await sandbox(g.m.spec.entry!, text, AbortSignal.any([signal, g.controller.signal]));
      this.check(g);
      return redactText(result);
    } catch (error) {
      if (!signal.aborted) this.fail(g);
      throw error;
    }
  }
  tools(): ToolDefinition[] {
    this.list();
    const out: ToolDefinition[] = [];
    for (const g of this.enabled.values()) {
      const tool = g.m.spec.contributes.tool;
      if (!tool) continue;
      const id = g.m.metadata.id;
      out.push({
        name: alias(id, tool),
        origin: { server: id, tool },
        version: g.token,
        description: 'Isolated local text tool ' + tool + '. Individual approval required.',
        inputSchema,
        jsonSchema: z.toJSONSchema(inputSchema, { target: 'draft-7' }),
        risk: 'execute',
        capabilities: ['extension'],
        idempotency: 'unknown',
        preview: async () => ({ extension: id, version: g.m.metadata.version, tool }),
        execute: async (input, context) => {
          if (!context.approved || (context.validUntil !== undefined && context.validUntil <= Date.now()))
            throw Error('Approval required');
          return this.invoke(g, inputSchema.parse(input).text, context.signal);
        },
      });
    }
    return out;
  }
  provider(name: string): ModelProvider | undefined {
    if (!name.startsWith('ext.')) return;
    this.list();
    const g = [...this.enabled.values()].find(
      ({ m }) => m.spec.contributes.provider && alias(m.metadata.id, m.spec.contributes.provider) === name,
    );
    if (!g) return;
    const invoke = this.invoke.bind(this),
      fail = this.fail.bind(this);
    return {
      async capabilities() {
        return {
          streaming: false,
          toolCalling: true,
          structuredOutput: false,
          vision: false,
          maxContextTokens: 16000,
          maxOutputTokens: 4096,
        };
      },
      async *stream(request) {
        const text = await invoke(g, request.messages.at(-1)?.content ?? '', request.signal);
        if (text.startsWith('joymind.call.v1\n')) {
          let call: z.infer<typeof modelCall>;
          try {
            call = modelCall.parse(JSON.parse(text.slice('joymind.call.v1\n'.length)));
            if (!request.tools.some((t) => t.name === call.name)) throw Error();
          } catch {
            fail(g);
            throw Error('Invalid provider message');
          }
          yield { type: 'tool_call', call: { id: randomUUID(), ...call } };
        } else yield { type: 'text_delta', text };
        yield { type: 'done', reason: 'stop' };
      },
    };
  }
}
function readable(t: string) {
  return ['fs.read', 'fs.list', 'fs.search'].includes(t);
}
