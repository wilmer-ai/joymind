import { randomInt } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { selectAgent } from '@joymind/core';
import { createJoymindRuntime, OllamaProvider } from '@joymind/runtime';

const { values } = parseArgs({ options: { model: { type: 'string' }, port: { type: 'string', default: '11434' } } });
if (!values.model) throw Error('Select an installed model with --model <name> [--port 11434]');
const provider = new OllamaProvider();
const entry = (await provider.discover(Number(values.port))).find((m) => m.name === values.model);
if (!entry?.toolCalling) throw Error('A local Ollama model advertising tools is required');
const root = await mkdtemp(join(tmpdir(), 'joymind-local-'));
try {
  const value = String(randomInt(100000, 1000000));
  const file = join(root, 'note.txt');
  const content = 'Ticket number: ' + value + '\n';
  await writeFile(file, content, { mode: 0o600 });
  const ctx = await createJoymindRuntime({ dbPath: ':memory:' });
  try {
    const agent = selectAgent('reviewer');
    agent.spec.model = { provider: 'ollama', model: entry.id };
    agent.spec.budget.maxSteps = 5;
    ctx.runtime.registerProvider('ollama', provider);
    const run = await ctx.runtime.start({
      workspacePath: root,
      agent,
      goal: 'Use fs__read exactly once, with these exact arguments: {"path":"note.txt","maxBytes":128}. Return the file contents verbatim.',
    });
    let read = false,
      answered = false;
    for await (const event of ctx.runtime.events(run.id)) {
      const p = event.payload as { name?: string; content?: string; result?: { content: { text?: string }[] } };
      if (event.type === 'tool.completed' && p.name === 'fs.read' && p.result?.content.some((c) => c.text?.includes(value))) read = true;
      if (event.type === 'run.completed' && p.content?.includes(value)) answered = true;
    }
    const result = await ctx.runtime.get(run.id);
    const ok = read && answered && result.usage.toolCalls === 1 && (await readFile(file, 'utf8')) === content;
    console.log(
      JSON.stringify({
        model: entry.name,
        digest: entry.digest,
        port: entry.port,
        context: entry.context,
        read,
        answered,
        usage: result.usage,
        passed: ok,
      }),
    );
    if (!ok) process.exitCode = 1;
  } finally {
    await ctx.close();
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
