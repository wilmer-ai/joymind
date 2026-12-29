import type { ModelProvider, ModelRequest } from '@joymind/core';
import { z } from 'zod';
import { OpenAICompatibleProvider } from './openai-compatible.js';

const portSchema = z.number().int().min(1).max(65535);
const modelName = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,170}$/)
  .refine((n) => !/(?:^|[-:/])cloud(?:$|[-:/])/i.test(n));
const metadata = z.object({
  name: z.string(),
  digest: z.string().min(1),
  remote_model: z.unknown().optional(),
  remote_host: z.unknown().optional(),
});
const details = z.object({
  model_info: z.record(z.string(), z.unknown()).default({}),
  capabilities: z.array(z.string()).default([]),
  remote_model: z.unknown().optional(),
  remote_host: z.unknown().optional(),
});
const remote = (v: { remote_model?: unknown; remote_host?: unknown }) => !!(v.remote_model || v.remote_host);

async function read(port: number, name?: string, signal?: AbortSignal) {
  const base = 'http://127.0.0.1:' + portSchema.parse(port);
  const deadline = AbortSignal.timeout(6000);
  const res = await fetch(base + (name ? '/api/show' : '/api/tags'), {
    ...(name ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name }) } : {}),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    redirect: 'error',
  });
  if (!res.ok || !res.body) throw Error('Ollama unavailable');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.byteLength) > 2097152) throw Error('Ollama metadata too large');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
}
async function installed(port: number, signal?: AbortSignal) {
  const list = z.object({ models: z.array(metadata) }).parse(await read(port, undefined, signal));
  return list.models.filter((m) => !remote(m) && modelName.safeParse(m.name).success);
}
async function inspect(port: number, name: string, signal?: AbortSignal) {
  const r = details.parse(await read(port, name, signal));
  if (remote(r)) throw Error('Cloud model not allowed');
  const context = Object.entries(r.model_info).find(([key]) => key.endsWith('.context_length'))?.[1];
  return {
    toolCalling: r.capabilities.includes('tools'),
    context: typeof context === 'number' && Number.isSafeInteger(context) && context > 0 ? context : null,
  };
}
export async function discoverOllama(port: number) {
  const models = [];
  for (const model of (await installed(port)).slice(0, 32)) {
    try {
      models.push({ id: model.name + '@' + port, name: model.name, digest: model.digest, port, ...(await inspect(port, model.name)) });
    } catch {
      /* Only expose verified, locally installed models. */
    }
  }
  return models;
}
type LocalModel = Awaited<ReturnType<typeof discoverOllama>>[number];

// Separate from custom cloud credentials. No default endpoint, redirects or environment keys.
export class OllamaProvider implements ModelProvider {
  private selected = new Map<string, LocalModel>();
  async discover(port: number) {
    const models = await discoverOllama(port);
    this.selected = new Map(models.map((item) => [item.id, item]));
    return models;
  }
  private get(id: string) {
    const info = this.selected.get(id);
    if (!info) throw Error('Detect and select a local Ollama model first');
    return info;
  }
  async capabilities(model: string) {
    const info = this.get(model);
    return {
      streaming: true,
      structuredOutput: false,
      vision: false,
      toolCalling: info.toolCalling,
      protocol: 'chat/completions',
      endpoint: 'http://127.0.0.1:' + info.port + '/v1',
      maxContextTokens: Math.min(info.context ?? 4096, 8192),
      maxOutputTokens: 1024,
    };
  }
  async *stream(request: ModelRequest) {
    const info = this.get(request.model);
    if (
      !info.toolCalling ||
      !(await installed(info.port, request.signal)).some((m) => m.name === info.name && m.digest === info.digest) ||
      !(await inspect(info.port, info.name, request.signal)).toolCalling
    )
      throw Error('Local model changed. Detect again.');
    const provider = new OpenAICompatibleProvider({ baseUrl: 'http://127.0.0.1:' + info.port + '/v1', maxRetries: 0, timeoutMs: 120000 });
    yield* provider.stream({ ...request, model: info.name });
  }
}
