#!/usr/bin/env node
import { realpath, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stderr, stdin, stdout } from 'node:process';
import { resolve } from 'node:path';
import { Command, Option, CommanderError } from 'commander';
import {
  budgetSchema,
  controlSchema,
  planSchema,
  selectAgent,
  redactText,
  normalizeError,
  type PermissionMode,
  type RunCommand,
  type RunEvent,
} from '@joymind/core';
import { getProviderDefinition, probeTools, providerCatalog } from '@joymind/providers';
import { exportDiagnostic, reviewRun, backupDatabase, restoreDatabase, createJoymindRuntime } from '@joymind/runtime';
import { cliMessages, localeFromArguments, localizedStatus } from './i18n.js';

interface GlobalOptions {
  db?: string;
  json?: boolean;
  locale: string;
}
const locale = localeFromArguments(process.argv);
const messages = cliMessages(locale);
const program = new Command();
program.exitOverride();
program
  .name('joymind')
  .description(messages.description)
  .version('0.5.0-rc.1')
  .option('--db <path>', messages.dbOption)
  .option('--json', messages.jsonOption)
  .addOption(new Option('--locale <locale>', messages.localeOption).choices(['zh-CN', 'en-US']).default(locale));

function print(value: unknown, json = false): void {
  stdout.write(`${json ? JSON.stringify(value) : typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`);
}

async function withRuntime<T>(operation: (context: Awaited<ReturnType<typeof createJoymindRuntime>>) => Promise<T>): Promise<T> {
  const options = program.opts<GlobalOptions>();
  const context = await createJoymindRuntime({
    ...(options.db ? { dbPath: options.db === ':memory:' ? options.db : resolve(options.db) } : {}),
  });
  try {
    if (context.store.migrationBackup)
      stderr.write(
        (locale === 'zh-CN' ? '升级前的历史数据库备份 ' : 'Pre-upgrade history backup ') + context.store.migrationBackup + '\n',
      );
    return await operation(context);
  } finally {
    await context.close();
  }
}

program
  .command('diagnose')
  .description('Export run metrics and optional event timeline and artifact statistics without raw text')
  .argument('<run-id>')
  .argument('<new-file>')
  .option('--events', 'Include up to 2000 recent event types and timestamps')
  .option('--artifacts <ids...>', 'Include selected output statistics')
  .action(async (id: string, file: string, options: { events?: boolean; artifacts?: string[] }) => {
    await withRuntime(async (ctx) =>
      print(
        await exportDiagnostic(ctx, { id, events: !!options.events, artifacts: options.artifacts ?? [] }, resolve(file)),
        program.opts<GlobalOptions>().json,
      ),
    );
  });

program
  .command('backup')
  .argument('<database>')
  .description('Snapshot an existing Joymind database and managed outputs')
  .action((database: string) => {
    print({ backup: backupDatabase(resolve(database)) }, program.opts<GlobalOptions>().json);
  });
program
  .command('restore')
  .argument('<backup-folder>')
  .argument('<new-database>')
  .description('Verify and restore to an unused path')
  .action((folder: string, target: string) => {
    print(restoreDatabase(resolve(folder), resolve(target)), program.opts<GlobalOptions>().json);
  });

