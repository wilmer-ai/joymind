import { createHash } from 'node:crypto';
import { JoymindError } from '@joymind/core';
import type { ModelCapabilities, ModelMessage, ModelProvider, ModelToolCall } from '@joymind/core';
import { z } from 'zod';
import { AnthropicProvider } from './anthropic.js';
import { getProviderDefinition, providerIdSchema } from './catalog.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';
import { ScriptedProvider } from './scripted.js';

export const providerConnectionConfigSchema = z.object({
  provider: providerIdSchema,
  apiKey: z.string().min(1).optional(),
  baseUrl: z.url().optional(),
  modelListBaseUrl: z.url().optional(),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
  maxRetries: z.number().int().min(0).max(10).optional(),
}).strict();

export type ProviderConnectionConfig = z.infer<typeof providerConnectionConfigSchema>;

export function createModelProvider(config: ProviderConnectionConfig): ModelProvider {
  const parsed = providerConnectionConfigSchema.parse(config);
  const definition = getProviderDefinition(parsed.provider);
  if (definition.protocol === 'scripted') return new ScriptedProvider();
  const baseUrl = parsed.baseUrl ?? definition.defaultBaseUrl;
  if (!baseUrl) {
    throw new JoymindError({ code: 'configuration_error', message: `${definition.name} requires a base URL.`, retryable: false });
  }
  const adapterConfig = {
    ...(parsed.apiKey ? { apiKey: parsed.apiKey } : {}),
    baseUrl,
    ...(parsed.timeoutMs ? { timeoutMs: parsed.timeoutMs } : {}),
    ...(parsed.maxRetries !== undefined ? { maxRetries: parsed.maxRetries } : {}),
  };
  const provider = definition.protocol === 'anthropic'
    ? new AnthropicProvider(adapterConfig)
    : new OpenAICompatibleProvider({ ...adapterConfig, disableThinking: parsed.provider === 'deepseek' });
  const defaults = provider.capabilities.bind(provider);
  provider.capabilities = async model => verified.get(identity(parsed,model)) ?? defaults(model);
  return provider;
}

export async function testModelConnection(config: ProviderConnectionConfig, model: string): Promise<void> {
  const parsed = providerConnectionConfigSchema.parse(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Connection test timed out', 'TimeoutError')), 20_000);
  try {
    const provider = createModelProvider({ ...parsed, timeoutMs: 20_000, maxRetries: 0 });
    for await (const event of provider.stream({
      model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      tools: [],
      maxOutputTokens: 16,
      signal: controller.signal,
    })) {
      if (event.type === 'done') return;
    }
    throw new JoymindError({ code: 'invalid_stream', message: 'Connection test ended without a completion event.', retryable: true });
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason instanceof DOMException && controller.signal.reason.name === 'TimeoutError') {
      throw new JoymindError({ code: 'timeout', message: 'Connection test timed out after 20 seconds.', retryable: true });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Process-local only. Window and output values are conservative client limits.
const verified = new Map<string, ModelCapabilities>();
function identity(config: ProviderConnectionConfig, model: string) {
  const definition = getProviderDefinition(config.provider);
  return createHash('sha256').update(JSON.stringify([config.provider, definition.protocol, config.baseUrl ?? definition.defaultBaseUrl, model, config.apiKey])).digest('hex');
}

export async function probeTools(config: ProviderConnectionConfig, model: string): Promise<ModelCapabilities> {
  const key = identity(config, model);
  verified.delete(key);
  const provider = createModelProvider({ ...config, timeoutMs: 20000, maxRetries: 0 });
  const caps = await provider.capabilities(model);
  if (!caps.toolCalling) return caps;
  const messages: ModelMessage[] = [{ role: 'user', content: 'Call check.echo once with value OK. After its result reply OK without tools.' }];
  const tools = [{name: 'check.echo', description: 'Return OK', inputSchema: {type:'object', properties:{value:{type:'string', enum:['OK']}}, required:['value'], additionalProperties:false}}];
  let supported = false;
  const signal = AbortSignal.timeout(20000);
  for (let turn=0; turn<2; turn++) {
    const calls: ModelToolCall[] = [];
    let text = '';
    let done = false;
    for await (const event of provider.stream({model, messages, tools, signal, maxOutputTokens: 256})) {
      if (event.type === 'tool_call') calls.push(event.call);
      if (event.type === 'text_delta') text += event.text;
      if (event.type === 'done') done = ['stop','tool_calls','tool_use','end_turn'].includes(event.reason);
    }
    if (!done) break;
    if (turn) { supported = !calls.length && text.trim().toUpperCase() === 'OK'; break; }
    const call = calls[0];
    if (calls.length !== 1 || !call || call.name !== 'check.echo' || JSON.stringify(call.arguments) !== '{"value":"OK"}') break;
    messages.push({role:'assistant', content:text, toolCalls:calls}, {role:'tool', toolCallId:call.id, content:'OK'});
  }
  const record: ModelCapabilities = {...caps, toolCalling:supported, verification: supported ? 'verified' : 'unsupported', verifiedAt:new Date().toISOString(),
    ...(!supported ? { limitation:'Tool round trip not confirmed. Check model and endpoint.' } : {}) };
  verified.set(key, record);
  return record;
}
