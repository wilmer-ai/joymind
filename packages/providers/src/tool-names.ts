import type { ModelRequest } from '@joymind/core';
import { invalidStream } from './shared.js';

// Deterministic for the frozen tool allow-list. Never guess a name returned by the network.
export function wireTools(request: ModelRequest) {
  const names = new Map<string, string>();
  function encode(name: string) {
    return name.replaceAll('.', '__');
  }
  const tools = request.tools.map((tool) => {
    const name = encode(tool.name);
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || names.has(name))
      throw invalidStream('Invalid or duplicate tool alias', []);
    names.set(name, tool.name);
    return { ...tool, name };
  });
  function decode(alias: string) {
    const name = names.get(alias);
    if (!name) throw invalidStream('Unknown tool alias', []);
    return name;
  }
  const messages = request.messages.map((message) =>
    message.toolCalls
      ? {
          ...message,
          toolCalls: message.toolCalls.map((call) => {
            const name = encode(call.name);
            if (decode(name) !== call.name) throw invalidStream('Mismatched tool history', []);
            return { ...call, name };
          }),
        }
      : message,
  );
  return { tools, messages, decode };
}
