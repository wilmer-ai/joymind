import { expect, it } from 'vitest';
import { discoverOllama, OllamaProvider } from './ollama.js';
import { withServer, modelRequest, openAiChunk } from './test-server.js';

const portOf = (url: string) => Number(new URL(url).port);
const tags = {
  models: [
    { name: 'tiny', digest: '1' },
    { name: 'cloud-model:cloud', digest: '2' },
    { name: 'remote', digest: '3', remote_model: 'cloud' },
    { name: 'alias', digest: '4' },
  ],
};
const info = { model_info: { 'llama.context_length': 16384 }, capabilities: ['completion', 'tools'] };

it('only probes on demand, excludes cloud aliases and runs Chat Completions without credentials', async () => {
  const requests: string[] = [];
  await withServer(
    (req, res, body) => {
      requests.push(req.url!);
      expect(req.headers.authorization).toBeUndefined();
      if (req.url === '/api/tags') res.end(JSON.stringify(tags));
      else if (req.url === '/api/show') res.end(JSON.stringify(body.includes('alias') ? { ...info, remote_host: 'hidden' } : info));
      else {
        expect(JSON.parse(body).model).toBe('tiny');
        res.setHeader('content-type', 'text/event-stream');
        res.end(openAiChunk({ content: 'ok' }, 'stop') + 'data: [DONE]\n\n');
      }
    },
    async (url) => {
      const provider = new OllamaProvider();
      await expect(provider.capabilities('unknown')).rejects.toThrow();
      expect(requests).toHaveLength(0);
      const list = await provider.discover(portOf(url));
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ name: 'tiny', toolCalling: true, context: 16384 });
      const events = [];
      for await (const e of provider.stream({ ...modelRequest(), model: list[0]!.id })) events.push(e);
      expect(events).toContainEqual({ type: 'text_delta', text: 'ok' });
      expect(requests.at(-1)).toBe('/v1/chat/completions');
    },
  );
});
it('does not follow redirects, substitute a provider or accept arbitrary addresses', async () => {
  await expect(discoverOllama(65536)).rejects.toThrow();
  await expect(discoverOllama(NaN)).rejects.toThrow();
  let calls = 0;
  await withServer(
    (_, res) => {
      calls++;
      res.writeHead(302, { location: '/redirected' });
      res.end();
    },
    async (url) => {
      await expect(discoverOllama(portOf(url))).rejects.toThrow();
      expect(calls).toBe(1);
    },
  );
});
it('fails closed before sending a goal when a model changes or lacks tools', async () => {
  let digest = 'first';
  await withServer(
    (req, res) => {
      if (req.url === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'tiny', digest }] }));
      else if (req.url === '/api/show') res.end(JSON.stringify(digest === 'first' ? info : {}));
      else throw Error('Unexpected inference');
    },
    async (url) => {
      const provider = new OllamaProvider();
      const [m] = await provider.discover(portOf(url));
      digest = 'other';
      const generate = async () => {
        for await (const chunk of provider.stream({ ...modelRequest(), model: m!.id })) return chunk;
      };
      await expect(generate()).rejects.toThrow('changed');
      expect((await provider.discover(portOf(url)))[0]).toMatchObject({ context: null, toolCalling: false });
      await expect(generate()).rejects.toThrow('changed');
    },
  );
});
