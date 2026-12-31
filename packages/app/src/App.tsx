import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import {
  ArrowUp,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  CodeXml,
  FileSearch,
  FolderClosed,
  FolderOpen,
  GitFork,
  Languages,
  PanelLeft,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { HistorySidebar, modifier, type HistoryFilter } from './HistorySidebar';
import { QuickStart, ReportDialog, TaskDialog } from './TaskPanels';
import { templateTools } from '@joymind/core/library';
import type { TemplateScope, Budget, HistoryTarget, HistoryPreview, RunCommand, RunSnapshot, RunStatus } from '@joymind/core';
import type { JoymindBridge, Locale, Preferences, ProviderDefinition, ProviderId, SecretSettings, StartRunInput } from './bridge';
import { errorMessage } from './bridge';
import { I18nProvider, systemLocale, useI18n } from './i18n';
import { WorkspaceTools, type Extras } from './Library';
import { BackgroundTasks } from './Services';
import { deriveRunView, formatJson, toolOutput, writeDiff } from './run-view';
import type { ApprovalView, ToolView } from './run-view';
import { appReducer, initialAppState } from './state';
import type { RunState } from './state';
import { Clarification, PlanEditor, ProjectFiles, ReviewPanel, type Execution, type Reference } from './Workflow';
import { newDraft, GraphEditor, graphInput, TaskGraph } from './Supervisor';
import { SettingsDialog } from './SettingsDialog';

const MarkdownContent = lazy(() => import('./MarkdownContent').then(({ MarkdownContent }) => ({ default: MarkdownContent })));

const terminalStatuses: RunStatus[] = ['completed', 'failed', 'cancelled'];
const scriptedDefinition: ProviderDefinition = {
  id: 'scripted',
  name: 'Scripted (offline)',
  protocol: 'scripted',
  modelList: 'none',
  defaultModel: 'scripted-default',
  models: ['scripted-default'],
  customEndpoint: false,
};

function newCommandId(): string {
  return crypto.randomUUID();
}

function time(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(
    new Date(value),
  );
}

function StatusBadge({ status }: { status: RunStatus }) {
  const { t } = useI18n();
  return (
    <span className={`status status-${status}`}>
      <span aria-hidden="true" className="status-dot" />
      {t.statuses[status] ?? status}
    </span>
  );
}

function ApprovalCard({
  approval,
  disabled,
  onCommand,
}: {
  approval: ApprovalView;
  disabled: boolean;
  onCommand: (command: RunCommand) => void;
}) {
  const { t, locale } = useI18n();
  const [sameFile, setSameFile] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const args =
    typeof approval.arguments === 'object' && approval.arguments !== null ? (approval.arguments as Record<string, unknown>) : {};
  const proposedContent = approval.name === 'fs.write' && typeof args.content === 'string' ? args.content : undefined;
  const shellCommand = approval.name === 'shell.exec' && typeof args.command === 'string' ? args.command : undefined;

  return (
    <article className="approval-card" aria-label={`${t.approvals}: ${approval.name}`}>
      <div className="approval-heading">
        <div>
          <span className="eyebrow">{t.approvals}</span>
          <h3>{approval.name}</h3>
        </div>
        <span className={`risk risk-${approval.risk}`}>{t.risks[approval.risk] ?? approval.risk}</span>
      </div>
      <p className="muted">{t.approvalHint}</p>
      <p className="small">{approval.details}</p>
      {approval.merge && (
        <section className="merge-source">
          <b>{locale === 'zh-CN' ? '根目标' : 'Root goal'}</b> · {approval.merge.rootGoal}
          <p>
            {approval.merge.rootId.slice(0, 8)} → {approval.merge.taskId} · implementer
          </p>
          <p>
            {locale === 'zh-CN'
              ? '此差异来自隔离草稿，批准后才写入工作区。'
              : 'This diff is staged. Only this merge will modify the workspace.'}
          </p>
        </section>
      )}
      {approval.name === 'fs.write' && !approval.merge && (
        <label>
          <input type="checkbox" checked={sameFile} onChange={(e) => setSameFile(e.target.checked)} />
          {locale === 'en-US' ? 'Allow this file for 5 minutes in this run' : '本任务内 5 分钟允许写入同一文件'}
        </label>
      )}
      {shellCommand !== undefined && (
        <div className="code-block">
          <span className="code-label">{t.command}</span>
          <pre>{shellCommand}</pre>
        </div>
      )}
      {approval.diff !== undefined ? (
        <div className="code-block diff">
          <span className="code-label">{t.diff}</span>
          <pre>{approval.diff}</pre>
        </div>
      ) : (
        proposedContent !== undefined && (
          <div className="code-block write-preview">
            <span className="code-label">{t.writePreview}</span>
            <pre>{proposedContent}</pre>
          </div>
        )
      )}
      <details className="arguments" open={proposedContent === undefined && shellCommand === undefined}>
        <summary>{t.arguments}</summary>
        <pre>{formatJson(approval.arguments)}</pre>
      </details>
      {rejecting && (
        <label className="reject-reason">
          {t.rejectReason}
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} autoFocus />
        </label>
      )}
      <div className="approval-actions">
        {!rejecting ? (
          <>
            <button type="button" className="button secondary" disabled={disabled} onClick={() => setRejecting(true)}>
              {t.reject}
            </button>
            <button
              type="button"
              className="button danger"
              disabled={disabled}
              onClick={() => onCommand({ commandId: newCommandId(), type: 'approve', approvalId: approval.id, sameFile })}
            >
              {approval.merge ? (locale === 'zh-CN' ? '批准合并' : 'Approve merge') : t.approve}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button ghost" disabled={disabled} onClick={() => setRejecting(false)}>
              {t.back}
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={disabled}
              onClick={() =>
                onCommand({
                  commandId: newCommandId(),
                  type: 'reject',
                  approvalId: approval.id,
                  ...(reason.trim() ? { reason: reason.trim() } : {}),
                })
              }
            >
              {t.rejecting}
            </button>
          </>
        )}
      </div>
    </article>
  );
}

function ArtifactButton({ id }: { id: string }) {
  const { locale } = useI18n();
  const [value, setValue] = useState('');
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !value)
          void window.joymind
            ?.output(id)
            .then(({ artifact, text }) =>
              setValue([artifact.kind, artifact.runId, artifact.size + ' B', artifact.checksum, text].join('\n')),
            )
            .catch((error: unknown) => setValue(errorMessage(error)));
      }}
    >
      <summary>
        {locale === 'zh-CN' ? '查看产物' : 'View artifact'} · {id.slice(0, 8)}
      </summary>
      <pre>{value}</pre>
    </details>
  );
}

