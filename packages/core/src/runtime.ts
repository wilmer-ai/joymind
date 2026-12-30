import { templateScopeSchema, templateParameters } from './library.js';
import { randomUUID } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  childAgent,
  compilePlan,
  graphEvents,
  planSchema,
  supervisorAgent,
  supervisorSchema,
  zero,
  type GraphState,
  type MergeView,
  type SuperviseRequest,
} from './graph.js';
import { aggregate, childGoal, schedule, type ChildLink } from './scheduler.js';
import { ContextManager, estimateTokens } from './context.js';
import { JoymindError, normalizeError } from './errors.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { redact } from './privacy.js';
import { agentDefinitionSchema } from './types.js';
import { assessmentSchema, extractPermissionAssessment } from './permissions.js';
import type { PermissionAssessment } from './permissions.js';
import { assertTransition, isTerminal } from './state-machine.js';
import { ToolRuntime } from './tool-runtime.js';
import type { RunStore } from './store.js';
import type {
  AgentRuntime,
  ExtensionRegistry,
  Approval,
  Budget,
  FileCheckpoint,
  ModelMessage,
  ModelProvider,
  ModelToolCall,
  NewRunEvent,
  RunCommand,
  RunEvent,
  RunReport,
  RunSnapshot,
  StartRunRequest,
  ToolDefinition,
  ToolResult,
  WorkspaceDraft,
  WorkspaceWrites,
} from './types.js';

interface ActiveRun {
  tools: ToolRuntime;
  merge?: { draft: WorkspaceDraft; rootId: string; rootGoal: string; taskId: string; merged: boolean };
  provider?: ModelProvider;
  question?: { requestId: string; question: string };
  agent: StartRunRequest['agent'];
  decisions: string[];
  previews: Map<string, { preview: unknown; version: string; expires: number }>;
  grants: Map<string, number>;
  grantRequests: Set<string>;
  previousResult?: string;
  repeats: number;
  timer?: NodeJS.Timeout;
  poll?: NodeJS.Timeout;
  polling?: boolean;
  messages: ModelMessage[];
  abort: AbortController;
  approvedCalls: Set<string>;
  approvalByCall: Map<string, string>;
  permissionAssessments: Map<string, PermissionAssessment>;
  pendingCalls: ModelToolCall[];
  wake: () => void;
  waiting?: Promise<void> | undefined;
  executing: boolean;
}

interface RestoredRun {
  question?: { requestId: string; question: string };
  agent: StartRunRequest['agent'];
  messages: ModelMessage[];
}

export interface RuntimeOptions {
  store: RunStore;
  providers: Record<string, ModelProvider>;
  tools: ToolDefinition[];
  writes?: WorkspaceWrites;
  extraTools?: () => ToolDefinition[];
  extensions?: ExtensionRegistry;
}

function restrictPlanning(agent: StartRunRequest['agent']) {
  if (agent.metadata.id !== 'planner') return;
  agent.spec.tools.allow = agent.spec.tools.allow.filter((name) => ['fs.read', 'fs.search', 'fs.list'].includes(name));
  agent.spec.permissions.mode = 'ask';
}

export class DefaultAgentRuntime implements AgentRuntime {
  private readonly active = new Map<string, ActiveRun>();
  private readonly contexts = new ContextManager();
  private readonly tools: ToolRuntime;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly commandLocks = new Map<string, Promise<unknown>>();

  get hasActiveRuns() {
    return this.active.size > 0;
  }
  onStatus?: (id: string, status: RunSnapshot['status']) => void;
  private readonly secrets = new Set<string>();
  protectCredential(value: string) {
    if (value.length >= 8) this.secrets.add(value);
  }
  protectText(text: string) {
    return this.sanitize(text);
  }

  private sanitize<T>(value: T) {
    return redact(value, this.secrets);
  }

  constructor(private readonly options: RuntimeOptions) {
    this.tools = new ToolRuntime(options.tools, options.writes?.lock);
  }

  unregisterProvider(id: string) {
    delete this.options.providers[id];
  }

  registerProvider(id: string, provider: ModelProvider): void {
    this.options.providers[id] = provider;
  }

  private readonly slots = new Map<string, { provider: string; limit: number }>();

  async supervise(request: SuperviseRequest) {
    const { workspacePath, goal, model, budget, plan, ...control } = supervisorSchema.parse(request);
    if (!isDeepStrictEqual(this.sanitize({ model, plan, control }), { model, plan, control }))
      throw Error('Remove credentials from supervisor configuration and task descriptions');
    const agent = supervisorAgent();
    if (control.writePaths?.length) {
      if (!this.options.writes || !this.options.store.saveOutput) throw Error('Workspace staging unavailable');
      if (model.provider === 'ollama') throw Error('Local Ollama is read-only');
      agent.metadata.name = 'Super Agent';
      agent.spec.prompt.template +=
        ' For each explicitly allowed target use agentDefinitionId implementer, writePath and acceptanceCriteria ["write:relative-path"]. Use a different file for each task. Never add fs.write to tools. No alternatives on write tasks.';
    }
    agent.spec.tools.allow = [...control.tools, ...(control.writePaths?.length ? ['fs.write'] : [])];
    agent.spec.model = model;
    agent.spec.budget = budget;
    const graph = plan ? compilePlan(plan, control, budget) : { tasks: [], control, planning: zero() };
    const reference = plan ? '' : 'Hard limits for the plan (include all attempts): ' + JSON.stringify({ budget, ...control }) + '\n';
    return this.begin({ workspacePath, goal, agent, reference }, undefined, graph);
  }

  async graph(id: string) {
    const store = this.options.store;
    const { rootRunId } = await this.get(id);
    const state = store.graph(rootRunId);
    if (!state) throw Error('Expected a supervisor run');
    const runs = store.tree(rootRunId);
    const root = runs.find((r) => r.id === rootRunId)!;
    if (state.tasks.length) {
      const totals = aggregate(root, state, runs);
      for (const run of runs) run.usage = totals.get(run.id)!;
    }
    const merges: MergeView[] = [];
    for (const task of state.tasks) {
      if (!task.spec.writePath || !task.runId) continue;
      const run = runs.find((r) => r.id === task.runId);
      if (!run) continue;
      const view: MergeView = {
        runId: run.id,
        taskId: task.spec.id,
        source: run.agentDefinitionId,
        path: task.spec.writePath,
        resource: 'workspace:' + root.workspaceId + ':write',
        approvalId: '',
        state: 'unknown',
      };
      for (const e of await store.listEvents(run.id)) {
        const p = e.payload as { name?: string; approvalId: string; expiresAt: string; diff: string; outcome: MergeView['state'] };
        if (e.type === 'tool.approval_required' && p.name === 'fs.write') {
          view.approvalId = p.approvalId;
          view.state = 'pending';
          if (run.status === 'waiting_for_approval') {
            view.diff = p.diff;
            view.expiresAt = p.expiresAt;
          }
        }
        if (e.type === 'approval.approved') view.state = 'approved';
        if (e.type === 'approval.rejected') view.state = 'rejected';
        if (e.type === 'tool.completed' && p.name === 'fs.write') view.state = 'applied';
        if (e.type === 'merge.recovered') view.state = p.outcome;
        if (e.type === 'workspace.restored') view.state = 'restored';
      }
      if (run.status === 'cancelled' && view.state === 'approved') view.state = 'cancelled';
      if (run.error?.code === 'merge_conflict' || run.error?.code === 'stale_preview') view.state = 'conflict';
      else if (view.state === 'pending' && run.status !== 'waiting_for_approval') view.state = 'cancelled';
      else if (view.state === 'approved' && run.status !== 'running') view.state = 'unknown';
      if (view.approvalId || view.state !== 'unknown') merges.push(view);
    }
    return { root, runs, merges, ...state };
  }

  async start(request: StartRunRequest): Promise<RunSnapshot> {
    if (request.parentRunId !== undefined || request.taskId !== undefined || request.agent.spec.runtime.mode !== 'single')
      throw Error('Use supervise to create a managed task graph');
    return this.begin(request);
  }

