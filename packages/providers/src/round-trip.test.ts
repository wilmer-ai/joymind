import { expect, it } from 'vitest';
import { defaultAgent } from '@joymind/core';
import { createModelProvider, probeTools } from './factory.js';
import { wireTools } from './tool-names.js';
import { modelRequest, withServer, openAiChunk } from './test-server.js';

it('round trips all built-ins and rejects ambiguous, long or unknown aliases', () => {
  const request = modelRequest();
  const tools = defaultAgent.spec.tools.allow.map((name) => ({ name, description: '', inputSchema: {} }));
  const wire = wireTools({ ...request, tools });
  expect(wire.tools.map((t) => wire.decode(t.name))).toEqual(defaultAgent.spec.tools.allow);
  expect(() => wire.decode('not_present')).toThrow('Unknown');
  for (const name of ['fs.read', 'fs__read', 'a'.repeat(65)])
    expect(() => wireTools({ ...request, tools: [...tools, { name, description: '', inputSchema: {} }] })).toThrow(
      'alias',
    );
});

it.each(['deepseek', 'anthropic'] as const)(
  'checks %s schema, history and endpoint-specific verification',
  async (provider) => {
    let turn = 0;
    const anthropic = provider === 'anthropic';
    await withServer(
      (req, res, body) => {
        expect(req.url).toBe(anthropic ? '/v1/messages' : '/chat/completions');
        expect(body).toContain('check__echo');
        expect(body).not.toContain('check.echo"');
        if (!anthropic) expect(body).toContain('"thinking":{"type":"disabled"}');
        if (turn++) {
          expect(body).toContain(anthropic ? 'tool_use_id' : 'tool_call_id');
          expect(body.match(/check__echo/g)).toHaveLength(2);
        }
        if (anthropic) {
          const data =
            turn === 1
              ? {
                  type: 'content_block_start',
                  index: 0,
                  content_block: { type: 'tool_use', id: '1', name: 'check__echo', input: { value: 'OK' } },
                }
              : { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } };
          res.end('data: ' + JSON.stringify(data) + '\n\ndata: {"type":"message_stop"}\n\n');
        } else
          res.end(
            (turn === 1
              ? openAiChunk(
                  {
                    tool_calls: [{ index: 0, id: '1', function: { name: 'check__echo', arguments: '{"value":"OK"}' } }],
                  },
                  'tool_calls',
                )
              : openAiChunk({ content: 'OK' }, 'stop')) + 'data: [DONE]\n\n',
          );
      },
      async (baseUrl) => {
        expect((await probeTools({ provider, baseUrl }, 'test')).verification).toBe('verified');
        expect((await createModelProvider({ provider, baseUrl }).capabilities('test')).verifiedAt).toBeTruthy();
        expect((await createModelProvider({ provider, baseUrl }).capabilities('other')).verification).toBe('unknown');
        expect((await createModelProvider({ provider }).capabilities('test')).verification).toBe('unknown');
      },
    );
    expect(turn).toBe(2);
  },
);

it('does not certify text-only or Responses-only models', async () => {
  expect((await probeTools({ provider: 'openai' }, 'gpt-6.1-sol')).toolCalling).toBe(false);
  await withServer(
    (_req, res) => {
      res.end(openAiChunk({ content: 'OK' }, 'stop') + 'data: [DONE]\n\n');
    },
    async (baseUrl) => {
      expect((await probeTools({ provider: 'openai-compatible', baseUrl }, 'text')).toolCalling).toBe(false);
    },
  );
});