function ToolTimelineItem({ tool, detailed }: { tool: ToolView; detailed: boolean }) {
  const { t } = useI18n();
  const output = toolOutput(tool.result);
  const diff = writeDiff(tool.result);
  const duration = tool.result?.metadata.durationMs;
  return (
    <li className="tool-item">
      <div className="tool-marker" aria-hidden="true" />
      <div className="tool-content">
        <div className="tool-title">
          <strong>{tool.name}</strong>
          <span className={`tool-status tool-${tool.status}`}>{t.toolStatuses[tool.status] ?? tool.status}</span>
          {duration !== undefined && <span className="muted small">{duration} ms</span>}
        </div>
        {detailed && (
          <details className="tool-arguments">
            <summary>{t.arguments}</summary>
            <pre>{formatJson(tool.arguments)}</pre>
          </details>
        )}
        {detailed && diff && (
          <div className="code-block diff">
            <span className="code-label">{t.diff}</span>
            <pre>{diff}</pre>
          </div>
        )}
        {tool.stdout && <pre className="stream-output">stdout · {tool.stdout}</pre>}
        {tool.stderr && <pre className="stream-output error-text">stderr · {tool.stderr}</pre>}
        {tool.result?.error && <p className="error-text">{tool.result.error.message}</p>}
        {tool.result?.metadata.exitCode != null && <code>exit {tool.result.metadata.exitCode}</code>}
        {tool.result?.metadata.truncated && (
          <p>
            {t.truncated} · −{tool.result.metadata.discardedBytes ?? 0} B
          </p>
        )}
        {tool.result?.content.map((item) =>
          item.type === 'artifact' ? <ArtifactButton key={item.artifactId} id={item.artifactId} /> : null,
        )}
        {detailed && output && (
          <details className="tool-output">
            <summary>
              {t.output}
              {tool.result?.metadata.truncated ? ` (${t.truncated})` : ''}
            </summary>
            <pre>{output}</pre>
          </details>
        )}
      </div>
    </li>
  );
}

