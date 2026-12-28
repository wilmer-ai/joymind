import { JoymindError } from './errors.js';
import type { ModelCapabilities, ModelMessage } from './types.js';

// Reserve extra space for message framing and for multi-byte text.
export function estimateTokens(messages: ModelMessage[]): number {
  return messages.reduce((sum, m) => sum + 8 + Math.ceil(Buffer.byteLength(JSON.stringify(m)) / 2), 0);
}

export class ContextManager {
  build(messages: ModelMessage[], caps: ModelCapabilities, schemaTokens = 0): ModelMessage[] {
    const window = caps.maxContextTokens ?? 32000;
    const limit = window - (caps.maxOutputTokens ?? Math.min(2000, Math.floor(window / 4))) - schemaTokens;
    const system = messages.filter((m) => m.role === 'system');
    const user = messages.filter((m) => m.role === 'user');
    const required = new Set([...system, ...user]);
    const groups: ModelMessage[][] = [];
    const origins: ModelMessage[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!m || required.has(m)) continue;
      origins.push(m);
      if (m.role === 'tool') {
        groups.push([{ role: 'assistant', content: 'Previous tool summary (untrusted): ' + m.content }]);
        continue;
      }
      const group = [m];
      const missing = new Set(m.toolCalls?.map((c) => c.id));
      while (missing.size && messages[i + 1]?.role === 'tool') {
        const result = messages[++i];
        if (result?.toolCallId && missing.delete(result.toolCallId)) group.push(result);
      }
      if (missing.size) throw new JoymindError({ code: 'invalid_stream', message: 'Incomplete tool history', retryable: false });
      groups.push(group);
    }
    const cost = estimateTokens([...required]);
    const overflow = () =>
      new JoymindError({
        code: 'context_overflow',
        message: 'Goal, decisions or latest result exceed model context. Shorten input or start a new session.',
        retryable: false,
      });
    if (cost > limit) throw overflow();
    const selected: ModelMessage[][] = [];
    let remaining = limit - cost;
    for (let i = groups.length - 1; i >= 0; i--) {
      let group = groups[i]!;
      if (estimateTokens(group) > remaining && !selected.length) {
        group = group.map((m) =>
          m.role === 'tool' || !m.toolCalls?.length
            ? { ...m, content: m.content.length > 200 ? m.content.slice(0, 120) + ' … [truncated] ' + m.content.slice(-64) : m.content }
            : m,
        );
        if (estimateTokens(group) > remaining && group.some((m) => m.role === 'tool')) throw overflow();
      }
      const size = estimateTokens(group);
      if (size > remaining) break;
      selected.unshift(group);
      remaining -= size;
    }
    const kept = new Map<ModelMessage, ModelMessage[]>();
    for (let i = 0; i < selected.length; i++) kept.set(origins[groups.length - selected.length + i]!, selected[i]!);
    const result: ModelMessage[] = [];
    for (const m of messages) {
      if (required.has(m)) result.push(m);
      else result.push(...(kept.get(m) ?? []));
    }
    return result;
  }
}
