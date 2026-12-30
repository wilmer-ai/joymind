import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createJoymindRuntime } from '@joymind/runtime';
const budget = { maxSteps: 4, maxTokens: 12000, maxToolCalls: 2, maxWallTimeSeconds: 60 };
const task = (id: string) => ({ id, title: id, objective: 'inspect ' + id, acceptanceCriteria: ['contains:ok'], budget });
const text = (value: string) => [{ type: 'text_delta' as const, text: value }];

export async function inject(workspacePath: string) {
  const request = { workspacePath, goal: 'Check the fixture' };
  const generated = { version: 1, tasks: [{ ...task('a'), alternatives: ['retry', 'try again'] }] };
  const write = [{ type: 'tool_call' as const, call: { id: 'w', name: 'fs.write', arguments: { path: 'file.txt', content: 'new' } } }];
  const ctx = await createJoymindRuntime({
    dbPath: ':memory:',
    scriptedResponses: [
      text(JSON.stringify(generated)),
      text('wrong'),
      text('wrong'),
      [{ type: 'usage', inputTokens: 12001, outputTokens: 5 }, ...text('ok')],
      write,
      write,
    ],
  });
  const { runtime, store } = ctx;
  async function finish(id: string) {
    for await (const page of runtime.pages(id)) void page;
    return runtime.graph(id);
  }
  async function pending(cancel: boolean) {
    const file = join(workspacePath, 'file.txt');
    await writeFile(file, 'original');
    const root = await runtime.supervise({
      ...request,
      writePaths: ['file.txt'],
      plan: {
        version: 1,
        tasks: [
          {
            ...task('edit'),
            agentDefinitionId: 'implementer',
            writePath: 'file.txt',
            acceptanceCriteria: ['write:file.txt'],
          },
        ],
      },
    });
    for await (const e of runtime.events(root.id)) {
      if (e.type !== 'supervisor.merge_requested') continue;
      const { runId, approvalId } = e.payload as { runId: string; approvalId: string };
      if ((await readFile(file, 'utf8')) !== 'original') return false;
      if (cancel) await runtime.command(root.id, { type: 'cancel', commandId: randomUUID() });
      else {
        await writeFile(file, 'outside edit');
        await runtime.command(runId, { type: 'approve', approvalId, commandId: randomUUID() });
      }
      const view = await finish(root.id);
      return cancel
        ? view.root.status === 'cancelled' &&
            view.runs.every((r) => r.status === 'cancelled') &&
            (await store.getApproval(approvalId)).decision === 'rejected' &&
            (await readFile(file, 'utf8')) === 'original'
        : view.root.status === 'failed' && view.merges[0]?.state === 'conflict' && (await readFile(file, 'utf8')) === 'outside edit';
    }
    return false;
  }
  try {
    const loop = await finish((await runtime.supervise(request)).id);
    const over = await finish(
      (await runtime.supervise({ ...request, limits: { maxParallelRuns: 1 }, plan: { version: 1, tasks: [task('a'), task('b')] } }))
        .id,
    );
    return {
      noProgress:
        loop.root.status === 'failed' &&
        loop.planning.steps === 1 &&
        loop.tasks[0]?.reason === 'No progress' &&
        loop.tasks[0].results.length === 2,
      budgetPropagation:
        over.root.error?.code === 'budget_exceeded' &&
        over.root.usage.inputTokens === 12001 &&
        over.runs.length === 2 &&
        over.tasks[1]?.status === 'cancelled',
      writeConflict: await pending(false),
      cancelRoot: await pending(true),
    };
  } finally {
    await ctx.close();
  }
}