function RunDetails({
  run,
  busy,
  cancelling,
  preferences,
  onCommand,
  onOpenLink,
}: {
  run: RunState | undefined;
  busy: boolean;
  cancelling: boolean;
  preferences: Preferences;
  onCommand: (command: RunCommand) => void;
  onOpenLink: (url: string) => void;
}) {
  const { locale, t } = useI18n();
  const snapshot = run?.snapshot;
  const view = useMemo(() => deriveRunView(run?.events ?? []), [run?.events]);
  const pendingApprovals =
    snapshot?.status !== 'waiting_for_approval' ? [] : view.approvals.filter((approval) => approval.decision === 'pending');
  if (!snapshot) return run?.error ? <p className="error-text">{run.error}</p> : null;

  return (
    <section className="run-details" aria-live="polite" data-run-id={snapshot.id}>
      <header className="run-header">
        <div className="run-heading">
          <div className="run-meta">
            <StatusBadge status={snapshot.status} />
            <span className={`permission-badge permission-${snapshot.permissionMode}`}>
              {t.permissionModes[snapshot.permissionMode]}
            </span>
            <span>{time(snapshot.createdAt, locale)}</span>
            <code>{snapshot.id.slice(0, 8)}</code>
          </div>
          <h2>{snapshot.goal}</h2>
        </div>
        <div className="run-controls">
          {snapshot.mode === 'single' && ['running', 'waiting_for_approval', 'waiting_for_input'].includes(snapshot.status) && (
            <button
              className="button secondary"
              type="button"
              disabled={busy}
              onClick={() => onCommand({ commandId: newCommandId(), type: 'pause' })}
            >
              {t.pause}
            </button>
          )}
          {snapshot.mode === 'single' && ['paused', 'interrupted'].includes(snapshot.status) && (
            <button
              className="button primary"
              type="button"
              disabled={busy}
              onClick={() => onCommand({ commandId: newCommandId(), type: 'resume' })}
            >
              {t.resume}
            </button>
          )}
          {snapshot.mode === 'single' && !terminalStatuses.includes(snapshot.status) && (
            <button
              className="button ghost danger-text"
              type="button"
              disabled={busy}
              aria-live="polite"
              onClick={() => onCommand({ commandId: newCommandId(), type: 'cancel', reason: t.cancelReason })}
            >
              {cancelling ? t.cancelling : t.cancel}
            </button>
          )}
        </div>
      </header>
      {snapshot.status === 'interrupted' && <div className="notice">{t.interruptedHint}</div>}
      {(snapshot.error || run?.error) && (
        <div className="error-banner" role="alert">
          <strong>{snapshot.error?.code ?? 'error'}</strong>
          <span>{snapshot.error?.message ?? run?.error}</span>
        </div>
      )}
      {!terminalStatuses.includes(snapshot.status) &&
        run?.events.some((e) => e.type === 'approval.approved' && (e.payload as { sameFile?: boolean }).sameFile) && (
          <button
            className="button secondary"
            type="button"
            onClick={() => onCommand({ type: 'revoke', commandId: newCommandId() })}
          >
            {locale === 'zh-CN' ? '撤销文件授权' : 'Revoke file grants'}
          </button>
        )}
      {pendingApprovals.length > 0 && (
        <div className="approval-stack">
          {pendingApprovals.map((approval) => (
            <ApprovalCard key={approval.id} approval={approval} disabled={busy} onCommand={onCommand} />
          ))}
        </div>
      )}
      <div className={`execution-grid ${preferences.showToolTimeline ? '' : 'without-tools'}`}>
        <section className="conversation panel">
          <div className="section-heading">
            <h3>{t.conversation}</h3>
            <span className="muted small">
              {snapshot.usage.steps} {t.steps} ·{' '}
              {snapshot.usage.usageUnknown
                ? locale === 'zh-CN'
                  ? '未知'
                  : 'Unknown'
                : snapshot.usage.inputTokens + snapshot.usage.outputTokens}{' '}
              {t.tokens} · {snapshot.usage.estimatedCostUsd ?? (locale === 'zh-CN' ? '未计价' : 'Unpriced')}
            </span>
          </div>
          <div className="messages">
            {view.messages.map((message) => (
              <article key={message.id} className={`message message-${message.role}`}>
                <div className="message-role">{message.role === 'user' ? t.user : t.assistant}</div>
                <div className="message-body">
                  {message.role === 'assistant' && message.content ? (
                    <Suspense fallback={message.content}>
                      <MarkdownContent source={message.content} onOpenLink={onOpenLink} />
                    </Suspense>
                  ) : (
                    message.content ||
                    (!message.completed ? (
                      <span className="typing">
                        {t.generating}
                        <span>…</span>
                      </span>
                    ) : null)
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
        {preferences.showToolTimeline && (
          <aside className="tools-panel panel">
            <div className="section-heading">
              <h3>{t.tools}</h3>
              <span className="count">{view.tools.length}</span>
            </div>
            {view.tools.length === 0 ? (
              <p className="muted empty-tools">{t.noTools}</p>
            ) : (
              <ol className="tool-timeline">
                {view.tools.map((tool) => (
                  <ToolTimelineItem key={tool.id} tool={tool} detailed={preferences.runDetail === 'detailed'} />
                ))}
              </ol>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}

function WorkspaceApp({ bridge }: { bridge: JoymindBridge }) {
  const { locale, t, setLocale } = useI18n();
  const [state, dispatch] = useReducer(appReducer, initialAppState);
  const [catalog, setCatalog] = useState<ProviderDefinition[]>([scriptedDefinition]);
  const zh = locale === 'zh-CN';
  const [reconnect, setReconnect] = useState(0);
  const [agent, setAgent] = useState<'coding-assistant' | 'reviewer' | 'planner'>('coding-assistant');
  const [applied, setApplied] = useState<TemplateScope & { originalGoal: string; root: string }>();
  const [extras, setExtras] = useState<Extras>({});
  const custom = !!(extras.extensionProvider || extras.pack);
  const [libraryEpoch, refreshLibrary] = useState(0);
  const [budget, setBudget] = useState<Budget>({
    maxSteps: 40,
    maxToolCalls: 60,
    maxTokens: 200000,
    maxWallTimeSeconds: 1800,
    maxNoProgressSteps: 8,
  });
  const [navigation, setNavigation] = useState<Awaited<ReturnType<JoymindBridge['navigation']>>>({
    sessions: [],
    workspaces: [],
  });
  const [sessionId, setSessionId] = useState('');
  const [folder, setFolder] = useState('');
  const [deletion, setDeletion] = useState<{ target: HistoryTarget; preview: HistoryPreview }>();
  const [report, setReport] = useState<string>();
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const showSidebar = useCallback(() => setSidebarHidden(false), []);
  const [filter, setFilter] = useState<HistoryFilter>({ query: '', status: '' });
  const [revision, refreshHistory] = useReducer((n: number) => n + 1, 0);
  const historyRequest = useRef(0);
  const mainRef = useRef<HTMLElement>(null);
  const [delegated, setDelegated] = useState(false);
  const [preferences, setPreferences] = useState<Preferences>({
    locale,
    workspacePath: '',
    provider: 'scripted',
    models: {},
    baseUrls: {},
    modelListBaseUrls: {},
    permissionMode: 'ask',
    runDetail: 'detailed',
    showToolTimeline: true,
  });
  const [form, setForm] = useState<StartRunInput>({
    workspacePath: '',
    goal: '',
    provider: 'scripted',
    model: scriptedDefinition.defaultModel,
    permissionMode: 'ask',
  });
  const [reference, setReference] = useState<Reference>();
  const [referenceVersion, setReferenceVersion] = useState(0);
  const local = form.provider === 'ollama';
  const [detected, setDetected] = useState('');
  const [multi, setMulti] = useState(false);
  const [draft, setDraft] = useState(newDraft);
  const supervised = multi && !local && !custom && !sessionId;
  const planning = !supervised && !local && !custom && agent === 'planner';
  const reviewing = !supervised && (agent === 'reviewer' || local || custom);
  const lockedPermissions = supervised || planning || reviewing;
  const permission = lockedPermissions ? 'ask' : form.permissionMode;
  const confirmWrites = permission === 'autonomous';
  useEffect(() => {
    setReference(undefined);
    setDraft(newDraft());
  }, [form.workspacePath]);
  useEffect(() => {
    if (applied && (applied.root !== form.workspacePath || sessionId)) {
      setApplied(undefined);
      setForm((f) => ({ ...f, goal: '', permissionMode: 'ask' }));
    }
  }, [form.workspacePath, sessionId, applied]);
  useEffect(() => {
    if (sessionId || local || custom) setMulti(false);
  }, [sessionId, local, custom]);
  useEffect(() => {
    setExtras({});
    setDelegated(false);
  }, [form.workspacePath, sessionId]);
  const [startingGoal, setStartingGoal] = useState('');
  const starting = startingGoal.length > 0;
  const [selecting, setSelecting] = useState(false);
  const [pendingCommand, setPendingCommand] = useState<{ runId: string; type: RunCommand['type'] }>();
  const [globalError, setGlobalError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [settings, setSettings] = useState<SecretSettings>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const initialLocale = useRef(locale);
  const currentLocale = useRef(locale);
  const goalInputRef = useRef<HTMLTextAreaElement>(null);
  currentLocale.current = locale;
  const selectedRun = state.selectedRunId ? state.runs[state.selectedRunId] : undefined;
  const visibleRoot =
    (selectedRun?.snapshot && navigation.workspaces.find((w) => w.id === selectedRun.snapshot?.workspaceId)?.rootPath) ||
    form.workspacePath;
  const sidebarLabel = sidebarHidden ? t.showSidebar : t.collapseSidebar;
  const selectedStatus = selectedRun?.snapshot?.status;
  const lastSelection = useRef({ id: state.selectedRunId, status: selectedStatus });
  useEffect(() => {
    const previous = lastSelection.current;
    lastSelection.current = { id: state.selectedRunId, status: selectedStatus };
    // Opening an item on a later page must not reset the filtered list.
    if (filter.status && previous.id === state.selectedRunId && previous.status !== selectedStatus
      && (filter.status === previous.status || filter.status === selectedStatus)) {
      refreshHistory();
    }
  }, [state.selectedRunId, selectedStatus, filter.status]);
  const definition = catalog.find((provider) => provider.id === form.provider) ?? scriptedDefinition;
  const credentialStatus =
    form.provider === 'scripted' ? undefined : settings?.providers.find((provider) => provider.provider === form.provider);
  const responsesOnly =
    definition.protocol === 'openai-compatible' && /^gpt-(?:6\.1-sol|6-astra)(?:-|$)/i.test(form.model.trim());
  const needsConfiguration = local
    ? !detected || detected !== form.model
    : form.provider !== 'scripted' &&
      ((!credentialStatus?.configured && form.provider !== 'openai-compatible') ||
        (form.provider === 'openai-compatible' && !preferences.baseUrls['openai-compatible']));

  const loadHistory = useCallback(
    async (offset = 0) => {
      const request = ++historyRequest.current;
      setHistoryLoading(true);
      try {
        const page = await bridge.listRuns({
          limit: 20,
          offset,
          ...(folder ? { workspaceId: folder } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(filter.query ? { query: filter.query } : {}),
          ...(filter.status ? { status: filter.status } : {}),
        });
        if (request !== historyRequest.current) return;
        dispatch({ type: 'history', runs: page.runs, hasMore: page.hasMore, append: offset > 0 });
      } catch (cause) {
        if (request === historyRequest.current) setGlobalError(errorMessage(cause, t.operationFailed));
      } finally {
        if (request === historyRequest.current) setHistoryLoading(false);
      }
    },
    [bridge, folder, sessionId, filter, t.operationFailed],
  );

  useEffect(() => {
    void loadHistory();
    return () => {
      historyRequest.current++;
    };
  }, [loadHistory, revision]);

  useEffect(() => {
    let active = true;
    void bridge
      .navigation()
      .then((nav) => {
        if (active) setNavigation(nav);
      })
      .catch((cause) => {
        if (active) setGlobalError(errorMessage(cause, t.operationFailed));
      });
    return () => {
      active = false;
    };
  }, [bridge, revision, t.operationFailed]);

  useEffect(() => {
    void bridge
      .getCatalog()
      .then(setCatalog)
      .catch((cause: unknown) => setGlobalError(errorMessage(cause, t.operationFailed)));
    void bridge.secrets
      .getSettings()
      .then(setSettings)
      .catch((cause: unknown) => setGlobalError(errorMessage(cause, t.operationFailed)));
    void bridge.preferences
      .get()
      .then((saved) => {
        if (saved.provider === 'ollama') setAgent('reviewer');
        setPreferences(currentLocale.current === initialLocale.current ? saved : { ...saved, locale: currentLocale.current });
        if (currentLocale.current === initialLocale.current) setLocale(saved.locale);
        setForm((previous) => ({
          ...previous,
          workspacePath: saved.workspacePath,
          provider: saved.provider,
          model: saved.models[saved.provider] ?? scriptedDefinition.defaultModel,
          permissionMode: saved.permissionMode,
        }));
        void bridge
          .getCatalog()
          .then((providers) => {
            const provider = providers.find((item) => item.id === saved.provider);
            if (provider && !saved.models[saved.provider]) setForm((previous) => ({ ...previous, model: provider.defaultModel }));
          })
          .catch(() => undefined);
      })
      .catch((cause: unknown) => setGlobalError(errorMessage(cause, t.operationFailed)));
  }, [bridge]);

  useEffect(() => {
    setPreferences((previous) => ({ ...previous, locale }));
  }, [locale]);

  useEffect(() => {
    if (!state.selectedRunId) return;
    const runId = state.selectedRunId;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      const tail = await bridge.tail(runId);
      const snapshot = await bridge.getRun(runId);
      if (!active) return;
      dispatch({ type: 'snapshot', snapshot });
      dispatch({ type: 'events', events: tail, historical: true });
      unsubscribe = bridge.subscribe(
        runId,
        tail.at(-1)?.seq ?? 0,
        (events) => {
          if (!active) return;
          dispatch({ type: 'events', events });
          if (events.some((e) => ['run.completed', 'run.failed', 'run.cancelled', 'run.interrupted'].includes(e.type))) {
            refreshHistory();
            void bridge
              .getRun(runId)
              .then((next) => {
                if (active) dispatch({ type: 'snapshot', snapshot: next });
              })
              .catch(() => undefined);
          }
        },
        (error) => {
          if (active) dispatch({ type: 'runError', runId, message: error.message });
        },
      );
    })().catch((cause: unknown) => {
      if (active) dispatch({ type: 'runError', runId, message: errorMessage(cause, t.operationFailed) });
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [bridge, refreshHistory, reconnect, state.selectedRunId, t.operationFailed]);

  function applyPreferences(next: Preferences) {
    setDelegated(false);
    if (next.provider === 'ollama') {
      setAgent('reviewer');
      setDetected(next.models.ollama ?? '');
    }
    setPreferences(next);
    setLocale(next.locale);
    const provider = catalog.find((item) => item.id === next.provider);
    setForm((previous) => ({
      ...previous,
      workspacePath: next.workspacePath,
      provider: next.provider,
      model: next.models[next.provider] ?? provider?.defaultModel ?? previous.model,
      permissionMode: next.permissionMode,
    }));
  }

  const selectWorkspace = useCallback(async () => {
    setSelecting(true);
    setGlobalError('');
    try {
      const result = await bridge.selectWorkspace();
      if (!result.path) return;
      setForm((previous) => ({ ...previous, workspacePath: result.path as string }));
      const next = { ...preferences, workspacePath: result.path };
      setPreferences(next);
      await bridge.preferences.save(next);
    } catch (cause) {
      setGlobalError(errorMessage(cause, t.operationFailed));
    } finally {
      setSelecting(false);
    }
  }, [bridge, preferences, t.operationFailed]);

  const focusGoal = useCallback(() => {
    requestAnimationFrame(() => {
      goalInputRef.current?.focus({ preventScroll: true });
      goalInputRef.current?.closest('.task-editor')?.scrollIntoView({ block: 'start' });
    });
  }, []);

  const newSession = useCallback(() => {
    setSessionId('');
    setDelegated(false);
    setReport(undefined);
    setDeletion(undefined);
    setGlobalError('');
    setApplied(undefined);
    setReference(undefined);
    setReferenceVersion((n) => n + 1);
    setExtras({});
    refreshLibrary((n) => n + 1);
    setMulti(false);
    setDraft(newDraft());
    dispatch({ type: 'select', runId: '' });
    setForm((previous) => ({ ...previous, goal: '' }));
    focusGoal();
  }, [focusGoal]);

  useEffect(
    () =>
      bridge.onMenuAction((action) => {
        if (action.action === 'set-locale') setLocale(action.locale);
        if (action.action === 'open-settings') setSettingsOpen(true);
        if (action.action === 'select-workspace') void selectWorkspace();
        if (action.action === 'new-task') newSession();
      }),
    [bridge, selectWorkspace, setLocale, newSession],
  );

  function chooseSession(id: string) {
    setSessionId(id);
    setDelegated(false);
    setReport(undefined);
    setDeletion(undefined);
    const workspaceId = navigation.sessions.find((s) => s.id === id)?.workspaceId;
    const workspace = navigation.workspaces.find((w) => w.id === workspaceId);
    if (workspace) {
      setFolder(workspace.id);
      setForm((f) => ({ ...f, workspacePath: workspace.rootPath }));
    }
    dispatch({ type: 'select', runId: '' });
    if (id) focusGoal();
  }

  async function previewDelete(target: HistoryTarget) {
    try {
      setDeletion({ target, preview: await bridge.historyPreview(target) });
    } catch (error) {
      setGlobalError(errorMessage(error));
    }
  }

  async function deleteHistory() {
    if (!deletion) return;
    try {
      const { runs } = await bridge.historyDelete(deletion.target, deletion.preview.revision);
      dispatch({ type: 'forget', ids: runs });
      setReport(undefined);
      if (deletion.target.kind === 'session') chooseSession('');
      refreshHistory();
    } catch (error) {
      setGlobalError(errorMessage(error));
    } finally {
      setDeletion(undefined);
    }
  }

  async function startRun(event?: FormEvent, execution?: Execution) {
    event?.preventDefault();
    const goal = execution?.text ?? form.goal.trim();
    const scope =
      applied && !execution
        ? {
            tools: applied.tools,
            criteria: applied.criteria,
            ...(goal === applied.originalGoal && applied.pattern ? { pattern: applied.pattern } : {}),
          }
        : undefined;
    const root = execution
      ? navigation.workspaces.find((w) => w.id === selectedRun?.snapshot?.workspaceId)?.rootPath
      : form.workspacePath.trim();
    if (!root) {
      setGlobalError(t.workflow.chooseRoot);
      return;
    }
    if ((local || custom) && execution) {
      setGlobalError(zh ? '本地模型仅支持只读审查' : 'Local models are read-only');
      return;
    }
    if (starting || responsesOnly || !goal || !form.model.trim() || (!execution && !supervised && reference === null)) return;
    if (needsConfiguration) {
      setGlobalError(t.setupHint);
      setSettingsOpen(true);
      return;
    }
    if (!execution && confirmWrites && !delegated) return;
    setDelegated(false);
    setStartingGoal(goal);
    setGlobalError('');
    try {
      const snapshot =
        supervised && !execution
          ? await bridge.supervise({
              ...graphInput(draft, budget),
              budget,
              workspacePath: root,
              goal,
              model: { provider: form.provider, model: form.model.trim() },
            })
          : await bridge.startRun({
              ...form,
              ...(!execution ? extras : {}),
              ...(scope ? { templateScope: scope } : {}),
              agent: execution ? 'coding-assistant' : custom ? 'reviewer' : agent,
              budget,
              permissionMode: execution ? 'ask' : permission,
              delegated: !execution && confirmWrites && delegated,
              ...(execution
                ? {
                    sessionId: execution.session,
                    plan: { id: execution.id, scope: execution.scope, criteria: execution.criteria },
                  }
                : { ...(sessionId ? { sessionId } : {}), ...(reference ? { reference } : {}) }),
              workspacePath: root,
              goal,
              model: form.model.trim(),
            });
      dispatch({ type: 'snapshot', snapshot });
      if (folder && folder !== snapshot.workspaceId) setFolder(snapshot.workspaceId);
      dispatch({ type: 'select', runId: snapshot.id });
      if (!execution) {
        if (supervised) {
          setMulti(false);
          setDraft(newDraft());
        }
        setExtras({});
        refreshLibrary((v) => v + 1);
        setApplied(undefined);
        setForm((previous) => (previous.goal === form.goal ? { ...previous, goal: '' } : previous));
        if (reference) {
          setReference(undefined);
          setReferenceVersion((n) => n + 1);
        }
      } else {
        setAgent('coding-assistant');
        setSessionId(execution.session);
        setForm((f) => ({ ...f, workspacePath: root, permissionMode: 'ask' }));
      }
      refreshHistory();
    } catch (cause) {
      setGlobalError(errorMessage(cause, t.operationFailed));
    } finally {
      setStartingGoal('');
    }
  }

  function goalKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function sendCommand(command: RunCommand, runId = state.selectedRunId) {
    if (!runId || pendingCommand) return;
    setPendingCommand({ runId, type: command.type });
    try {
      const snapshot = await bridge.command(runId, command);
      if (command.type === 'resume') setReconnect((v) => v + 1);
      dispatch({ type: 'snapshot', snapshot });
      setGlobalError('');
    } catch (cause) {
      setGlobalError(errorMessage(cause, t.operationFailed));
      try {
        dispatch({ type: 'snapshot', snapshot: await bridge.getRun(runId) });
      } catch {
        /* The next selection retries the stream. */
      }
    } finally {
      setPendingCommand(undefined);
    }
  }

  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [state.selectedRunId, starting]);

  function selectRun(run: RunSnapshot) {
    mainRef.current?.scrollTo(0, 0);
    setDelegated(false);
    setReport(undefined);
    setDeletion(undefined);
    dispatch({ type: 'snapshot', snapshot: run });
    dispatch({ type: 'select', runId: run.id });
  }

  const openBackground = useCallback((run: RunSnapshot) => {
    setSettingsOpen(false);
    setDelegated(false);
    setReport(undefined);
    setDeletion(undefined);
    dispatch({ type: 'snapshot', snapshot: run });
    dispatch({ type: 'select', runId: run.id });
    mainRef.current?.scrollTo(0, 0);
  }, []);

  function chooseProvider(provider: ProviderId) {
    setDelegated(false);
    if (provider === 'ollama') {
      setAgent('reviewer');
      setSettingsOpen(true);
    }
    const next = catalog.find((item) => item.id === provider);
    setForm((previous) => ({
      ...previous,
      provider,
      permissionMode: provider === 'ollama' ? 'ask' : previous.permissionMode,
      model: preferences.models[provider] ?? next?.defaultModel ?? '',
    }));
    setPreferences((previous) => ({ ...previous, provider }));
  }

  function changeMode(mode: typeof agent | 'supervisor') {
    setDelegated(false);
    setMulti(mode === 'supervisor');
    setAgent(mode === 'supervisor' ? 'coding-assistant' : mode);
  }

  return (
    <div className={`app-shell${sidebarHidden ? ' sidebar-hidden' : ''}`}>
      <HistorySidebar
        hidden={sidebarHidden}
        show={showSidebar}
        navigation={navigation}
        folder={folder}
        session={sessionId}
        selectFolder={(id) => {
          setFolder(id);
          chooseSession('');
          const ws = navigation.workspaces.find((w) => w.id === id);
          if (ws) setForm((f) => ({ ...f, workspacePath: ws.rootPath }));
        }}
        selectSession={chooseSession}
        deleteSession={() => void previewDelete({ kind: 'session', id: sessionId })}
        newSession={newSession}
        filter={filter}
        setFilter={setFilter}
        loading={historyLoading}
        runs={state.history}
        hasMore={state.historyHasMore}
        selected={state.selectedRunId}
        openRun={selectRun}
        refresh={(append) => (append ? void loadHistory(state.history.length) : refreshHistory())}
        stats={() => setReport('')}
        settings={() => setSettingsOpen(true)}
      />
      <header className="app-topbar">
        <div className="breadcrumb">
          <button
            className="icon-button"
            aria-label={sidebarLabel}
            title={sidebarLabel}
            aria-expanded={!sidebarHidden}
            aria-controls="history-sidebar"
            onClick={() => setSidebarHidden(!sidebarHidden)}
          >
            <PanelLeft size={17} />
          </button>
          <span>{t.localWorkspace}</span>
          {visibleRoot && (
            <>
              <ChevronRight size={13} />
              <strong title={visibleRoot}>{visibleRoot.split(/[\\/]/).filter(Boolean).at(-1) || visibleRoot}</strong>
            </>
          )}
        </div>
        <div className="top-actions">
          <BackgroundTasks bridge={bridge} openRun={openBackground} />
          <label className="top-language">
            <Languages size={16} />
            <select aria-label={t.language} value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
              <option value="zh-CN">中文</option>
              <option value="en-US">English</option>
            </select>
          </label>
          <button
            type="button"
            className="icon-button"
            aria-label={t.settings}
            title={t.settings}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>
      <main className="main-content" ref={mainRef}>
        <div className="workspace-content">
          {globalError && (
            <div className="global-error" role="alert">
              <span>{globalError}</span>
              <button type="button" aria-label={t.closeError} onClick={() => setGlobalError('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {deletion && (
            <TaskDialog
              alert
              title={deletion.target.kind === 'session' ? t.deleteSession : zh ? '删除任务记录' : 'Delete run'}
              close={() => setDeletion(undefined)}
            >
              <strong>
                {zh
                  ? '将删除以下历史和产物，工作文件及已执行操作不受影响。'
                  : 'Delete this history and its artifacts? Workspace files and prior actions are unaffected.'}
              </strong>
              <pre className="deletion-preview">
                {[...deletion.preview.runs, ...deletion.preview.artifacts.map((a) => a.id + ' · ' + a.size + ' B')].join('\n')}
              </pre>
              <p>
                {deletion.preview.runs.length} Run · {deletion.preview.artifacts.length} Artifact · {deletion.preview.bytes} B ·{' '}
                {zh ? '记录内容' : 'Record payloads'} {deletion.preview.recordBytes} B
              </p>
              <button type="button" className="button secondary" onClick={() => setDeletion(undefined)}>
                {t.cancel}
              </button>
              <button type="button" className="button danger" onClick={() => void deleteHistory()}>
                {zh ? '确认删除' : 'Confirm deletion'}
              </button>
            </TaskDialog>
          )}
          {!starting && selectedRun?.snapshot && (
            <div className="history-actions">
              {selectedRun.snapshot.mode === 'single' && (
                <button className="button secondary" onClick={() => chooseSession(selectedRun.snapshot!.sessionId)}>
                  {zh ? '继续此会话' : 'Continue session'}
                </button>
              )}
              <button className="button ghost" onClick={() => setReport(selectedRun.snapshot!.id)}>
                <ChartNoAxesColumn size={15} />
                {t.runStats}
              </button>
              <button
                className="button ghost danger-text"
                onClick={() =>
                  void previewDelete(
                    selectedRun.snapshot!.mode === 'single'
                      ? { kind: 'run', id: selectedRun.snapshot!.id }
                      : { kind: 'session', id: selectedRun.snapshot!.sessionId },
                  )
                }
              >
                <Trash2 size={14} />
                {selectedRun.snapshot.mode === 'single'
                  ? zh
                    ? '删除任务记录'
                    : 'Delete run'
                  : zh
                    ? '删除整张任务图'
                    : 'Delete entire graph'}
              </button>
              {(selectedRun.events[0]?.seq ?? 0) > 1 && (
                <button
                  className="button secondary"
                  onClick={() =>
                    void bridge
                      .tail(selectedRun.snapshot!.id, selectedRun.events[0]?.seq)
                      .then((events) => dispatch({ type: 'events', events, historical: true }))
                      .catch((e: unknown) => setGlobalError(errorMessage(e)))
                  }
                >
                  {zh ? '加载更早事件' : 'Earlier events'}
                </button>
              )}
            </div>
          )}
          {!starting && selectedRun?.snapshot && selectedRun.snapshot.mode !== 'single' && (
            <TaskGraph
              key={'graph:' + selectedRun.snapshot.id}
              bridge={bridge}
              selected={selectedRun.snapshot}
              select={selectRun}
              busy={!!pendingCommand}
              artifact={(id) => <ArtifactButton id={id} />}
              control={(type) => void sendCommand({ type, commandId: newCommandId() }, selectedRun.snapshot!.rootRunId)}
            />
          )}
          {!starting && selectedRun?.snapshot && (
            <RunWorkflow
              key={selectedRun.snapshot.id}
              run={selectedRun}
              bridge={bridge}
              zh={zh}
              busy={!!pendingCommand}
              submit={(execution) => void startRun(undefined, execution)}
              command={(cmd) => void sendCommand(cmd)}
            />
          )}
          {starting ? (
            <section className="run-details" role="status" aria-busy="true">
              <header className="run-header">
                <div className="run-heading">
                  <div className="run-meta">{t.starting}</div>
                  <h2>{startingGoal}</h2>
                </div>
              </header>
            </section>
          ) : (
            <RunDetails
              run={selectedRun}
              busy={!!pendingCommand}
              cancelling={pendingCommand?.type === 'cancel' && pendingCommand.runId === state.selectedRunId}
              preferences={preferences}
              onOpenLink={(url) => {
                void bridge.openExternal(url).catch((cause: unknown) => setGlobalError(errorMessage(cause, t.operationFailed)));
              }}
              onCommand={(command) => void sendCommand(command)}
            />
          )}
          <section className="task-editor">
            <div className="composer-title">
              <h2>{sessionId ? (zh ? '继续会话' : 'Continue session') : t.newRun}</h2>
              <div className="task-modes" role="group" aria-label={zh ? '任务模式' : 'Task mode'}>
                <button
                  type="button"
                  disabled={local || custom}
                  aria-pressed={!supervised && !reviewing && !planning}
                  onClick={() => changeMode('coding-assistant')}
                >
                  <CodeXml size={16} />
                  {t.coding}
                </button>
                <button type="button" aria-pressed={reviewing} disabled={local || custom} onClick={() => changeMode('reviewer')}>
                  <FileSearch size={15} />
                  {t.reviewer}
                </button>
                <button
                  type="button"
                  disabled={local || custom}
                  aria-pressed={planning}
                  onClick={() => changeMode('planner')}
                >
                  <ClipboardList size={15} />
                  {t.workflow.planOnly}
                </button>
                <button
                  type="button"
                  disabled={local || custom || !!sessionId || !!applied}
                  aria-pressed={supervised}
                  onClick={() => changeMode('supervisor')}
                >
                  <GitFork size={15} />
                  Super Agent
                </button>
              </div>
            </div>
            <form className="composer" onSubmit={(event) => void startRun(event)}>
              {sessionId && (
                <div className="current-session">
                  <span>
                    {navigation.sessions.find((item) => item.id === sessionId)?.title} · {sessionId.slice(0, 8)}
                  </span>
                  <button type="button" className="button ghost small-button" onClick={() => chooseSession('')}>
                    {zh ? '退出会话' : 'Leave session'}
                  </button>
                </div>
              )}
              <div className="goal-field">
                <label htmlFor="task-goal">{zh ? '任务目标' : t.goal}</label>
                <span className="goal-count">{form.goal.length.toLocaleString(locale)} / 20,000</span>
              </div>
              <div className="prompt-box">
                <textarea
                  id="task-goal"
                  ref={goalInputRef}
                  aria-label={t.goal}
                  required
                  maxLength={20000}
                  rows={3}
                  value={form.goal}
                  placeholder={t.goalPlaceholder}
                  onKeyDown={goalKeyDown}
                  onChange={(event) => setForm((previous) => ({ ...previous, goal: event.target.value }))}
                />
                <div className="prompt-tools">
                  {!supervised && (
                    <>
                      <ProjectFiles
                        key={form.workspacePath + ':' + referenceVersion}
                        root={form.workspacePath.trim()}
                        bridge={bridge}
                        zh={zh}
                        change={setReference}
                      />
                      <WorkspaceTools
                        key={'tools:' + form.workspacePath + ':' + libraryEpoch}
                        root={form.workspacePath.trim()}
                        bridge={bridge}
                        zh={zh}
                        local={local}
                        sourceId={
                          selectedRun?.snapshot?.status === 'completed' &&
                          selectedRun.snapshot.mode === 'single' &&
                          ['coding-assistant', 'reviewer', 'planner'].includes(selectedRun.snapshot.agentDefinitionId)
                            ? selectedRun.snapshot.id
                            : undefined
                        }
                        draft={{
                          ...(applied ? { tools: applied.tools, criteria: applied.criteria } : {}),
                          goal: form.goal,
                          budget,
                          agent,
                          permissionMode: permission,
                        }}
                        extras={extras}
                        change={(next) => {
                          if (next.pack || next.extensionProvider) {
                            setAgent('reviewer');
                            setDelegated(false);
                            setForm((f) => ({
                              ...f,
                              permissionMode: 'ask',
                              ...(next.extensionProvider ? { provider: 'scripted', model: scriptedDefinition.defaultModel } : {}),
                            }));
                          }
                          setExtras(next);
                        }}
                        apply={(t, source) => {
                          setSessionId('');
                          setExtras({});
                          setReference(undefined);
                          setReferenceVersion((n) => n + 1);
                          setApplied({
                            tools: t.tools ?? templateTools(t.agent),
                            criteria: t.criteria ?? '',
                            root: form.workspacePath,
                            originalGoal: t.goal,
                            pattern: { goal: source.goal, criteria: source.criteria ?? '' },
                          });
                          setAgent(local ? 'reviewer' : t.agent);
                          setBudget(t.budget);
                          setDelegated(false);
                          setForm((f) => ({
                            ...f,
                            goal: t.goal,
                            permissionMode: local || t.agent === 'planner' ? 'ask' : t.permissionMode,
                          }));
                          focusGoal();
                        }}
                      />
                    </>
                  )}
                  <details className="run-config">
                    <summary>
                      <SlidersHorizontal size={15} />
                      {t.runOptions}
                      <ChevronDown className="fold-icon" size={13} />
                    </summary>
                    <div className="budget-fields">
                      <label>
                        Agent
                        <select
                          aria-label="Agent"
                          disabled={local || custom || supervised}
                          value={custom ? 'reviewer' : agent}
                          onChange={(e) => changeMode(e.target.value as typeof agent)}
                        >
                          <option value="coding-assistant">Coding Assistant</option>
                          <option value="planner">{t.workflow.planOnly}</option>
                          <option value="reviewer">{zh ? '只读审查员' : 'Read-only reviewer'}</option>
                        </select>
                      </label>
                      {(Object.keys(budget) as (keyof Budget)[]).map((key, i) => (
                        <label key={key}>
                          {
                            (zh
                              ? ['模型轮次', '工具次数', '总 Token', '时限（秒）', '重复上限']
                              : ['Model turns', 'Tool calls', 'Total tokens', 'Seconds', 'Repeated results'])[i]
                          }
                          <input
                            required
                            type="number"
                            min={1}
                            max={[1000, 1000, 10000000, 86400, 100][i]}
                            value={budget[key] || ''}
                            onChange={(e) => setBudget({ ...budget, [key]: Number(e.target.value) })}
                          />
                        </label>
                      ))}
                    </div>
                    <p className="small muted">
                      {[
                        form.workspacePath,
                        sessionId || (zh ? '新会话' : 'New session'),
                        form.provider,
                        form.model,
                        supervised
                          ? 'Super Agent · Ask'
                          : agent !== 'coding-assistant'
                            ? 'fs.read · fs.list · fs.search'
                            : t.permissionModes[permission],
                      ].join(' / ')}
                    </p>
                  </details>
                </div>
              </div>
              {applied && (
                <section className="template-limits">
                  <b>{zh ? '本次工具上限' : 'Tool limit'}</b> ·{' '}
                  {applied.tools
                    .filter((tool) => templateTools(local || custom ? 'reviewer' : agent).includes(tool))
                    .join(', ') || '—'}
                  {applied.criteria && (
                    <p>
                      {zh ? '验收说明' : 'Acceptance criteria'} · {applied.criteria}
                    </p>
                  )}
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => {
                      setApplied(undefined);
                      setDelegated(false);
                      setForm((f) => ({ ...f, goal: '', permissionMode: 'ask' }));
                    }}
                  >
                    {zh ? '清除模板草稿' : 'Clear template draft'}
                  </button>
                </section>
              )}
              {supervised && <GraphEditor value={draft} change={setDraft} budget={budget} />}
              <div className="composer-fields">
                <div className="workspace-field">
                  <label htmlFor="workspace-path">{zh ? '工作区路径' : t.workspace}</label>
                  <div className="workspace-input">
                    <div className="path-box">
                      <FolderClosed size={16} />
                      <input
                        id="workspace-path"
                        list="recent-workspaces"
                        title={form.workspacePath}
                        aria-label={t.workspace}
                        readOnly={!!sessionId}
                        required
                        value={form.workspacePath}
                        placeholder={t.workspacePlaceholder}
                        onChange={(event) => setForm((previous) => ({ ...previous, workspacePath: event.target.value }))}
                      />
                      <datalist id="recent-workspaces">
                        {navigation.workspaces.map((w) => (
                          <option key={w.id} value={w.rootPath} />
                        ))}
                      </datalist>
                    </div>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={selecting || !!sessionId}
                      onClick={() => void selectWorkspace()}
                    >
                      <FolderOpen size={16} />
                      {t.chooseFolder}
                    </button>
                  </div>
                </div>
                <label>
                  <span>{t.provider}</span>
                  <select
                    aria-label={t.provider}
                    disabled={custom}
                    value={form.provider}
                    onChange={(event) => chooseProvider(event.target.value as ProviderId)}
                  >
                    {catalog.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{t.model}</span>
                  <input
                    aria-label={t.model}
                    required
                    readOnly={local}
                    list="composer-models"
                    value={form.model}
                    onChange={(event) => setForm((previous) => ({ ...previous, model: event.target.value }))}
                  />
                  <datalist id="composer-models">
                    {definition.models.map((model) => (
                      <option key={model} value={model} />
                    ))}
                  </datalist>
                </label>

                <label>
                  <span>{t.permissionMode}</span>
                  <select
                    aria-label={t.permissionMode}
                    disabled={lockedPermissions}
                    value={permission}
                    onChange={(event) => {
                      setDelegated(false);
                      setForm((previous) => ({
                        ...previous,
                        permissionMode: event.target.value as Preferences['permissionMode'],
                      }));
                    }}
                  >
                    {(['ask', 'auto', 'autonomous'] as const).map((mode) => (
                      <option key={mode} value={mode}>
                        {t.permissionModes[mode]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {confirmWrites ? (
                <label className="notice autonomous-notice">
                  <input type="checkbox" checked={delegated} onChange={(e) => setDelegated(e.target.checked)} />
                  <span>{t.autonomousWarning}</span>
                </label>
              ) : (
                <div className="mode-hint">
                  <ShieldCheck size={15} />
                  {planning ? t.workflow.planModeHint : reviewing ? t.reviewHint : t.permissionHints[permission]}
                  {form.provider === 'scripted' && !lockedPermissions && ' ' + t.shellHint}
                </div>
              )}
              {needsConfiguration && (
                <div className="configuration-hint">
                  <span>
                    {local ? (zh ? '请检测并选择本机 Ollama 模型' : 'Detect and select a local Ollama model') : t.setupRequired}
                  </span>
                  <button type="button" onClick={() => chooseProvider('scripted')}>
                    {t.offlineDemo}
                  </button>
                  <button type="button" onClick={() => setSettingsOpen(true)}>
                    {t.configureModels}
                  </button>
                </div>
              )}
              {responsesOnly && (
                <p className="error-text">
                  {locale === 'zh-CN'
                    ? '该模型需要 Responses API，请改选支持 Chat Completions 的模型。'
                    : 'Responses API required. Choose a Chat Completions model.'}
                </p>
              )}
              <div className="composer-actions">
                <span className="security-note">
                  {!supervised && reference === null ? (
                    <span className="error-text">{zh ? '请先预览引用的文件' : 'Preview the project references first'}</span>
                  ) : form.provider === 'scripted' && !custom ? (
                    <>
                      <span title={t.offlineDemoHint}>{t.offlineDemo}</span>
                      <button type="button" onClick={() => setSettingsOpen(true)}>{t.configureModels}</button>
                    </>
                  ) : (
                    !reviewing && !planning && !confirmWrites && t.securityNotice
                  )}
                </span>
                <div className="submit-controls">
                  <kbd>{modifier} + Enter</kbd>
                  <button
                    className="button primary start-button"
                    type="submit"
                    disabled={
                      responsesOnly ||
                      starting ||
                      (!supervised && reference === null) ||
                      (confirmWrites && !delegated) ||
                      !form.workspacePath.trim() ||
                      !form.goal.trim() ||
                      !form.model.trim()
                    }
                  >
                    {starting
                      ? t.starting
                      : supervised
                        ? zh
                          ? '启动任务图'
                          : 'Start graph'
                        : planning
                          ? t.workflow.createPlan
                          : t.start}
                    <ArrowUp size={16} />
                  </button>
                </div>
              </div>
            </form>
          </section>
          {!starting && !selectedRun && !applied && !supervised && (
            <QuickStart
              remaining={20000 - form.goal.length - (form.goal ? 1 : 0)}
              insert={(text) => {
                setForm((f) => ({ ...f, goal: f.goal ? f.goal + '\n' + text : text }));
                focusGoal();
              }}
            />
          )}
        </div>
      </main>
      {report !== undefined && <ReportDialog bridge={bridge} runId={report} close={() => setReport(undefined)} />}
      {settingsOpen && (
        <SettingsDialog
          root={form.workspacePath.trim()}
          runId={selectedRun?.snapshot?.id}
          bridge={bridge}
          catalog={catalog}
          preferences={preferences}
          settings={settings}
          onPreferences={applyPreferences}
          onSettings={setSettings}
          onClose={() => {
            setSettingsOpen(false);
            setExtras({});
            refreshLibrary((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}

export default function App() {
  const [locale, setLocale] = useState<Locale>(systemLocale);
  const changeLocale = useCallback((next: Locale) => {
    setLocale(next);
    const bridge = window.joymind as JoymindBridge | undefined;
    if (bridge)
      void bridge.preferences
        .get()
        .then((saved) => bridge.preferences.save({ ...saved, locale: next }))
        .catch(() => undefined);
  }, []);
  const bridge = window.joymind as JoymindBridge | undefined;
  return (
    <I18nProvider locale={locale} onLocaleChange={changeLocale}>
      {bridge ? (
        <WorkspaceApp bridge={bridge} />
      ) : (
        <main className="missing-bridge">
          <MissingBridge />
        </main>
      )}
    </I18nProvider>
  );
}

function MissingBridge() {
  const { t } = useI18n();
  return (
    <>
      <div className="empty-mark">J</div>
      <h1>{t.desktopRequired}</h1>
      <p>{t.desktopRequiredHint}</p>
    </>
  );
}

function RunWorkflow({
  run,
  zh,
  bridge,
  busy,
  submit,
  command,
}: {
  run: RunState;
  zh: boolean;
  bridge: JoymindBridge;
  busy: boolean;
  submit: (execution: Execution) => void;
  command: (cmd: RunCommand) => void;
}) {
  const snapshot = run.snapshot!;
  const request = run.events.findLast((e) => e.type === 'input.requested')?.payload as
    | { requestId: string; question: string }
    | undefined;
  const result = run.events.findLast((e) => e.type === 'run.completed')?.payload as { content: string } | undefined;
  return (
    <>
      {run.events.some((e) => e.type === 'tools.invalidated') && (
        <p className="notice">
          {zh
            ? '此任务的 MCP 工具已失效。请重新确认服务和工具后新建任务。'
            : 'An MCP tool is no longer available for this run. Confirm the server and tools before starting a new task.'}
        </p>
      )}
      {snapshot.status === 'waiting_for_input' && request && (
        <Clarification
          key={request.requestId}
          zh={zh}
          question={request.question}
          busy={busy}
          submit={(answer) => command({ type: 'answer', commandId: newCommandId(), requestId: request.requestId, answer })}
        />
      )}
      {snapshot.agentDefinitionId === 'planner' && snapshot.status === 'completed' && result && (
        <PlanEditor
          zh={zh}
          proposal={result.content}
          submit={(text, scope, criteria) => submit({ id: snapshot.id, session: snapshot.sessionId, text, scope, criteria })}
        />
      )}
      {snapshot.mode !== 'supervisor' &&
        (terminalStatuses.includes(snapshot.status) ||
          (snapshot.status === 'interrupted' && snapshot.agentDefinitionId === 'implementer')) && (
          <ReviewPanel id={snapshot.id} bridge={bridge} zh={zh} />
        )}
    </>
  );
}