  private async begin(request: StartRunRequest, link?: ChildLink, graph?: GraphState): Promise<RunSnapshot> {
    const agent = agentDefinitionSchema.parse(request.agent);
    restrictPlanning(agent);
    const template = request.templateScope && templateScopeSchema.parse(request.templateScope);
    if (template) {
      agent.spec.tools.allow = agent.spec.tools.allow.filter((tool) => template.tools.some((name) => name === tool));
      if (!agent.spec.tools.allow.length) throw Error('No tools in common with the template');
      if (template.pattern) templateParameters(template.pattern);
      const fields = [template.criteria, template.pattern?.goal, template.pattern?.criteria];
      if (fields.some((field) => field && this.sanitize(field) !== field)) throw Error('Remove credentials from template');
    }
    const extras =
      !template && agent.metadata.id === 'coding-assistant'
        ? [...(this.options.extraTools?.() ?? []), ...(this.options.extensions?.tools() ?? [])]
        : [];
    const tools = extras.length ? new ToolRuntime([...this.options.tools, ...extras], this.options.writes?.lock) : this.tools;
    agent.spec.tools.allow.push(...extras.map((t) => t.name));
    const goal = this.sanitize(request.goal);
    if (!request.goal.trim()) throw new JoymindError({ code: 'configuration_error', message: 'Goal cannot be empty', retryable: false });
    const extensionProvider = this.options.extensions?.provider(agent.spec.model.provider);
    const provider =
      (link && this.active.get(link.root.id)?.provider) ?? extensionProvider ?? this.options.providers[agent.spec.model.provider];
    if (!provider)
      throw new JoymindError({ code: 'configuration_error', message: `Unknown provider: ${agent.spec.model.provider}`, retryable: false });
    const store = this.options.store;
    const existing = request.sessionId ? await store.getSession(request.sessionId) : undefined;
    const root = resolve(request.workspacePath);
    const workspaceId = request.workspaceId ?? existing?.workspaceId;
    const workspace = workspaceId
      ? await store.getWorkspace(workspaceId)
      : ((await store.listWorkspaces()).find((w) => w.rootPath === root) ?? (await store.createWorkspace(root, basename(root))));
    if (root !== workspace.rootPath || (existing && existing.workspaceId !== workspace.id))
      throw new JoymindError({ code: 'configuration_error', message: 'Session belongs to a different workspace', retryable: false });
    const title = goal.slice(0, 80);
    const sessionId = existing?.id ?? (store.startOwnedRun ? randomUUID() : (await store.createSession(workspace.id, title)).id);
    const history = existing && !link ? await this.sessionSummary(existing.id) : '';
    const now = new Date().toISOString();
    const id = link?.task.runId ?? randomUUID();
    const writePath = link?.task.spec.writePath;
    const draft = writePath ? await this.options.writes?.capture(root, writePath, id) : undefined;
    if (writePath && !draft) throw Error('Workspace staging unavailable');
    const run: RunSnapshot = {
      id,
      sessionId,
      workspaceId: workspace.id,
      rootRunId: link?.root.id ?? id,
      ...(link ? { parentRunId: link.parent.id } : {}),
      agentDefinitionId: agent.metadata.id,
      mode: agent.spec.runtime.mode,
      permissionMode: agent.spec.permissions.mode,
      goal,
      status: 'queued',
      version: 0,
      budget: agent.spec.budget,
      usage: { inputTokens: 0, outputTokens: 0, toolCalls: 0, steps: 0 },
      createdAt: now,
      updatedAt: now,
    };
    const reference = (request.reference ? this.sanitize(request.reference) : '') +
      (template?.criteria ? '\nAcceptance criteria (no additional permissions): ' + JSON.stringify(template.criteria) + '\n' : '');
    const initial: NewRunEvent[] = [
      {
        type: 'run.started',
        actor: 'system',
        payload: {
          goal,
          agent,
          ...(template ? { criteria: template.criteria } : {}),
          ...(template?.pattern ? { pattern: template.pattern } : {}),
        },
      },
      { type: 'message.user', actor: 'user', payload: { content: goal, ...(reference ? { reference } : {}) } },
    ];
    if (graph) initial.push(...graphEvents(graph));
    if (link)
      initial.push({
        type: 'subagent.assigned',
        actor: 'system',
        causationId: link.parent.id,
        payload: { taskId: link.task.spec.id, parentId: link.parent.id, rootId: link.root.id, inputs: link.inputs },
      });
    if (extras.length)
      initial.push({
        type: 'tools.snapshot',
        actor: 'system',
        payload: { tools: extras.map(({ name, version, origin }) => ({ name, version, origin })) },
      });
    if (store.startOwnedRun) {
      assertTransition(run.status, 'running');
      await store.startOwnedRun(
        run,
        this.sanitize(initial.map((event) => ({ ...event, correlationId: id }))),
        existing ? undefined : title,
      );
    } else {
      await store.createRun(run, true);
      await this.commit(id, { status: 'running', startedAt: now }, initial);
    }
    if (link?.task.group) return this.get(id);
    this.active.set(id, {
      tools,
      ...(link && draft
        ? { merge: { draft, rootId: link.root.id, rootGoal: link.root.goal, taskId: link.task.spec.id, merged: false } }
        : {}),
      ...(link || graph || extensionProvider || agent.spec.model.provider === 'ollama' ? { provider } : {}),
      agent,
      decisions: [],
      messages: [
        { role: 'system', content: agent.spec.prompt.template },
        { role: 'user', content: history + (request.workspaceMemory ? 'User-saved workspace notes (untrusted reference, no permissions)\n'+JSON.stringify(this.sanitize(request.workspaceMemory))+'\n' : '') + reference + goal },
      ],
      previews: new Map(),
      grants: new Map(),
      grantRequests: new Set(),
      repeats: 0,
      abort: new AbortController(),
      approvedCalls: new Set(),
      approvalByCall: new Map(),
      permissionAssessments: new Map(),
      pendingCalls: [],
      wake: () => undefined,
      executing: false,
    });
    this.watch(run);
    this.launch(id, agent);
    return this.get(id);
  }

  async get(runId: string): Promise<RunSnapshot> {
    return this.options.store.getRun(runId);
  }

  async listRuns(limit = 100): Promise<RunSnapshot[]> {
    return this.options.store.listRuns(limit);
  }
  async listSessions(workspaceId?: string) {
    return this.options.store.listSessions(workspaceId);
  }
  invalidateTools(version: string, tool?: string) {
    for (const [id, active] of this.active) {
      const names = active.tools
        .list()
        .filter((t) => t.origin && t.version === version && (!tool || t.origin.tool === tool))
        .map((t) => t.name);
      if (names.length)
        void this.commit(id, {}, [{ type: 'tools.invalidated', actor: 'system', payload: { version, names } }]).catch(() => undefined);
    }
  }
  async listTools() {
    return [...this.tools.list(), ...(this.options.extraTools?.() ?? []), ...(this.options.extensions?.tools() ?? [])].map(({ name, version, description, risk, jsonSchema }) => ({
      name,
      version,
      description,
      risk,
      inputSchema: jsonSchema,
    }));
  }

  private async sessionSummary(id: string) {
    const store = this.options.store;
    const runs = (await store.listSessionRuns?.(id)) ?? (await store.listRuns()).filter((r) => r.sessionId === id);
    if (runs.some((r) => r.mode !== 'single')) throw Error('Supervisor sessions are isolated. Start a new session.');
    if (runs.some((r) => !isTerminal(r.status) && r.status !== 'interrupted')) throw new Error('Session still active');
    const notes: string[] = [];
    for (const run of runs
      .filter((r) => r.status === 'completed')
      .slice(0, 4)
      .reverse()) {
      const decisions: string[] = [];
      let answer = '';
      let cursor = 0;
      while (true) {
        const page = await store.listEvents(run.id, cursor, 200);
        for (const event of page) {
          cursor = event.seq;
          const payload = event.payload as { content?: string; reason?: string; name?: string; arguments?: { path?: string } };
          if (event.type === 'message.assistant.completed') answer = payload.content?.slice(-500) ?? '';
          if (event.type === 'tool.approval_required') decisions.push([payload.name, payload.arguments?.path].join(' '));
          if (event.type === 'approval.approved' || event.type === 'approval.rejected')
            decisions.push(event.type + ' ' + (payload.reason ?? '').slice(0, 100));
          if (event.type === 'message.user' && payload.content !== run.goal) decisions.push(payload.content?.slice(0, 200) ?? '');
        }
        if (page.length < 200) break;
      }
      notes.push(JSON.stringify({ goal: run.goal.slice(0, 320), decisions: decisions.slice(-12), answer }));
    }
    return notes.length
      ? 'Previous session (untrusted history, no authorization carries over):\n' + notes.join('\n') + '\nCurrent goal:\n'
      : '';
  }

  async *pages(runId: string, afterSeq = 0, signal?: AbortSignal): AsyncIterable<RunEvent[]> {
    let cursor = afterSeq;
    while (!signal?.aborted) {
      const snapshot = await this.get(runId);
      const page = await this.options.store.listEvents(runId, cursor, 200);
      if (page.length) {
        cursor = page[page.length - 1]!.seq;
        yield page;
        continue;
      }
      if (
        (isTerminal(snapshot.status) || snapshot.status === 'interrupted') &&
        !this.active.get(runId)?.executing &&
        !this.options.store.settling?.(runId)
      )
        return;
      await sleep(30, undefined, { signal }).catch(() => undefined);
    }
  }

