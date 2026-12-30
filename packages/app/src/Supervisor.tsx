import { useEffect, useState } from 'react';
import type { Budget, RunSnapshot, SuperviseRequest } from '@joymind/core';
import { errorMessage, type JoymindBridge } from './bridge';
import { useI18n } from './i18n';

type Row = { objective: string; check: 'contains' | 'read' | 'write'; value: string; dependency: string };
export type Draft = { generate: boolean; rows: Row[]; parallel: number };
const item = (): Row => ({ objective: '', check: 'read', value: '', dependency: '' });
export const newDraft = (): Draft => ({ generate: false, rows: [item(), item()], parallel: 2 });
const code = (n: number) => 't' + (n + 1);

export function graphInput(draft: Draft, budget: Budget): Pick<SuperviseRequest, 'limits' | 'plan' | 'writePaths'> {
  const limits = { maxParallelRuns: draft.parallel };
  if (draft.generate) return { limits };
  const n = draft.rows.length;
  const share = {
    ...budget,
    maxSteps: Math.floor(budget.maxSteps / n),
    maxTokens: Math.floor(budget.maxTokens / n),
    maxToolCalls: Math.floor(budget.maxToolCalls / n),
  };
  const tasks = draft.rows.map((row, i) => {
    const path = row.value.trim();
    const deps = row.dependency ? [row.dependency] : [];
    return {
      id: code(i),
      objective: row.objective.trim(),
      title: row.objective.trim().slice(0, 90),
      ...(row.check === 'write'
        ? { writePath: path, agentDefinitionId: 'implementer' as const }
        : { agentDefinitionId: row.check === 'read' ? ('researcher' as const) : ('verifier' as const) }),
      dependsOn: deps,
      inputsFrom: deps,
      acceptanceCriteria: [row.check + ':' + path],
      budget: share,
    };
  });
  return {
    limits,
    plan: { version: 1, tasks },
    writePaths: tasks.flatMap((t) => ('writePath' in t && t.writePath ? [t.writePath] : [])),
  };
}