program
  .command('run')
  .description(messages.runDescription)
  .argument('<goal>')
  .option('--workspace <path>', messages.workspaceOption, '.')
  .option('--provider <id>', messages.providerOption, 'scripted')
  .option('--model <name>', messages.modelOption)
  .option('--agent <id>', 'coding-assistant or reviewer', 'coding-assistant')
  .option('--session <id>', 'Continue a session in this workspace')
  .option('--max-steps <n>', 'Model turns', Number)
  .option('--max-tool-calls <n>', 'Tool calls', Number)
  .option('--max-tokens <n>', 'Total tokens', Number)
  .option('--max-wall-time-seconds <n>', 'Wall time in seconds', Number)
  .option('--max-no-progress-steps <n>', 'Repeat limit', Number)
  .option('--preview', 'Show effective configuration without running')
  .option('--approve', 'Deprecated. Use --allow-write <path>')
  .option('--allow-write <path>', 'Allow creation of this one workspace file once')
  .addOption(new Option('--permission <mode>', messages.permissionOption).choices(['ask', 'auto', 'autonomous']).default('ask'))
  .action(
    async (
      goal: string,
      options: {
        agent: string;
        session?: string;
        preview?: boolean;
        maxSteps?: number;
        maxToolCalls?: number;
        maxTokens?: number;
        maxWallTimeSeconds?: number;
        maxNoProgressSteps?: number;
        workspace: string;
        provider: string;
        model?: string;
        approve?: boolean;
        allowWrite?: string;
        permission: PermissionMode;
      },
    ) => {
      const global = program.opts<GlobalOptions>();
      if (options.approve) {
        stderr.write('--approve removed. Use --allow-write <path> for one new file.\n');
        process.exitCode = 3;
        return;
      }
      let grant = options.allowWrite ? resolve(await realpath(options.workspace), options.allowWrite) : undefined;
      const exitCode = await withRuntime(async ({ runtime }) => {
        const agent = selectAgent(options.agent);
        const { maxSteps, maxToolCalls, maxTokens, maxWallTimeSeconds, maxNoProgressSteps } = options;
        agent.spec.budget = budgetSchema.parse({ maxSteps, maxToolCalls, maxTokens, maxWallTimeSeconds, maxNoProgressSteps });
        agent.spec.permissions.mode = options.permission;
        agent.spec.model.provider = options.provider;
        agent.spec.model.model = options.model ?? getProviderDefinition(options.provider).defaultModel;
        if (options.preview) {
          print(
            {
              workspace: resolve(options.workspace),
              session: options.session,
              agent: agent.metadata.id,
              model: agent.spec.model,
              permission: options.permission,
              allowWrite: grant,
              budget: agent.spec.budget,
              tools: agent.spec.tools.allow,
            },
            global.json,
          );
          return 0;
        }
        const run = await runtime.start({
          workspacePath: resolve(options.workspace),
          goal,
          agent,
          ...(options.session ? { sessionId: options.session } : {}),
        });
        if (!global.json) print(messages.runStarted(run.id));
        const events = runtime.events(run.id);
        const sigint = () => {
          void runtime.command(run.id, { commandId: randomUUID(), type: 'cancel', reason: 'SIGINT' });
        };
        process.once('SIGINT', sigint);
        try {
          for await (const event of events) {
            if (global.json) print(event, true);
            else renderEvent(event);
            if (event.type === 'tool.approval_required') {
              const payload = event.payload as {
                approvalId: string;
                name: string;
                arguments: unknown;
                preview?: { resolved: string; exists: boolean };
                risk: string;
                diff?: string;
              };
              let command: RunCommand;
              if (grant && payload.name === 'fs.write' && payload.preview?.exists === false && payload.preview.resolved === grant) {
                grant = undefined;
                command = { commandId: randomUUID(), type: 'approve', approvalId: payload.approvalId };
              } else if (!stdin.isTTY) {
                await runtime.command(run.id, {
                  commandId: randomUUID(),
                  type: 'cancel',
                  reason: 'Approval required in non-interactive mode',
                });
                stderr.write(messages.approvalRequired + '\n');
                return 5;
              } else {
                stderr.write([payload.name, payload.risk, payload.preview?.resolved, payload.diff, ''].join('\n'));
                const rl = createInterface({ input: stdin, output: stderr });
                const answer = await rl.question(messages.approvalPrompt(payload.name, JSON.stringify(payload.arguments)));
                rl.close();
                command =
                  answer.trim().toLowerCase() === 'y'
                    ? { commandId: randomUUID(), type: 'approve', approvalId: payload.approvalId }
                    : { commandId: randomUUID(), type: 'reject', approvalId: payload.approvalId, reason: 'Rejected in CLI' };
              }
              await runtime.command(run.id, command);
            }
            // Drain settlement events before closing the owner database.
          }
        } finally {
          process.removeListener('SIGINT', sigint);
        }
        const final = await runtime.get(run.id);
        if (!global.json) print(`\n${localizedStatus(final.status, messages)}: ${final.finishReason ?? final.error?.message ?? ''}`);
        return final.status === 'completed' ? 0 : final.status === 'cancelled' ? 2 : final.error?.code === 'configuration_error' ? 3 : 1;
      });
      process.exitCode = exitCode;
    },
  );

async function watchGraph(runtime: Awaited<ReturnType<typeof createJoymindRuntime>>['runtime'], id: string) {
  const interrupt = () => {
    void runtime.command(id, { commandId: randomUUID(), type: 'cancel', reason: 'SIGINT' }).catch(() => undefined);
  };
  process.once('SIGINT', interrupt);
  try {
    if (!program.opts<GlobalOptions>().json) stderr.write('Supervisor ' + id + '\n');
    for await (const event of runtime.events(id)) {
      if (event.type === 'supervisor.merge_requested') {
        const graph = await runtime.graph(id);
        const merge = graph.merges.find((m) => m.approvalId === (event.payload as { approvalId: string }).approvalId);
        if (merge?.state === 'pending')
          stderr.write(JSON.stringify({ type: 'merge.pending', rootId: id, rootGoal: graph.root.goal, ...merge }) + '\n');
      }
      if (event.type.startsWith('task.') && !program.opts<GlobalOptions>().json)
        stderr.write((event.payload as { task: { spec: { id: string } } }).task.spec.id + ' ' + event.type + '\n');
    }
    const graph = await runtime.graph(id);
    print(graph, program.opts<GlobalOptions>().json);
    if (graph.root.status !== 'completed') process.exitCode = graph.root.status === 'cancelled' ? 2 : 1;
  } finally {
    process.off('SIGINT', interrupt);
  }
}