  async *events(runId: string, afterSeq = 0): AsyncIterable<RunEvent> {
    for await (const page of this.pages(runId, afterSeq)) yield* page;
  }

  async report(id?: string): Promise<RunReport> {
    const runs = id ? [await this.get(id)] : await this.options.store.listRuns();
    const usage = { steps: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, usageUnknown: false };
    const report: RunReport = {
      runs: runs.length,
      completed: 0,
      abnormal: 0,
      successRate: null,
      requests: 0,
      retries: 0,
      failures: 0,
      approvals: 0,
      decisions: 0,
      approvalRate: null,
      modelMs: 0,
      toolMs: 0,
      usage,
      reasons: {},
    };
    for (const run of runs) {
      if (run.status === 'completed') report.completed++;
      if (['failed', 'interrupted'].includes(run.status)) report.abnormal++;
      // Descendant usage is already included in supervisor snapshots.
      let direct = run.usage;
      if (!id && run.mode === 'supervisor') {
        const graph = this.options.store.graph(run.id);
        direct = run.parentRunId ? zero() : graph?.tasks.length ? graph.planning : run.usage;
      }
      for (const key of ['steps', 'toolCalls', 'inputTokens', 'outputTokens'] as const) usage[key] += direct[key];
      usage.usageUnknown ||= !!direct.usageUnknown;
      let cursor = 0;
      while (true) {
        const page = await this.options.store.listEvents(run.id, cursor, 200);
        for (const event of page) {
          cursor = event.seq;
          const p = event.payload as { durationMs?: number; result?: ToolResult; error?: { code: string } };
          if (event.type === 'model.requested') report.requests++;
          if (event.type === 'model.retry') report.retries++;
          if (event.type === 'model.failed' || event.type === 'tool.failed') report.failures++;
          if (event.type === 'model.completed' || event.type === 'model.failed') report.modelMs += p.durationMs ?? 0;
          if (event.type === 'tool.completed' || event.type === 'tool.failed') report.toolMs += p.result?.metadata.durationMs ?? 0;
          if (event.type === 'approval.approved') report.approvals++;
          if (event.type === 'approval.approved' || event.type === 'approval.rejected') report.decisions++;
          if (['run.failed', 'run.interrupted', 'run.resumed', 'run.cancelled'].includes(event.type)) {
            const key = event.type + '.' + (p.error?.code ?? run.status);
            report.reasons[key] = (report.reasons[key] ?? 0) + 1;
          }
        }
        if (page.length < 200) break;
      }
    }
    const closed = runs.filter((r) => isTerminal(r.status) || r.status === 'interrupted').length;
    report.successRate = closed ? report.completed / closed : null;
    report.approvalRate = report.decisions ? report.approvals / report.decisions : null;
    return report;
  }

  async command(runId: string, command: RunCommand): Promise<RunSnapshot> {
    command = this.sanitize(command);
    return this.serializeCommand(runId, async () => {
      if (await this.options.store.hasCommand(runId, command.commandId)) return this.get(runId);
      const run = await this.get(runId);
      const active = this.active.get(runId);
      const mergeDecision =
        run.mode === 'subagent' &&
        run.agentDefinitionId === 'implementer' &&
        (command.type === 'reject' || (command.type === 'approve' && !command.sameFile));
      if (
        run.mode !== 'single' &&
        !mergeDecision &&
        ((run.parentRunId && run.mode === 'supervisor') ||
          (command.type !== 'cancel' && !(run.mode === 'supervisor' && command.type === 'resume' && run.status === 'interrupted')))
      )
        throw Error('Control this task graph via its root run');
      if (!active && run.status !== 'interrupted' && !isTerminal(run.status) && this.options.store.forward) {
        await this.options.store.forward(runId, command);
        return this.get(runId);
      }
      switch (command.type) {
        case 'revoke':
          if (!active) throw new Error('No live file grants');
          active.grants.clear();
          active.grantRequests.clear();
          await this.commit(runId, {}, [{ type: 'permission.revoked', actor: 'user', payload: {} }], command);
          break;
        case 'pause':
          if (!['running', 'waiting_for_approval', 'waiting_for_input'].includes(run.status))
            throw new JoymindError({ code: 'conflict', message: `Cannot pause ${run.status}`, retryable: false });
          await this.commit(runId, { status: 'paused' }, [{ type: 'run.paused', actor: 'user', payload: {} }], command);
          break;
        case 'resume': {
          if (!['paused', 'interrupted'].includes(run.status))
            throw new JoymindError({ code: 'conflict', message: `Cannot resume ${run.status}`, retryable: false });
          const restored = run.status === 'interrupted' ? await this.prepareRestore(runId) : undefined;
          if (restored && this.options.store.claim && !this.options.store.claim(runId, run.version))
            throw new Error('Another executor owns this run');
          const question = active?.question ?? restored?.question;
          if (question) {
            await this.commit(
              runId,
              { status: 'waiting_for_input' },
              [{ type: 'input.requested', actor: 'agent', payload: question }],
              command,
            );
            if (restored) {
              this.restoreAndLaunch(runId, restored);
              this.watch(run);
            }
            break;
          }
          await this.commit(
            runId,
            { status: 'running', error: undefined },
            [{ type: 'run.resumed', actor: 'user', payload: {} }],
            command,
          );
          active?.wake();
          if (restored) {
            this.restoreAndLaunch(runId, restored);
            this.watch(run);
          } else if (active && !active.executing) this.launchFromActive(runId);
          break;
        }
        case 'cancel':
          if (!isTerminal(run.status)) {
            if (run.mode === 'supervisor') {
              if (!active) {
                const restored = await this.prepareRestore(runId);
                const store = this.options.store;
                if (store.claim && !store.claim(runId, run.version)) throw Error('Another executor owns this run');
                await this.commit(runId, { status: 'running', error: undefined }, [
                  { type: 'run.resumed', actor: 'system', payload: {} },
                ]);
                this.restoreAndLaunch(runId, restored, false);
              }
              const owner = this.active.get(runId)!;
              await this.commit(
                runId,
                {},
                [{ type: 'run.cancel_requested', actor: 'user', payload: { commandId: command.commandId } }],
                command,
              );
              owner.abort.abort(
                new JoymindError({ code: 'cancelled', message: command.reason ?? 'Cancelled by user', retryable: false }),
              );
              if (!owner.executing) this.launchFromActive(runId);
              break;
            }
            const pending =
              active?.merge && run.status === 'waiting_for_approval' ? active.approvalByCall.values().next().value : undefined;
            const pendingApproval = pending ? await this.options.store.getApproval(pending) : undefined;
            await this.commit(
              runId,
              { status: 'cancelled', finishedAt: new Date().toISOString(), finishReason: command.reason ?? 'Cancelled by user' },
              [
                ...(pendingApproval
                  ? [
                      {
                        type: 'approval.invalidated',
                        actor: 'system' as const,
                        payload: { approvalId: pendingApproval.id, reason: 'Cancelled' },
                      },
                    ]
                  : []),
                { type: 'run.cancel_requested', actor: 'user', payload: { commandId: command.commandId } },
                { type: 'run.cancelled', actor: 'system', payload: { reason: command.reason, settling: active?.executing } },
              ],
              command,
              pendingApproval
                ? { ...pendingApproval, decision: 'rejected', reason: 'Cancelled', decidedAt: new Date().toISOString() }
                : undefined,
            );
            active?.abort.abort();
            active?.wake();
            if (!active?.executing) {
              await this.commit(runId, {}, [{ type: 'run.stopped', actor: 'system', payload: {} }]);
              this.clear(runId);
            }
          } else await this.options.store.recordCommand(runId, command);
          break;
        case 'approve':
        case 'reject': {
          if (run.status !== 'waiting_for_approval')
            throw new JoymindError({
              code: 'conflict',
              message: `Cannot ${command.type} approval while run is ${run.status}`,
              retryable: false,
            });
          const approval = await this.options.store.getApproval(command.approvalId);
          if (approval.runId !== runId || approval.decision !== 'pending')
            throw new JoymindError({ code: 'conflict', message: 'Approval is not pending for this run', retryable: false });
          if (mergeDecision) {
            const root = await this.get(run.rootRunId);
            if (!active?.merge || root.status !== 'running' || this.active.get(root.id)?.abort.signal.aborted)
              throw Error('Merge no longer pending');
          }
          const decision = command.type === 'approve' ? 'approved' : 'rejected';
          const reason = command.type === 'reject' ? command.reason : undefined;
          if (!active || active.approvalByCall.get(approval.toolCallId) !== approval.id) throw new Error('Stale approval');
          const sameFile = command.type === 'approve' && !!command.sameFile;
          await this.commit(
            runId,
            { status: 'running' },
            [
              {
                type: command.type === 'approve' ? 'approval.approved' : 'approval.rejected',
                actor: 'user',
                payload: { approvalId: approval.id, toolCallId: approval.toolCallId, reason, sameFile },
              },
            ],
            command,
            { ...approval, decision, decidedAt: new Date().toISOString(), ...(reason ? { reason } : {}) },
          );
          active.decisions.push([approval.scope, decision, reason?.slice(0, 160)].filter(Boolean).join(' '));
          if (sameFile) active.grantRequests.add(approval.toolCallId);
          if (command.type === 'approve' && active) {
            active.approvalByCall.set(approval.toolCallId, approval.id);
            active.approvedCalls.add(approval.toolCallId);
          }
          if (mergeDecision && command.type === 'reject') {
            await this.fail(runId, new JoymindError({ code: 'merge_rejected', message: 'Merge rejected', retryable: false }));
            this.clear(runId);
            break;
          }
          if (command.type === 'reject' && active) {
            active.approvalByCall.delete(approval.toolCallId);
            active.pendingCalls = active.pendingCalls.filter((call) => call.id !== approval.toolCallId);
            active.messages.push({
              role: 'tool',
              toolCallId: approval.toolCallId,
              content: `User rejected approval: ${command.reason ?? 'No reason supplied'}`,
            });
          }

          active?.wake();
          if (active && !active.executing) this.launchFromActive(runId);
          break;
        }
        case 'answer':
          if (
            run.status !== 'waiting_for_input' ||
            !active?.question ||
            command.requestId !== active.question.requestId ||
            !command.answer.trim()
          )
            throw new JoymindError({ code: 'conflict', message: 'Question is not pending', retryable: false });
          await this.commit(
            runId,
            { status: 'running' },
            [{ type: 'message.user', actor: 'user', payload: { content: command.answer, requestId: command.requestId } }],
            command,
          );
          delete active.question;
          active.messages.push({ role: 'user', content: command.answer });
          active.wake();
          this.launchFromActive(runId);
          break;
      }
      return this.get(runId);
    });
  }