export function GraphEditor({ value, change, budget }: { value: Draft; change: (next: Draft) => void; budget: Budget }) {
  const zh = useI18n().locale === 'zh-CN';
  const { rows, generate } = value;
  function patch(i: number, edit: Partial<Row>) {
    change({ ...value, rows: rows.map((r, j) => (i === j ? { ...r, ...edit } : r)) });
  }
  return (
    <section className="graph-editor" aria-label={zh ? '任务编排' : 'Task plan'}>
      <div className="graph-bar">
        <label>
          {zh ? '计划来源' : 'Plan source'}
          <select value={generate ? 'model' : 'manual'} onChange={(e) => change({ ...value, generate: e.target.value === 'model' })}>
            <option value="manual">{zh ? '手动编排' : 'Manual'}</option>
            <option value="model">{zh ? '模型规划 · 只读' : 'Model · read only'}</option>
          </select>
        </label>
        <label>
          {zh ? '并发上限' : 'Parallel limit'}
          <select value={value.parallel} onChange={(e) => change({ ...value, parallel: Number(e.target.value) })}>
            <option value={1}>1</option>
            <option value={2}>2</option>
          </select>
        </label>
        {!generate && (
          <span className="muted small">
            {zh ? '每项预算' : 'Per task'} · {Math.floor(budget.maxTokens / rows.length).toLocaleString()} tokens
          </span>
        )}
      </div>
      {generate ? (
        <p className="muted small">
          {zh
            ? '模型规划一次。所有子任务只读，规划计入根预算。'
            : 'One planning call counts against the root budget. All children are read-only.'}
        </p>
      ) : (
        <>
          {rows.map((row, i) => (
            <div className="graph-edit-row" key={code(i)}>
              <b>{code(i)}</b>
              <input
                aria-label={(zh ? '任务目标 ' : 'Task objective ') + code(i)}
                required
                maxLength={2000}
                value={row.objective}
                placeholder={zh ? '子任务目标' : 'Task objective'}
                onChange={(e) => patch(i, { objective: e.target.value })}
              />
              <select
                aria-label={(zh ? '验收条件 ' : 'Check ') + code(i)}
                value={row.check}
                onChange={(e) => patch(i, { check: e.target.value as Row['check'], value: '' })}
              >
                <option value="read">{zh ? '读取文件' : 'Read file'}</option>
                <option value="contains">{zh ? '回答包含' : 'Answer contains'}</option>
                <option value="write">{zh ? '提议写入' : 'Propose edit'}</option>
              </select>
              <input
                aria-label={(zh ? '验收目标 ' : 'Target ') + code(i)}
                value={row.value}
                required
                maxLength={480}
                placeholder={row.check === 'contains' ? (zh ? '必含文本' : 'Required text') : zh ? '相对路径' : 'Relative path'}
                onChange={(e) => patch(i, { value: e.target.value })}
              />
              <select
                aria-label={(zh ? '依赖及输入 ' : 'Input from ') + code(i)}
                value={row.dependency}
                disabled={!i}
                onChange={(e) => patch(i, { dependency: e.target.value })}
              >
                <option value="">{zh ? '独立' : 'Independent'}</option>
                {rows.slice(0, i).map((_, j) => (
                  <option key={j} value={code(j)}>
                    {zh ? '引用 ' : 'Use '}
                    {code(j)}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <div className="graph-bar">
            <button
              type="button"
              className="button secondary small-button"
              disabled={rows.length >= 8}
              onClick={() => change({ ...value, rows: [...rows, item()] })}
            >
              {zh ? '＋ 添加子任务' : '+ Add task'}
            </button>
            <button
              type="button"
              className="button ghost small-button"
              disabled={rows.length === 1}
              onClick={() => change({ ...value, rows: rows.slice(0, -1) })}
            >
              {zh ? '移除末项' : 'Remove last'}
            </button>
          </div>
          <p className="small muted">
            {zh
              ? '预算均分。引用前置任务时会传递其产物。未指定写入的任务均为只读。'
              : 'Budgets are divided equally. Dependencies share their result artifacts. Only proposed edits can write.'}
          </p>
          {rows.some((row) => row.check === 'write') && (
            <p className="notice">
              {zh
                ? '写入任务串行执行，仅能提议修改指定文件。请在子任务中核对差异并逐次批准合并。'
                : 'Edits run in sequence. Review the diff in each child before merging its designated file.'}
            </p>
          )}
        </>
      )}
    </section>
  );
}

type View = Awaited<ReturnType<JoymindBridge['graph']>>;
const names: Record<string, [string, string]> = {
  pending: ['等待依赖', 'Pending'],
  ready: ['就绪', 'Ready'],
  running: ['执行中', 'Running'],
  succeeded: ['已通过', 'Passed'],
  failed: ['失败', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  blocked: ['已阻塞', 'Blocked'],
  applied: ['已合并', 'Merged'],
  conflict: ['合并冲突', 'Merge conflict'],
  restored: ['已撤销', 'Restored'],
  approved: ['批准合并', 'Approved'],
  rejected: ['已拒绝', 'Rejected'],
  unknown: ['待核查', 'Inspect file'],
  unchanged: ['未写入', 'Unchanged'],
};
function Meter({ label, used, total }: { label: string; used: number; total: number }) {
  return (
    <div>
      <span>{label}</span>
      <strong>
        {used.toLocaleString()} / {total.toLocaleString()}
      </strong>
      <progress value={used} max={total} />
    </div>
  );
}
export function TaskGraph({
  selected,
  select,
  bridge,
  artifact,
  busy,
  control,
}: {
  selected: RunSnapshot;
  select: (run: RunSnapshot) => void;
  bridge: JoymindBridge;
  artifact: (id: string) => React.ReactNode;
  busy: boolean;
  control: (type: 'resume' | 'cancel') => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === 'zh-CN';
  const [view, setView] = useState<View>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    async function read() {
      try {
        const data = await bridge.graph(selected.id);
        if (stop) return;
        setView(data);
        setError('');
        if (!['completed', 'failed', 'cancelled', 'interrupted'].includes(data.root.status))
          timer = window.setTimeout(() => void read(), 450);
      } catch (e) {
        if (!stop) setError(errorMessage(e));
      }
    }
    void read();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [selected.id, selected.status, bridge, retry]);
  if (error)
    return (
      <p className="notice">
        {error}{' '}
        <button className="button secondary" onClick={() => setRetry((r) => r + 1)}>
          {zh ? '重试' : 'Retry'}
        </button>
      </p>
    );
  if (!view) return <p>{zh ? '正在读取任务图…' : 'Loading task graph…'}</p>;
  const {
    root,
    runs,
    tasks,
    control: { limits },
    merges,
  } = view;
  const finished = ['completed', 'failed', 'cancelled'].includes(root.status);
  const active = runs.filter((r) => r.mode === 'subagent' && ['running', 'waiting_for_approval'].includes(r.status)).length;
  const passed = tasks.filter((t) => t.status === 'succeeded').length;
  const status = (s: string) => names[s]?.[zh ? 0 : 1] ?? s;
  const focus = (run: RunSnapshot) => {
    select(run);
    requestAnimationFrame(() => document.querySelector('.task-graph')?.scrollIntoView({ block: 'start' }));
  };
  return (
    <section className="task-graph" aria-label={zh ? '任务图' : 'Task graph'}>
      <div className="graph-bar">
        <span className="eyebrow">Super Agent</span>
        <strong>{t.statuses[root.status]}</strong>
        <span className="muted">
          {passed}/{tasks.length} {zh ? '已通过' : 'passed'}
        </span>
        {selected.parentRunId && (
          <button className="button secondary small-button" onClick={() => focus(root)}>
            {zh ? '返回根任务' : 'Back to root'}
          </button>
        )}
        <span className="graph-spacer" />
        {root.status === 'interrupted' && (
          <button className="button primary" disabled={busy} onClick={() => control('resume')}>
            {zh ? '恢复任务图' : 'Resume graph'}
          </button>
        )}
        {!finished && (
          <button className="button secondary danger-text" disabled={busy} onClick={() => control('cancel')}>
            {zh ? '取消整个任务' : 'Cancel root'}
          </button>
        )}
      </div>
      <h3>{root.goal}</h3>
      {selected.parentRunId ? (
        <p className="small">
          {zh ? '当前来源' : 'Selected'} · {selected.agentDefinitionId} · {selected.id.slice(0, 8)}
        </p>
      ) : (
        <>
          <div className="graph-meters">
            <Meter
              label={zh ? '并发' : 'Parallel'}
              used={active}
              total={Math.min(limits.providerConcurrency, limits.maxParallelRuns)}
            />
            <Meter label="Tokens" used={root.usage.inputTokens + root.usage.outputTokens} total={root.budget.maxTokens} />
            <Meter label={zh ? '模型轮次' : 'Turns'} used={root.usage.steps} total={root.budget.maxSteps} />
            <Meter label={zh ? '工具调用' : 'Tool calls'} used={root.usage.toolCalls} total={root.budget.maxToolCalls} />
          </div>
          {root.usage.usageUnknown && <p className="muted small">{zh ? '部分用量为估算值' : 'Usage includes estimates'}</p>}
          {tasks.length === 0 && <p>{root.error?.message ?? (zh ? '正在规划…' : 'Planning…')}</p>}
          {tasks.map((task) => {
            const id = task.spec.id;
            const child = runs.find((r) => r.id === task.runId);
            const merge = merges.find((m) => m.runId === child?.id);
            const pending = merge?.state === 'pending';
            return (
              <article
                key={id}
                data-task={id}
                className={'graph-node ' + (pending ? 'pending' : task.status)}
                style={{ marginInlineStart: Math.min(task.depth - 1, 4) * 16 }}
              >
                <div className="graph-bar">
                  <code>{id}</code>
                  <strong>{task.spec.title}</strong>
                  <span className="graph-spacer" />
                  <span className="graph-state">{pending ? (zh ? '等待合并审批' : 'Awaiting merge') : status(task.status)}</span>
                  {child && (
                    <button className="button secondary small-button" onClick={() => focus(child)}>
                      {pending ? (zh ? '审查合并' : 'Review merge') : zh ? '打开任务' : 'Open task'}
                    </button>
                  )}
                </div>
                <div className="small muted">
                  {task.group ? 'Supervisor' : task.spec.agentDefinitionId}
                  {task.spec.parentId && ' · ' + (zh ? '父任务 ' : 'Parent ') + task.spec.parentId}
                  {task.spec.dependsOn.length > 0 && ' · ' + (zh ? '依赖 ' : 'After ') + task.spec.dependsOn.join(', ')}
                  {child &&
                    ' · ' +
                      (child.usage.inputTokens + child.usage.outputTokens).toLocaleString() +
                      ' / ' +
                      child.budget.maxTokens.toLocaleString() +
                      ' tokens'}
                </div>
                {task.reason && <p className="error-text">{task.reason}</p>}
                {task.results.map((result, i) => {
                  const attempt = runs.find((r) => r.id === result.runId);
                  return (
                    <details key={result.runId} className="graph-result">
                      <summary>
                        {zh ? '验收详情' : 'Check results'} · {result.checks.filter((c) => c.passed).length}/{result.checks.length} ·{' '}
                        {result.runId.slice(0, 8)}
                      </summary>
                      {attempt && attempt.id !== child?.id && (
                        <button className="button secondary small-button" onClick={() => focus(attempt)}>
                          {zh ? '打开尝试' : 'Open attempt'} {i + 1}
                        </button>
                      )}
                      <p>{result.reason ?? result.summary}</p>
                      {result.checks.map((c, j) => (
                        <div key={j}>
                          {c.passed ? '✓ ' : '× '}
                          {c.criterion}
                        </div>
                      ))}
                      {result.artifactId && artifact(result.artifactId)}
                    </details>
                  );
                })}
              </article>
            );
          })}
        </>
      )}
      {merges
        .filter((m) => !selected.parentRunId || selected.id === m.runId)
        .map((m) => (
          <div className={'graph-merge ' + m.state} key={m.runId}>
            <strong>{m.state === 'pending' ? (zh ? '等待审批' : 'Pending approval') : status(m.state)}</strong> · {m.taskId} ·{' '}
            {m.source} · <code>{m.path}</code>
            {m.state === 'conflict' && (
              <p>
                {zh
                  ? '目标或草稿已变化，未覆盖工作区。请核对文件并重新规划。'
                  : 'Target or draft changed. No overwrite. Review the file and replan.'}
              </p>
            )}
          </div>
        ))}
    </section>
  );
}