program
  .command('supervise')
  .description('Run a task graph with read-only defaults and individually approved merges')
  .argument('<goal>')
  .option('--plan <file>', 'Task plan JSON')
  .option('--generate', 'Ask the selected model to plan once')
  .option('--config <file>', 'Host limits, budget, tools, writePaths, artifact grants and pricing JSON')
  .option('--workspace <path>', 'Workspace', '.')
  .option('--provider <id>', messages.providerOption, 'scripted')
  .option('--model <name>', 'Provider model')
  .action(
    async (
      goal: string,
      options: { plan?: string; generate?: boolean; config?: string; workspace: string; provider: string; model?: string },
    ) => {
      if (Boolean(options.plan) === Boolean(options.generate)) throw Error('Choose exactly one of --plan and --generate');
      if (options.provider === 'scripted' && !process.env.JOYMIND_SCRIPT) throw Error('Set JOYMIND_SCRIPT or select a model provider');
      const config = controlSchema
        .extend({ budget: budgetSchema.prefault({}) })
        .parse(options.config ? JSON.parse(await readFile(options.config, 'utf8')) : {});
      const plan = options.plan ? planSchema.parse(JSON.parse(await readFile(options.plan, 'utf8'))) : undefined;
      const model = { provider: options.provider, model: options.model ?? getProviderDefinition(options.provider).defaultModel };
      await withRuntime(async ({ runtime }) => {
        const run = await runtime.supervise({
          ...config,
          model,
          workspacePath: await realpath(options.workspace),
          goal,
          ...(plan ? { plan } : {}),
        });
        await watchGraph(runtime, run.id);
      });
    },
  );

const runs = program.command('runs').description(messages.runsDescription);
runs
  .command('graph')
  .argument('<id>')
  .action(async (id: string) =>
    withRuntime(async ({ runtime }) => print(await runtime.graph(id), program.opts<GlobalOptions>().json)),
  );
runs
  .command('merge')
  .description('Decide one pending merge shown by runs graph')
  .argument('<childId>')
  .argument('<approvalId>')
  .option('--approve')
  .option('--reject')
  .action(async (childId: string, approvalId: string, options: { approve?: boolean; reject?: boolean }) => {
    if (Boolean(options.approve) === Boolean(options.reject)) throw Error('Choose --approve or --reject');
    await withRuntime(async ({ runtime }) => {
      const graph = await runtime.graph(childId);
      const offer = graph.merges.find((m) => m.runId === childId && m.approvalId === approvalId && m.state === 'pending');
      if (!offer) throw Error('Merge is not pending for this child');
      const command: RunCommand = options.approve
        ? { type: 'approve', approvalId, commandId: randomUUID() }
        : { type: 'reject', approvalId, commandId: randomUUID() };
      print(await runtime.command(childId, command), program.opts<GlobalOptions>().json);
    });
  });
runs
  .command('resume-graph')
  .argument('<rootId>')
  .action(async (id: string) =>
    withRuntime(async ({ runtime }) => {
      if ((await runtime.graph(id)).root.id !== id) throw Error('Expected root ID');
      await runtime.recoverInterrupted(id);
      await runtime.command(id, { type: 'resume', commandId: randomUUID() });
      await watchGraph(runtime, id);
    }),
  );
runs.command('list').action(async () =>
  withRuntime(async ({ runtime }) => {
    print(await runtime.listRuns(), program.opts<GlobalOptions>().json);
  }),
);

runs
  .command('show')
  .argument('<runId>')
  .action(async (runId: string) =>
    withRuntime(async ({ runtime }) => {
      print(await runtime.get(runId), program.opts<GlobalOptions>().json);
    }),
  );

runs
  .command('events')
  .argument('<runId>')
  .action(async (runId: string) =>
    withRuntime(async ({ store }) => {
      let cursor = 0;
      for (;;) {
        const page = await store.listEvents(runId, cursor, 200);
        for (const event of page) {
          print(event, program.opts<GlobalOptions>().json);
          cursor = event.seq;
        }
        if (page.length < 200) break;
      }
    }),
  );

runs
  .command('review')
  .description(locale === 'zh-CN' ? '审阅已结束任务的文件差异、命令与待核对项' : 'Review file changes, commands and follow-up for a finished run')
  .argument('<runId>')
  .action(async (id: string) =>
    withRuntime(async ctx => print(await reviewRun(ctx, id), program.opts<GlobalOptions>().json)),
  );