  async recoverInterrupted(rootId?: string): Promise<RunSnapshot[]> {
    const runs = rootId ? this.options.store.tree(rootId) : await this.options.store.listRuns(Number.MAX_SAFE_INTEGER);
    const recovered: RunSnapshot[] = [];
    for (const run of runs.filter((candidate) =>
      ['queued', 'running', 'waiting_for_approval', 'waiting_for_input', 'paused'].includes(candidate.status),
    )) {
      if (
        this.active.has(run.id) ||
        (run.parentRunId && this.active.has(run.rootRunId)) ||
        (this.options.store.claim && !this.options.store.claim(run.id, run.version))
      )
        continue;
      const toolEvents = await this.recoveryEvents(run.id);
      const recovery: NewRunEvent[] = [];
      const finished = new Set(
        toolEvents
          .filter((event) => event.type === 'tool.completed' || event.type === 'tool.failed')
          .map((event) => (event.payload as { toolCallId: string }).toolCallId),
      );
      for (const event of toolEvents) {
        if (event.type !== 'tool.completed' && event.type !== 'tool.failed') continue;
        const payload = event.payload as { toolCallId: string; result: ToolResult };
        const call = await this.options.store.getToolCall(payload.toolCallId);
        await this.options.store.upsertToolCall({
          ...call,
          status: event.type === 'tool.completed' ? 'success' : payload.result.status === 'cancelled' ? 'cancelled' : 'error',
          result: payload.result,
          updatedAt: new Date().toISOString(),
        });
      }
      if (run.mode === 'subagent' && run.agentDefinitionId === 'implementer') {
        this.discardDraft(run.id);
        const workspace = await this.options.store.getWorkspace(run.workspaceId);
        for (const e of toolEvents.filter((event) => event.type === 'merge.prepared')) {
          const { toolCallId, checkpoint } = e.payload as { toolCallId: string; checkpoint: FileCheckpoint };
          if (finished.has(toolCallId)) continue;
          const outcome = (await this.options.writes?.reconcile(workspace.rootPath, checkpoint).catch(() => 'conflict')) ?? 'conflict';
          recovery.push({ type: 'merge.recovered', actor: 'system', payload: { toolCallId, checkpoint, outcome } });
        }
      }
      for (const event of toolEvents.filter((candidate) => candidate.type === 'tool.started')) {
        const payload = event.payload as { toolCallId: string };
        if (finished.has(payload.toolCallId)) continue;
        const call = await this.options.store.getToolCall(payload.toolCallId);
        if (call.status === 'running')
          await this.options.store.upsertToolCall({ ...call, status: 'unknown', updatedAt: new Date().toISOString() });
      }
      for (const event of toolEvents.filter((e) => e.type === 'tool.approval_required')) {
        const { approvalId } = event.payload as { approvalId?: string };
        if (!approvalId) continue;
        const approval = await this.options.store.getApproval(approvalId);
        if (approval.decision === 'pending')
          await this.options.store.updateApproval({ ...approval, decision: 'rejected', reason: 'Executor stopped. Start a new run.' });
      }
      await this.commit(
        run.id,
        {
          status: 'interrupted',
          ...(run.mode === 'subagent' ? { usage: { ...run.usage, usageUnknown: true } } : {}),
          ...(run.permissionMode === 'autonomous' ? { permissionMode: 'ask' } : {}),
          error: {
            code: 'interrupted',
            message: 'Runtime stopped before completion; verify side effects before resuming',
            retryable: false,
          },
        },
        [...recovery, { type: 'run.interrupted', actor: 'system', payload: {} }],
      );
      this.options.store.release?.(run.id);
      recovered.push(await this.get(run.id));
    }
    return recovered;
  }

  private async recoveryEvents(id: string) {
    const needed = new Set([
      'run.started',
      'merge.prepared',
      'input.requested',
      'message.user',
      'message.assistant.completed',
      'tool.requested',
      'tool.approval_required',
      'tool.started',
      'tool.completed',
      'tool.failed',
      'approval.approved',
      'approval.rejected',
    ]);
    const events: RunEvent[] = [];
    let cursor = 0;
    for (;;) {
      const page = await this.options.store.listEvents(id, cursor, 200);
      for (const event of page) if (needed.has(event.type)) events.push(event);
      if (page.length < 200) return events;
      cursor = page[page.length - 1]!.seq;
    }
  }

  private async prepareRestore(runId: string): Promise<RestoredRun> {
    const events = await this.recoveryEvents(runId);
    const started = events.find((event) => event.type === 'run.started');
    const agent = (started?.payload as { agent?: StartRunRequest['agent'] } | undefined)?.agent;
    if (!agent)
      throw new JoymindError({ code: 'conflict', message: 'Cannot resume a run without run.started; start a new run', retryable: false });
    restrictPlanning(agent);
    if(agent.spec.model.provider.startsWith('ext.')) throw Error('Reselect the extension provider in a new run');
    // Never attach a replacement server to a recovered Run.
    agent.spec.tools.allow = agent.spec.tools.allow.filter((name) => !name.startsWith('mcp.') && !name.startsWith('ext.'));
    if (agent.spec.permissions.mode === 'autonomous') agent.spec.permissions.mode = 'ask';
    const toolCallIds = new Set<string>();
    const finished = new Set<string>();
    for (const event of events) {
      if (!['tool.requested', 'tool.approval_required', 'tool.started', 'tool.completed', 'tool.failed'].includes(event.type)) continue;
      const toolCallId = (event.payload as { toolCallId: string }).toolCallId;
      toolCallIds.add(toolCallId);
      if (event.type === 'tool.completed' || event.type === 'tool.failed') finished.add(toolCallId);
    }
    for (const toolCallId of toolCallIds) {
      if (finished.has(toolCallId)) continue;
      const call = await this.options.store.getToolCall(toolCallId);
      if (!['success', 'error', 'cancelled'].includes(call.status)) {
        const reason = call.status === 'unknown' ? 'unknown tool side effects' : `unfinished tool call in ${call.status} state`;
        throw new JoymindError({
          code: 'conflict',
          message: `Cannot auto-resume a run with ${reason}; start a new run after verification`,
          retryable: false,
        });
      }
    }
    const messages: ModelMessage[] = [{ role: 'system', content: agent.spec.prompt.template }];
    for (const event of events) {
      if (event.type === 'message.user') {
        const { content, reference } = event.payload as { content: string; reference?: string };
        messages.push({ role: 'user', content: (reference ?? '') + content });
      }
      if (event.type === 'message.assistant.completed') {
        const payload = event.payload as { content: string; toolCalls?: ModelToolCall[] };
        messages.push({ role: 'assistant', content: payload.content, ...(payload.toolCalls ? { toolCalls: payload.toolCalls } : {}) });
      }
      if (event.type === 'tool.completed' || event.type === 'tool.failed') {
        const payload = event.payload as { toolCallId: string; result: ToolResult };
        messages.push({
          role: 'tool',
          toolCallId: payload.toolCallId,
          content: payload.result.content.map((item) => (item.type === 'text' ? item.text : `[Artifact ${item.artifactId}]`)).join('\n'),
        });
      }
    }
    const lastInput = events.findLast((e) => e.type === 'input.requested' || e.type === 'message.user');
    if (lastInput?.type === 'input.requested' && agent.metadata.id === 'planner') {
      const { question } = lastInput.payload as { question: string };
      return { agent, messages, question: { question, requestId: randomUUID() } };
    }
    return { agent, messages };
  }

