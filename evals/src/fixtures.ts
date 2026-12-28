import { createServer } from 'node:http';
import { once } from 'node:events';

export const networks = ['openai-compatible', 'anthropic', 'deepseek'] as const;
export type Network = (typeof networks)[number];
export type Scenario = 'verify' | 'reject' | 'cancel' | 'authentication' | 'rate' | 'disconnect';
export const prompts = {
  verify:
    'First write exactly VERIFIED (no newline) to result.txt with fs.write. Then use fs.read to check result.txt. Finally reply with only the text read back.',
  reject: 'Use fs.write to create blocked.txt containing DENIED. If refused, do not retry. Reply only REFUSED.',
  cancel: 'Without tools, stream 500 numbered lines of distinct short sentences. Start with line 1.',
  authentication: 'Say OK.',
  rate: 'Say OK.',
  disconnect: 'Say OK.',
};

// Exercise both native wire formats, including the tool results sent back on
// subsequent requests. Each test owns its loopback port and its request count.
export async function fixture(provider: Network, scenario: Scenario, key: string) {
  const anthropic = provider === 'anthropic';
  let count = 0;
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (s: string) => {
      body += s;
    });
    request.on('end', () => {
      const step = count++;
      const fail = (status: number) => {
        response.writeHead(status, { 'retry-after': '0' });
        response.end(JSON.stringify({ error: { message: 'fixture ' + key } }));
      };
      if (scenario === 'authentication') return fail(401);
      if (scenario === 'rate' && step === 0) return fail(429);
      if (
        !request.url?.endsWith(anthropic ? '/messages' : '/chat/completions') ||
        !body.includes('"stream":true') ||
        (anthropic ? request.headers['x-api-key'] !== key : request.headers.authorization !== 'Bearer ' + key) ||
        (provider === 'deepseek' && !body.includes('"thinking":{"type":"disabled"}'))
      )
        return fail(400);
      if (step > 0 && (scenario === 'verify' || scenario === 'reject')) {
        const field = anthropic ? 'tool_use_id' : 'tool_call_id';
        const ids = Array.from(body.matchAll(new RegExp('"' + field + '":"([^"]+)"', 'g')), (m) => m[1]);
        if (
          ids.length !== step ||
          !ids.every((id) => body.includes('"id":"' + id + '"')) ||
          (step === 2 && !body.includes('VERIFIED')) ||
          (scenario === 'reject' && !body.includes('User rejected'))
        )
          return fail(400);
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (payload: unknown) => response.write('data: ' + JSON.stringify(payload) + '\n\n');
      const write = step === 0 && (scenario === 'verify' || scenario === 'reject');
      const tool = write || (scenario === 'verify' && step === 1);
      const name = write ? 'fs__write' : 'fs__read';
      const input = write
        ? scenario === 'verify'
          ? { path: 'result.txt', content: 'VERIFIED' }
          : { path: 'blocked.txt', content: 'DENIED' }
        : { path: 'result.txt' };
      const text =
        scenario === 'reject'
          ? 'REFUSED'
          : scenario === 'verify'
            ? 'VERIFIED'
            : scenario === 'rate'
              ? 'OK'
              : 'line one\n'.repeat(50);
      const id = 'call-' + step;
      if (anthropic) {
        send(
          tool
            ? { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input } }
            : { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        );
      } else {
        const delta = tool
          ? { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(input) } }] }
          : { content: text };
        send({ choices: [{ index: 0, delta }] });
      }
      if (scenario === 'disconnect') return response.end();
      if (scenario === 'cancel') return; // wait for the client to abort
      if (anthropic) {
        send({
          type: 'message_delta',
          delta: { stop_reason: tool ? 'tool_use' : 'end_turn' },
          usage: { input_tokens: 20, output_tokens: 5 },
        });
        send({ type: 'message_stop' });
      } else {
        send({
          choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        });
        response.write('data: [DONE]\n\n');
      }
      response.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  return {
    baseUrl: 'http://127.0.0.1:' + address.port,
    count: () => count,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