runs
  .command('cancel')
  .argument('<runId>')
  .action(async (runId: string) =>
    withRuntime(async ({ runtime }) => {
      print(
        await runtime.command(runId, { commandId: randomUUID(), type: 'cancel', reason: 'Cancelled from CLI' }),
        program.opts<GlobalOptions>().json,
      );
    }),
  );

program.command('sessions').action(async () =>
  withRuntime(async ({ store }) => {
    print({ workspaces: await store.listWorkspaces(), sessions: await store.listSessions() }, program.opts<GlobalOptions>().json);
  }),
);
program
  .command('report')
  .argument('[runId]')
  .action(async (id?: string) =>
    withRuntime(async ({ runtime }) => {
      print(await runtime.report(id), program.opts<GlobalOptions>().json);
    }),
  );
program
  .command('artifact')
  .argument('<id>')
  .action(async (id: string) =>
    withRuntime(async ({ store }) => {
      const output = store.readOutput(id);
      if (output.artifact.kind.startsWith('output/checkpoint/')) throw new Error('Private checkpoint');
      print(output, program.opts<GlobalOptions>().json);
    }),
  );
program
  .command('history')
  .argument('<kind>')
  .argument('<id>')
  .option('--confirm <revision>', 'Delete only the previewed revision')
  .action(async (kind: string, id: string, options: { confirm?: string }) =>
    withRuntime(async ({ store }) => {
      if (kind !== 'run' && kind !== 'session') throw new Error('Expected run or session');
      print(
        options.confirm ? store.deleteHistory({ kind, id }, options.confirm) : store.previewHistory({ kind, id }),
        program.opts<GlobalOptions>().json,
      );
    }),
  );

const providers = program.command('providers').description(messages.providersDescription);
providers.command('list').action(async () =>
  withRuntime(async ({ providers: registered }) => {
    print(
      providerCatalog.map((provider) => ({
        ...provider,
        configured: Boolean(provider.apiKeyEnv && process.env[provider.apiKeyEnv]),
        availableAdapter: Boolean(registered[provider.id]),
        tools: 'unverified',
      })),
      program.opts<GlobalOptions>().json,
    );
  }),
);

providers
  .command('probe')
  .argument('<provider>')
  .argument('[model]')
  .action(async (id: string, model?: string) => {
    const def = getProviderDefinition(id);
    const baseUrl = def.baseUrlEnv && process.env[def.baseUrlEnv];
    const apiKey = def.apiKeyEnv && process.env[def.apiKeyEnv];
    const result = await probeTools(
      { provider: def.id, ...(baseUrl ? { baseUrl } : {}), ...(apiKey ? { apiKey } : {}) },
      model ?? def.defaultModel,
    );
    print(result, program.opts<GlobalOptions>().json);
    if (!result.toolCalling) process.exitCode = 1;
  });

const tools = program.command('tools').description(messages.toolsDescription);
tools.command('list').action(async () =>
  withRuntime(async ({ runtime }) => {
    print(await runtime.listTools(), program.opts<GlobalOptions>().json);
  }),
);

function renderEvent(event: RunEvent): void {
  if (event.type === 'tool.output') {
    const { stream, text } = event.payload as { stream: string; text: string };
    (stream === 'stderr' ? stderr : stdout).write(text);
  } else if (event.type === 'message.assistant.delta') stdout.write((event.payload as { text: string }).text);
  else if (event.type === 'tool.requested') {
    const p = event.payload as { name: string };
    print(`\n[${messages.tool}] ${p.name}`);
  } else if (event.type === 'tool.completed') {
    const p = event.payload as { name: string; result: { content: Array<{ text?: string }> } };
    print(`[${messages.done}] ${p.name}: ${p.result.content.map((item) => item.text ?? '').join('\n')}`);
  } else if (event.type === 'tool.failed') print(`[${messages.toolFailed}] ${JSON.stringify(event.payload)}`);
  else if (event.type === 'run.failed') print(`\n[${messages.failed}] ${JSON.stringify(event.payload)}`);
}

try {
  await program.parseAsync(process.argv);
} catch (error) {
  if (error instanceof CommanderError) process.exitCode = error.exitCode === 0 ? 0 : 3;
  else {
    const normalized = normalizeError(error);
    const message = redactText(
      error instanceof Error && error.name === 'ZodError' ? 'Invalid configuration or budget' : normalized.message,
    );
    stderr.write((program.opts<GlobalOptions>().json ? JSON.stringify({ error: message }) : message) + '\n');
    process.exitCode = normalized.code === 'internal_error' || normalized.code === 'configuration_error' ? 3 : 1;
  }
}