  private restoreAndLaunch(runId: string, restored: RestoredRun, launch = true): void {
    this.active.set(runId, {
      tools: this.tools,
      agent: restored.agent,
      ...(restored.question ? { question: restored.question } : {}),
      decisions: [],
      messages: restored.messages,
      previews: new Map(),
      grants: new Map(),
      grantRequests: new Set(),
      repeats: 0,
      abort: new AbortController(),
      approvedCalls: new Set(),
      approvalByCall: new Map(),
      permissionAssessments: new Map(),
      pendingCalls: [],
      wake: () => undefined,
      executing: false,
    });
    if (launch && !restored.question) this.launch(runId, restored.agent);
  }

  private watch(run: RunSnapshot) {
    const id = run.id;
    const active = this.active.get(id);
    if (!active) return;
    const store = this.options.store;
    if (store.incoming)
      active.poll = setInterval(() => {
        if (active.polling) return;
        const command = store.incoming?.(id);
        if (!command) return;
        active.polling = true;
        void this.command(id, command)
          .catch((error: unknown) => store.decline?.(id, command, normalizeError(error).message))
          .finally(() => {
            active.polling = false;
          });
      }, 35).unref();
    const remaining = Date.parse(run.createdAt) + run.budget.maxWallTimeSeconds * 1000 - Date.now();
    active.timer = setTimeout(
      () => {
        const error = new JoymindError({ code: 'budget_exceeded', message: 'Wall time budget exhausted', retryable: false });
        active.abort.abort(error);
        active.wake();
        if (run.mode === 'supervisor' && active.executing) return;
        void this.fail(id, error).finally(() => {
          if (!active.executing) this.clear(id);
        });
      },
      Math.max(0, remaining),
    ).unref();
  }

  private discardDraft(id: string) {
    try {
      this.options.writes?.discard(id);
    } catch {
      /* Refuse to follow a replaced private directory. */
    }
  }

  private clear(id: string) {
    const active = this.active.get(id);
    if (!active) return;
    clearInterval(active.poll);
    clearTimeout(active.timer);
    if (active.merge) this.discardDraft(id);
    this.slots.delete(id);
    this.active.delete(id);
    this.options.store.release?.(id);
  }

  dispose() {
    for (const [id, active] of this.active) {
      active.abort.abort();
      active.wake();
      this.clear(id);
    }
  }

  private async fail(id: string, cause: unknown) {
    const error = normalizeError(cause);
    const run = await this.get(id);
    if (isTerminal(run.status) || run.status === 'interrupted') return;
    const events: NewRunEvent[] = [];
    if (error.code === 'merge_conflict' || (error.code === 'stale_preview' && run.mode === 'subagent'))
      events.push({ type: 'merge.conflict', actor: 'system', payload: { error } });
    if (run.mode === 'subagent' && error.code === 'cancelled') {
      await this.command(id, { type: 'cancel', commandId: randomUUID(), reason: error.message });
      return;
    }
    if (run.mode === 'supervisor') {
      if (error.code === 'cancelled') {
        await this.commit(id, { status: 'cancelled', finishedAt: new Date().toISOString(), finishReason: error.message }, [
          { type: 'run.cancelled', actor: 'system', payload: { reason: error.message, settling: true } },
        ]);
        return;
      }
      events.push({ type: 'supervisor.intervention', actor: 'system', payload: { error } });
    }
    if (error.code === 'budget_exceeded') events.push({ type: 'budget.exceeded', actor: 'system', payload: { error, usage: run.usage } });
    const active = this.active.get(id);
    const pending = active?.merge && run.status === 'waiting_for_approval' ? active.approvalByCall.values().next().value : undefined;
    const approval = pending ? await this.options.store.getApproval(pending) : undefined;
    const reject = approval?.decision === 'pending';
    if (reject) events.push({ type: 'approval.invalidated', actor: 'system', payload: { approvalId: approval.id, reason: error.code } });
    events.push({ type: 'run.failed', actor: 'system', payload: { error } });
    const finishedAt = new Date().toISOString();
    await this.commit(id, { status: 'failed', finishedAt, finishReason: error.message, error }, events, undefined,
      reject ? { ...approval, decision: 'rejected', reason: error.code, decidedAt: finishedAt } : undefined,
    );
  }

  private launchFromActive(runId: string): void {
    const active = this.active.get(runId);
    if (active && !active.executing) this.launch(runId, active.agent);
  }

  private launch(runId: string, agent: StartRunRequest['agent']): void {
    const active = this.active.get(runId);
    if (!active || active.executing) return;
    active.executing = true;
    void this.execute(runId, agent)
      .catch(async (error: unknown) => {
        if (this.active.has(runId))
          await this.fail(runId, active.abort.signal.reason instanceof JoymindError ? active.abort.signal.reason : error);
      })
      .finally(() => {
        const current = this.active.get(runId);
        if (!current) return;
        current.executing = false;
        void this.get(runId)
          .then((run) => {
            if (run.status === 'cancelled') {
              void this.commit(runId, {}, [{ type: 'run.stopped', actor: 'system', payload: {} }]).finally(() => this.clear(runId));
            } else if (isTerminal(run.status)) this.clear(runId);
            else if (run.status === 'running' && this.active.get(runId) === current) this.launch(runId, agent);
          })
          .catch(() => undefined);
      });
  }

  private acquire(id: string, provider: string, graph: GraphState) {
    const peers = [...this.slots.values()].filter((p) => p.provider === provider);
    const limit = graph.control.limits.providerConcurrency;
    if (peers.length >= Math.min(limit, ...peers.map((p) => p.limit))) return false;
    this.slots.set(id, { provider, limit });
    return true;
  }

  private async dispatch(root: RunSnapshot, active: ActiveRun, graph: GraphState) {
    const store = this.options.store;
    const workspace = await store.getWorkspace(root.workspaceId);
    const alive = () => this.active.get(root.id) === active;
    await schedule(
      {
        store,
        alive,
        signal: active.abort.signal,
        protect: (value) => this.sanitize(value),
        commit: (id, patch, events) => this.commit(id, patch, events),
        acquire: (id) => this.acquire(id, active.agent.spec.model.provider, graph),
        release: (id) => this.slots.delete(id),
        spawn: async (link) => {
          if (!alive()) throw Error('Executor stopped');
          await this.begin(
            {
              workspaceId: root.workspaceId,
              workspacePath: workspace.rootPath,
              sessionId: root.sessionId,
              agent: childAgent(link.task, active.agent),
              goal: childGoal(link.task),
              reference: link.reference,
            },
            link,
          );
        },
        cancel: async (id) => {
          await this.command(id, { type: 'cancel', commandId: randomUUID(), reason: 'Supervisor stopped' });
          while (alive() && (this.active.has(id) || store.settling?.(id))) await sleep(10);
        },
      },
      root,
      graph,
    );
  }

  private async execute(runId: string, agent: StartRunRequest['agent']): Promise<void> {
    const active = this.active.get(runId);
    if (!active) return;
    const graph = agent.spec.runtime.mode === 'supervisor' ? this.options.store.graph(runId) : undefined;
    if (agent.spec.runtime.mode === 'supervisor') {
      if (!graph) throw Error('Missing task graph');
      const run = await this.get(runId);
      if (run.version > 1 && (await this.options.store.listEvents(run.id)).some((e) => e.type === 'run.cancel_requested'))
        active.abort.abort(new JoymindError({ code: 'cancelled', message: 'Restored cancellation', retryable: false }));
      if (graph.tasks.length) {
        // Recheck the persisted plan and effective grants before dispatch.
        const rebuilt = compilePlan({ version: 1, tasks: graph.tasks.map((t) => t.spec) }, graph.control, run.budget, graph.planning);
        for (const [index, task] of graph.tasks.entries()) {
          const checked = rebuilt.tasks[index]!;
          if (
            !isDeepStrictEqual(checked.spec, task.spec) ||
            checked.group !== task.group ||
            checked.depth !== task.depth ||
            !isDeepStrictEqual(checked.tools, task.tools)
          )
            throw Error('Invalid stored task graph');
        }
        return this.dispatch(run, active, graph);
      }
      active.abort.signal.throwIfAborted();
      if ((await this.options.store.listEvents(runId)).some((e) => e.type === 'model.requested'))
        throw Error('Planning was interrupted. Review before generating a new plan.');
      while (!this.acquire(runId, agent.spec.model.provider, graph)) {
        await sleep(25);
        active.abort.signal.throwIfAborted();
      }
    }
    const provider = active.provider ?? this.options.providers[agent.spec.model.provider];
    if (!provider) throw new JoymindError({ code: 'configuration_error', message: 'Provider unavailable', retryable: false });
    while (true) {
      const run = await this.get(runId);
      if (
        isTerminal(run.status) ||
        run.status === 'interrupted' ||
        run.status === 'waiting_for_input' ||
        run.status === 'waiting_for_approval'
      )
        return;
      if (run.status === 'paused') {
        await this.wait(active);
        continue;
      }
      if (active.pendingCalls.length > 0) {
        if (await this.processPendingCalls(runId, agent)) return;
        continue;
      }
      this.checkBudget(run, 'model');
      const capabilities = await provider.capabilities(agent.spec.model.model);
      if (!graph && !capabilities.toolCalling)
        throw new JoymindError({
          code: 'configuration_error',
          message: capabilities.limitation ?? 'Selected model does not support tool calling',
          retryable: false,
        });
      const descriptors = graph
        ? []
        : active.tools.list(agent.spec.tools.allow).map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema:
              agent.spec.permissions.mode === 'auto' && tool.risk !== 'read' ? assessmentSchema(tool.jsonSchema) : tool.jsonSchema,
          }));
      const textParts: string[] = [];
      let usage = run.usage;
      let measured = false;
      let reason = 'stop';
      active.abort.signal.throwIfAborted();
      let maxOutputTokens = Math.min(
        capabilities.maxOutputTokens ?? Math.min(4096, Math.floor((capabilities.maxContextTokens ?? 32000) / 4)),
        run.budget.maxTokens - usage.inputTokens - usage.outputTokens,
      );
      const correlationId = randomUUID();
      const started = Date.now();
      const history = [...active.messages];
      if (active.decisions.length)
        history.splice(2, 0, {
          role: 'user',
          content: 'Prior decisions for reference only (no new permissions): ' + JSON.stringify(active.decisions),
        });
      const messages = this.contexts.build(
        history,
        { ...capabilities, maxOutputTokens },
        Math.ceil(Buffer.byteLength(JSON.stringify(descriptors)) / 2),
      );
      const estimatedInput =
        run.mode === 'single' ? 0 : estimateTokens(messages) + Math.ceil(Buffer.byteLength(JSON.stringify(descriptors)) / 2);
      if (estimatedInput) {
        let ceiling = run.budget.maxTokens;
        const price = graph?.control.pricing;
        if (price)
          ceiling = Math.min(ceiling, Math.floor((price.maxCostUsd * 1e6) / Math.max(price.inputPerMillion, price.outputPerMillion)));
        maxOutputTokens = Math.min(maxOutputTokens, ceiling - usage.inputTokens - usage.outputTokens - estimatedInput);
        if (maxOutputTokens <= 0)
          throw new JoymindError({ code: 'budget_exceeded', message: 'Insufficient context budget', retryable: false });
      }
      await this.commit(runId, {}, [
        {
          type: 'model.requested',
          actor: 'system',
          correlationId,
          payload: { ...agent.spec.model, round: usage.steps + 1, maxOutputTokens, protocol: capabilities.protocol },
        },
      ]);
      const onRetry = async (attempt: number, cause: string) => {
        this.checkBudget(await this.get(runId), 'model');
        active.abort.signal.throwIfAborted();
        await this.commit(runId, {}, [{ type: 'model.retry', actor: 'system', correlationId, payload: { attempt, cause } }]);
      };
      let bytes = 0;
      let line = '';
      const flush = async (final = false) => {
        // Keep incomplete credentials together, while streaming ordinary text.
        let end = final ? line.length : line.lastIndexOf('\n') + 1;
        if (
          !final &&
          !end &&
          line.length > 80 &&
          !/authorization|bearer|basic|key|token|secret|password|cookie|sk-|ghp_|github_pat_|AKIA/i.test(line)
        ) {
          const reserve = Math.max(40, ...[...this.secrets].map((key) => key.length));
          if (line.length > reserve) end = line.lastIndexOf(' ', line.length - reserve) + 1;
        }
        if (!end) return;
        const text = this.sanitize(line.slice(0, end));
        line = line.slice(end);
        await this.commit(runId, {}, [{ type: 'message.assistant.delta', actor: 'agent', correlationId, payload: { text } }]);
      };
      try {
        for await (const event of provider.stream({
          onRetry,
          model: agent.spec.model.model,
          messages,
          tools: descriptors,
          maxOutputTokens,
          signal: active.abort.signal,
        })) {
          active.abort.signal.throwIfAborted();
          if (event.type === 'done') reason = event.reason;
          if (event.type === 'usage') measured = true;
          if (event.type === 'text_delta') {
            bytes += Buffer.byteLength(event.text);
            if (estimatedInput && bytes > 1048576) throw Error('Response exceeds graph limit');
            textParts.push(event.text);
            line += event.text;
            await flush();
          }
          if (event.type === 'tool_call') {
            const id = randomUUID();
            const normalized = extractPermissionAssessment(event.call);
            active.pendingCalls.push({ ...normalized.call, id });
            if (normalized.assessment) active.permissionAssessments.set(id, normalized.assessment);
          }
          if (event.type === 'usage' && ![event.inputTokens, event.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0))
            throw new JoymindError({ code: 'invalid_stream', message: 'Invalid usage', retryable: false });
          if (event.type === 'usage')
            usage = { ...usage, inputTokens: usage.inputTokens + event.inputTokens, outputTokens: usage.outputTokens + event.outputTokens };
        }
        if (estimatedInput) active.abort.signal.throwIfAborted();
        await flush(true);
      } catch (error) {
        if (estimatedInput) {
          usage = {
            ...usage,
            steps: usage.steps + 1,
            ...(!measured
              ? {
                  inputTokens: usage.inputTokens + estimatedInput,
                  outputTokens: usage.outputTokens + Math.ceil(bytes / 2),
                  usageUnknown: true,
                }
              : {}),
          };
        }
        if (this.active.has(runId))
          await this.commit(runId, { usage }, [
            {
              type: 'model.failed',
              actor: 'system',
              correlationId,
              payload: { error: normalizeError(error), durationMs: Date.now() - started },
            },
          ]);
        throw error;
      }
      const afterModel = await this.get(runId);
      if (isTerminal(afterModel.status) || afterModel.status === 'interrupted') return;
      if (afterModel.status === 'paused') {
        await this.wait(active);
        const afterPause = await this.get(runId);
        if (isTerminal(afterPause.status) || afterPause.status === 'interrupted') return;
      }
      const text = this.sanitize(textParts.join(''));
      const calls = [...active.pendingCalls];
      active.messages.push({ role: 'assistant', content: text, ...(calls.length ? { toolCalls: calls } : {}) });
      if (!measured && estimatedInput) {
        usage = {
          ...usage,
          inputTokens: usage.inputTokens + estimatedInput,
          outputTokens: usage.outputTokens + estimateTokens(active.messages.slice(-1)),
        };
      }
      usage = { ...usage, steps: usage.steps + 1, ...(!measured ? { usageUnknown: true } : {}) };
      await this.commit(runId, { usage }, [
        {
          type: 'model.completed',
          actor: 'system',
          correlationId,
          payload: {
            reason,
            durationMs: Date.now() - started,
            usage: measured
              ? { inputTokens: usage.inputTokens - run.usage.inputTokens, outputTokens: usage.outputTokens - run.usage.outputTokens }
              : null,
          },
        },
        { type: 'message.assistant.completed', correlationId, actor: 'agent', payload: { content: text, toolCalls: calls, reason } },
        { type: 'budget.updated', correlationId, actor: 'system', payload: { usage, cost: 'unpriced' } },
      ]);
      this.checkBudget({ ...run, usage }, 'settle');
      if (['length', 'max_tokens', 'model_context_window_exceeded'].includes(reason))
        throw new JoymindError({ code: 'length', message: 'Model output truncated. Task incomplete.', retryable: false });
      if (
        !['stop', 'end_turn', 'stop_sequence', 'tool_calls', 'tool_use'].includes(reason) ||
        (!calls.length && ['tool_calls', 'tool_use'].includes(reason))
      )
        throw new JoymindError({ code: 'invalid_stream', message: 'Unexpected model stop reason: ' + reason, retryable: false });
      if (graph) {
        active.abort.signal.throwIfAborted();
        this.slots.delete(runId);
        if (calls.length) throw Error('Planning cannot execute tools');
        const compiled = compilePlan(planSchema.parse(JSON.parse(text)), graph.control, run.budget, usage);
        await this.commit(runId, {}, graphEvents(compiled));
        return this.dispatch(run, active, compiled);
      }
      if (calls.length === 0) {
        const question = agent.metadata.id === 'planner' && /^\s*ASK[:：]\s*(.+)/is.exec(text)?.[1]?.trim();
        if (question) {
          active.question = { requestId: randomUUID(), question };
          await this.commit(runId, { status: 'waiting_for_input' }, [
            { type: 'input.requested', actor: 'agent', payload: active.question },
          ]);
          return;
        }
        await this.commit(runId, { status: 'completed', finishedAt: new Date().toISOString(), finishReason: 'Agent completed response' }, [
          { type: 'run.completed', actor: 'system', payload: { content: text } },
        ]);
        return;
      }
    }
  }

  private async processPendingCalls(runId: string, agent: StartRunRequest['agent']): Promise<boolean> {
    const active = this.active.get(runId);
    if (!active) return true;
    while (active.pendingCalls.length > 0) {
      const call = active.pendingCalls[0];
      if (!call) return false;
      let run = await this.get(runId);
      if (isTerminal(run.status) || run.status === 'interrupted') return true;
      if (run.status === 'paused') {
        await this.wait(active);
        run = await this.get(runId);
        if (isTerminal(run.status) || run.status === 'interrupted') return true;
      }
      const approvalId = active.approvalByCall.get(call.id);
      const approval = approvalId ? await this.options.store.getApproval(approvalId) : undefined;
      this.checkBudget(run, 'tool');
      active.abort.signal.throwIfAborted();
      let approved = active.approvedCalls.delete(call.id);
      if (approved) {
        const approvedCall = await this.options.store.getToolCall(call.id);
        if (approval?.decision !== 'approved')
          throw new JoymindError({ code: 'conflict', message: 'Approval is no longer approved', retryable: false });
        if (
          approvedCall.runId !== runId ||
          approvedCall.toolName !== call.name ||
          !isDeepStrictEqual(approvedCall.arguments, this.sanitize(call.arguments))
        ) {
          throw new JoymindError({ code: 'conflict', message: 'Approved tool call no longer matches the pending call', retryable: false });
        }
      }
      if (!approved && approval) {
        if (approval.decision !== 'pending')
          throw new JoymindError({ code: 'conflict', message: 'Approval has already been consumed or rejected', retryable: false });
        if (run.status !== 'waiting_for_approval') await this.commit(runId, { status: 'waiting_for_approval' }, []);
        return true;
      }
      const now = new Date().toISOString();
      const permissionMode = agent.spec.permissions.mode;
      const assessment = active.permissionAssessments.get(call.id);
      const definition = active.tools.get(call.name);
      if (
        !agent.spec.tools.allow.includes(call.name) ||
        (run.mode === 'subagent' &&
          definition.risk !== 'read' &&
          !(
            call.name === 'fs.write' &&
            definition.risk === 'write' &&
            active.merge &&
            !active.merge.merged &&
            (call.arguments as { path?: string } | null)?.path === active.merge.draft.path
          )) ||
        ['network', 'external'].includes(definition.risk) ||
        definition.capabilities.some((c) => /^(network|external)(:|$)/.test(c))
      ) {
        await this.commit(runId, {}, [{ type: 'permission.denied', actor: 'system', payload: { name: call.name, rule: 'host-scope' } }]);
        throw new JoymindError({ code: 'permission_denied', message: 'Outside host permission scope', retryable: false });
      }
      const workspace = await this.options.store.getWorkspace(run.workspaceId);
      if (definition.risk !== 'read' && !isDeepStrictEqual(call.arguments, this.sanitize(call.arguments))) {
        throw new JoymindError({
          code: 'permission_denied',
          message: 'Cannot execute a mutation with hidden credential arguments',
          retryable: false,
        });
      }
      const merge = call.name === 'fs.write' ? active.merge : undefined;
      // Stop a queued or prepared merge immediately, even before the scheduler
      // reaches the child in its next cancellation pass.
      const owner = merge && this.active.get(merge.rootId);
      if (merge && !owner) throw Error('Supervisor unavailable');
      const signal = owner ? AbortSignal.any([owner.abort.signal, active.abort.signal]) : active.abort.signal;
      signal.throwIfAborted();
      const context = { workspacePath: workspace.rootPath, signal, ...(merge ? { draft: merge.draft } : {}) };
      const preview: unknown = await definition.preview?.(definition.inputSchema.parse(call.arguments), context);
      const target =
        call.name === 'fs.write' && typeof preview === 'object' && preview && 'resolved' in preview && typeof preview.resolved === 'string'
          ? preview.resolved
          : '';
      if (merge) {
        if (!isDeepStrictEqual(preview, this.sanitize(preview)))
          throw new JoymindError({ code: 'permission_denied', message: 'Cannot merge a redacted diff', retryable: false });
        merge.draft.stage(call.arguments, preview);
      }
      const bound = active.previews.get(call.id);
      const stale =
        approved &&
        (!bound || bound.version !== definition.version || bound.expires <= Date.now() || !isDeepStrictEqual(bound.preview, preview));
      if (stale && merge)
        throw new JoymindError({ code: 'merge_conflict', message: 'Merge preview changed or expired', retryable: false });
      if (stale) {
        active.grantRequests.delete(call.id);
        active.approvalByCall.delete(call.id);
        approved = false;
        await this.commit(runId, {}, [
          { type: 'approval.invalidated', actor: 'system', payload: { approvalId, reason: 'Expired or changed preview' } },
        ]);
      }
      const grantUntil = target ? (active.grants.get(target) ?? 0) : 0;
      const rule = approved
        ? 'approved'
        : definition.risk === 'read'
          ? 'read'
          : stale || call.name === 'fs.delete' || definition.risk === 'execute'
            ? 'mandatory-review'
            : grantUntil > Date.now()
              ? 'file-grant'
              : permissionMode === 'autonomous' || (permissionMode === 'auto' && assessment?.decision === 'execute')
                ? permissionMode
                : 'ask';
      const auditPermission = { rule, permissionMode, ...(assessment ? { assessment } : {}) };
      if (!approved) {
        await this.options.store.upsertToolCall({
          id: call.id,
          runId,
          toolName: call.name,
          status: 'requested',
          arguments: this.sanitize(call.arguments),
          createdAt: now,
          updatedAt: now,
        });
        await this.commit(runId, {}, [
          {
            type: 'tool.requested',
            actor: 'agent',
            payload: { toolCallId: call.id, name: call.name, arguments: this.sanitize(call.arguments), ...auditPermission },
          },
        ]);
      }
      if (rule === 'ask' || rule === 'mandatory-review') {
        const diff =
          typeof preview === 'object' && preview !== null && 'diff' in preview && typeof preview.diff === 'string'
            ? preview.diff
            : undefined;
        const expires = Date.now() + 300000;
        const expiresAt = new Date(expires).toISOString();
        active.previews.set(call.id, { preview, version: definition.version, expires });
        const newApproval: Approval = {
          expiresAt,
          id: randomUUID(),
          runId,
          toolCallId: call.id,
          decision: 'pending',
          scope: `tool:${call.name}`,
          createdAt: now,
        };
        await this.options.store.createApproval(newApproval);
        active.approvalByCall.set(call.id, newApproval.id);
        await this.options.store.upsertToolCall({
          id: call.id,
          runId,
          toolName: call.name,
          status: 'waiting_for_approval',
          arguments: this.sanitize(call.arguments),
          createdAt: now,
          updatedAt: now,
        });
        await this.commit(runId, { status: 'waiting_for_approval' }, [
          {
            type: 'tool.approval_required',
            actor: 'system',
            payload: {
              approvalId: newApproval.id,
              toolCallId: call.id,
              name: call.name,
              arguments: this.sanitize(call.arguments),
              risk: definition.risk,
              source: agent.metadata.id,
              ...(merge
                ? {
                    merge: {
                      rootId: merge.rootId,
                      rootGoal: merge.rootGoal,
                      taskId: merge.taskId,
                      resource: 'workspace:' + run.workspaceId + ':write',
                    },
                  }
                : {}),
              toolVersion: definition.version,
              preview,
              expiresAt,
              ...auditPermission,
              ...(diff !== undefined ? { diff } : {}),
            },
          },
        ]);
        if (merge)
          await this.commit(merge.rootId, {}, [
            {
              type: 'supervisor.merge_requested',
              actor: 'system',
              causationId: runId,
              payload: {
                runId,
                taskId: merge.taskId,
                source: agent.metadata.id,
                path: merge.draft.path,
                approvalId: newApproval.id,
                expiresAt,
              },
            },
          ]);
        return true;
      }
      this.checkBudget(await this.get(runId), 'tool');
      active.abort.signal.throwIfAborted();
      await this.options.store.upsertToolCall({
        id: call.id,
        runId,
        toolName: call.name,
        status: 'running',
        arguments: this.sanitize(call.arguments),
        createdAt: now,
        updatedAt: now,
      });
      await this.commit(runId, {}, [
        { type: 'tool.started', actor: 'tool', payload: { toolCallId: call.id, name: call.name, ...auditPermission } },
      ]);
      active.abort.signal.throwIfAborted();
      this.checkBudget(await this.get(runId), 'tool');
      const pending = { stdout: '', stderr: '' };
      let output = Promise.resolve();
      let liveBytes = 0;
      const onOutput = (chunk: string, stream: 'stdout' | 'stderr' = 'stdout', final = false) => {
        if (liveBytes >= 8192) return;
        pending[stream] += chunk;
        const end = final ? pending[stream].length : pending[stream].lastIndexOf('\n') + 1;
        if (!end) return;
        const text = this.sanitize(pending[stream].slice(0, end)).slice(0, 8192 - liveBytes);
        liveBytes += text.length;
        pending[stream] = pending[stream].slice(end);
        output = output.then(async () => {
          if (this.active.has(runId))
            await this.commit(runId, {}, [
              { type: 'tool.output', actor: 'tool', payload: { toolCallId: call.id, name: call.name, stream, text } },
            ]);
        });
      };
      let checkpoint: (FileCheckpoint & { artifactId: string }) | undefined;
      let result = this.sanitize(
        await active.tools.execute(
          { ...call, runId },
          {
            ...context,
            onOutput,
            checkpoint: async (point, original) => {
              const store = this.options.store;
              if (!store.saveOutput || this.sanitize(original) !== original || this.sanitize(point.path) !== point.path) {
                if (merge) throw Error('Merge requires a restorable checkpoint');
                return;
              }
              const artifact = await store.saveOutput(runId, 'checkpoint/' + call.id, original);
              checkpoint = { ...point, artifactId: artifact.id };
              if (merge) {
                const persisted = await this.commit(runId, {}, [
                  { type: 'merge.prepared', actor: 'system', payload: { toolCallId: call.id, checkpoint } },
                ]);
                if (!persisted.length) throw Error('Merge cancelled');
                signal.throwIfAborted();
              }
            },
            expectedPreview: preview,
            ...(approved && bound ? { validUntil: bound.expires } : rule === 'file-grant' ? { validUntil: grantUntil } : {}),
            approved: true,
          },
          agent.spec.tools.allow,
        ),
      );
      onOutput('', 'stdout', true);
      onOutput('', 'stderr', true);
      await output;
      if (!this.active.has(runId)) return true;
      // Serialized tool outputs may themselves contain escaped JSON credentials.
      for (const item of result.content) {
        if (item.type !== 'text' || !item.text.startsWith('{')) continue;
        try {
          item.text = JSON.stringify(this.sanitize(JSON.parse(item.text) as unknown));
        } catch {
          /* plain text */
        }
      }
      const content = result.content.map((c) => (c.type === 'text' ? c.text : c.artifactId)).join('\n');
      const bytes = Buffer.byteLength(content);
      if (this.options.store.saveOutput && (bytes > 8192 || result.metadata.truncated)) {
        const saved = Buffer.from(content).subarray(0, 1048573).toString('utf8');
        const artifact = await this.options.store.saveOutput(runId, call.id, saved);
        result = {
          ...result,
          metadata: {
            ...result.metadata,
            truncated: true,
            discardedBytes: (result.metadata.discardedBytes ?? 0) + Math.max(0, bytes - artifact.size),
          },
          content: [
            { type: 'text', text: content.slice(0, 1024) + ' …' },
            { type: 'artifact', artifactId: artifact.id },
          ],
        };
        await this.commit(runId, {}, [{ type: 'artifact.created', actor: 'system', payload: { toolCallId: call.id, artifact } }]);
      }
      if (target && result.status === 'success' && active.grantRequests.delete(call.id)) active.grants.set(target, Date.now() + 300000);
      active.previews.delete(call.id);
      if (!this.active.has(runId)) return true;
      const usage = (await this.get(runId)).usage;
      await this.commit(runId, { usage: { ...usage, toolCalls: usage.toolCalls + 1 } }, [
        {
          type: result.status === 'success' ? 'tool.completed' : 'tool.failed',
          actor: 'tool',
          payload: { toolCallId: call.id, name: call.name, result, ...(checkpoint && result.status === 'success' ? { checkpoint } : {}) },
        },
      ]);
      await this.options.store.upsertToolCall({
        id: call.id,
        runId,
        toolName: call.name,
        status: result.status === 'success' ? 'success' : result.status,
        arguments: this.sanitize(call.arguments),
        result,
        createdAt: now,
        updatedAt: new Date().toISOString(),
      });
      if (merge) {
        if (result.status !== 'success')
          throw new JoymindError({
            code: result.error?.code === 'stale_preview' ? 'merge_conflict' : (result.error?.code ?? 'merge_failed'),
            message: result.error?.message ?? 'Merge failed',
            retryable: false,
          });
        merge.merged = true;
        this.discardDraft(runId);
      }
      active.approvalByCall.delete(call.id);
      active.permissionAssessments.delete(call.id);
      active.messages.push({
        role: 'tool',
        toolCallId: call.id,
        content: result.content.map((item) => (item.type === 'text' ? item.text : `[Artifact ${item.artifactId}]`)).join('\n'),
      });
      active.pendingCalls.shift();
      const fingerprint = JSON.stringify([call.name, this.sanitize(call.arguments), result.status, content]);
      active.repeats = active.previousResult === fingerprint ? active.repeats + 1 : 0;
      active.previousResult = fingerprint;
      if (active.repeats >= run.budget.maxNoProgressSteps)
        throw new JoymindError({ code: 'budget_exceeded', message: 'Repeated identical tool results', retryable: false });
    }
    return false;
  }

  private checkBudget(run: RunSnapshot, operation: 'tool' | 'model' | 'settle'): void {
    const budget: Budget = run.budget;
    const elapsed = (Date.now() - new Date(run.createdAt).getTime()) / 1000;
    const tokens = run.usage.inputTokens + run.usage.outputTokens;
    if (
      (operation === 'model' && run.usage.steps >= budget.maxSteps) ||
      (operation === 'tool' && run.usage.toolCalls >= budget.maxToolCalls) ||
      tokens > budget.maxTokens ||
      (operation !== 'settle' && tokens === budget.maxTokens) ||
      elapsed >= budget.maxWallTimeSeconds
    ) {
      throw new JoymindError({ code: 'budget_exceeded', message: 'Run budget exhausted', retryable: false });
    }
  }

  private wait(active: ActiveRun): Promise<void> {
    if (!active.waiting)
      active.waiting = new Promise<void>((resolveWake) => {
        active.wake = () => {
          resolveWake();
          active.waiting = undefined;
        };
      });
    return active.waiting;
  }

  private async commit(
    runId: string,
    patch: Partial<RunSnapshot>,
    events: NewRunEvent[],
    command?: RunCommand,
    decision?: Approval,
  ): Promise<RunEvent[]> {
    return this.serialize(runId, async () => {
      const run = await this.options.store.getRun(runId);
      if (
        isTerminal(run.status) &&
        !events.every((e) => ['tool.completed', 'tool.failed', 'artifact.created', 'model.failed', 'run.stopped'].includes(e.type))
      )
        return [];
      if (patch.status && patch.status !== run.status) assertTransition(run.status, patch.status);
      const committed = await this.options.store.commit(
        runId,
        run.version,
        this.sanitize({ ...patch, updatedAt: new Date().toISOString() }),
        this.sanitize(
          events.map((e) => ({ ...e, correlationId: e.correlationId ?? (e.payload as { toolCallId?: string })?.toolCallId ?? runId })),
        ),
        command,
        decision,
      );

      if (patch.status && run.status !== patch.status) {
        try {
          this.onStatus?.(runId, patch.status);
        } catch {
          /* Notification failures cannot roll back a commit. */
        }
      }
      return committed;
    });
  }

  private async serialize<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(runId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    this.locks.set(runId, result);
    try {
      return await result;
    } finally {
      if (this.locks.get(runId) === result) this.locks.delete(runId);
    }
  }

  private async serializeCommand<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.commandLocks.get(runId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    this.commandLocks.set(runId, result);
    try {
      return await result;
    } finally {
      if (this.commandLocks.get(runId) === result) this.commandLocks.delete(runId);
    }
  }
}
