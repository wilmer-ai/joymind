import { ChevronDown, LibraryBig } from 'lucide-react';
import { useEffect, useState } from 'react';
import { starterTemplates, templateTools, templateParameters, renderTemplate } from '@joymind/core/library';
import type { Library, LibraryRequest, TaskTemplate, PagePreview, PageInput, Selection } from '@joymind/core';
import type { JoymindBridge } from './bridge';
import { errorMessage } from './bridge';

type Common = { zh: boolean; bridge: JoymindBridge; root: string };
type Shelf = Common & { items: Library; update: (items: Library) => void };
function useOperation() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  function run(action: () => Promise<string | void>) {
    if (busy) return;
    setMessage('');
    setBusy(true);
    void action()
      .then((msg) => setMessage(msg ?? ''))
      .catch((e: unknown) => setMessage(errorMessage(e, 'Failed')))
      .finally(() => setBusy(false));
  }
  return {
    run,
    busy,
    feedback: message && (
      <p role="status" className="library-result">
        {message}
      </p>
    ),
  };
}

export function LibrarySettings(props: Common & { runId?: string | undefined }) {
  const { zh, bridge, root } = props;
  const [items, set] = useState<Library>();
  const [error, fail] = useState('');
  useEffect(() => {
    if (!root) return;
    let stop = false;
    void bridge
      .library({ action: 'list', root })
      .then((data) => {
        if (!stop) set(data);
      })
      .catch((e: unknown) => fail(errorMessage(e, 'Failed')));
    return () => {
      stop = true;
    };
  }, [bridge, root]);
  return (
    <section className="provider-form library">
      <h3>{zh ? '工作区与扩展' : 'Workspace & extensions'}</h3>
      <p className="muted small">
        {root || (zh ? '先选择工作区以管理记忆与扩展。' : 'Choose a workspace to manage memory and extensions.')}
      </p>
      {error && <p role="alert">{error}</p>}
      {items && (
        <>
          <Extensions {...props} items={items} update={set} />
          <Memory key={items.memory?.revision ?? 'new'} {...props} items={items} update={set} />
        </>
      )}
      <Diagnostics {...props} />
    </section>
  );
}

function Extensions({ zh, bridge, root, items, update }: Shelf) {
  const { run, busy, feedback } = useOperation();
  const change = (request: LibraryRequest) => run(async () => update(await bridge.library(request)));
  return (
    <fieldset disabled={busy}>
      <legend>{zh ? '本机扩展' : 'Local extensions'}</legend>
      <p>
        {zh ? '扩展仅在本次应用会话启用。工具调用仍需逐次审批。' : 'Enabled for this app session only. Tool calls require approval.'}
      </p>
      <button type="button" className="button secondary" onClick={() => change({ root, action: 'install' })}>
        {zh ? '安装或升级 JSON 包' : 'Install or upgrade JSON'}
      </button>
      {items.extensions.map((e) => (
        <article key={e.revision}>
          <b>
            {e.id} · {e.version}
          </b>
          <p>
            {[...e.permissions, e.tool, e.provider, ...e.agents.map((a) => a.name + ' · ' + a.tools.join(', '))]
              .filter(Boolean)
              .join(' / ')}
          </p>
          {e.error && <p role="alert">{e.error}</p>}
          <div className="library-row">
            {(['enable', 'disable', 'remove'] as const)
              .filter((a) => a === 'remove' || (a === 'enable') !== e.enabled)
              .map((a) => (
                <button
                  type="button"
                  key={a}
                  className="button secondary"
                  onClick={() => change({ action: a, id: e.id, revision: e.revision, root })}
                >
                  {
                    (zh
                      ? { enable: '启用', disable: '停用', remove: '移除' }
                      : { enable: 'Enable', disable: 'Disable', remove: 'Remove' })[a]
                  }{' '}
                  · {e.id}
                </button>
              ))}
          </div>
        </article>
      ))}
      {feedback}
    </fieldset>
  );
}

function Memory({ zh, bridge, root, items, update }: Shelf) {
  const note = items.memory;
  const [text, edit] = useState(note?.text ?? '');
  const [days, retain] = useState(note?.days ?? 30);
  const [enabled, enable] = useState(note?.enabled ?? false);
  const { busy, run, feedback } = useOperation();
  function save(remove = false) {
    run(async () =>
      update(
        await bridge.library({
          root,
          action: 'memory',
          value: remove ? null : { text, days, enabled },
          revision: note?.revision ?? null,
        }),
      ),
    );
  }
  return (
    <fieldset disabled={busy}>
      <legend>{zh ? '工作区记忆' : 'Workspace memory'}</legend>
      <p>{zh ? '仅手动保存。启用后可在每次任务中选择附加。' : 'Saved manually. When enabled, attach separately to each task.'}</p>
      <textarea
        aria-label={zh ? '项目事实' : 'Project notes'}
        maxLength={4096}
        rows={3}
        value={text}
        onChange={(e) => edit(e.target.value)}
      />
      <div className="library-row">
        <label>
          <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
          {zh ? '启用记忆' : 'Enable memory'}
        </label>
        <label>
          {zh ? '保留天数' : 'Keep days'}
          <input type="number" min={1} max={365} value={days} onChange={(e) => retain(Number(e.target.value))} />
        </label>
      </div>
      {note && (
        <p>
          {zh ? '已保存，有效期至 ' : 'Saved until '}
          {new Date(note.expires).toLocaleString()}
        </p>
      )}
      <div className="library-row">
        <button type="button" className="button secondary" disabled={!text.trim() || days < 1 || days > 365} onClick={() => save()}>
          {zh ? '保存记忆' : 'Save memory'}
        </button>
        {note && (
          <button type="button" className="button ghost" onClick={() => save(true)}>
            {zh ? '删除记忆' : 'Delete memory'}
          </button>
        )}
      </div>
      {feedback}
    </fieldset>
  );
}

function Diagnostics({ zh, bridge, runId }: Common & { runId?: string | undefined }) {
  const { busy, run, feedback } = useOperation();
  const [events, setEvents] = useState(false);
  const [outputs, setOutputs] = useState<{ id: string; size: number }[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    if (runId)
      void bridge
        .data({ action: 'outputs', id: runId })
        .then((v) => {
          if (active) setOutputs(v.outputs ?? []);
        })
        .catch(() => setOutputs([]));
    return () => {
      active = false;
    };
  }, [bridge, runId]);
  function save(action: 'backup' | 'restore' | 'export') {
    run(async () => {
      const r = await bridge.data(action === 'export' ? { action, request: { id: runId!, events, artifacts: ids } } : { action });
      return r.path ? (zh ? '已保存至 ' : 'Saved to ') + r.path : undefined;
    });
  }
  return (
    <fieldset disabled={busy}>
      <legend>{zh ? '诊断与备份' : 'Diagnostics & backups'}</legend>
      {runId ? (
        <>
          <p>
            {runId.slice(0, 8)} ·{' '}
            {zh ? '仅导出统计和所选事件类型，不含原文。' : 'Metrics and selected event types only. No raw content.'}
          </p>
          <label>
            <input type="checkbox" checked={events} onChange={(e) => setEvents(e.target.checked)} />
            {zh ? '附加事件时间线' : 'Include timeline'}
          </label>
          {outputs.map((a) => (
            <label key={a.id}>
              <input
                type="checkbox"
                checked={ids.includes(a.id)}
                disabled={ids.length === 8 && !ids.includes(a.id)}
                onChange={(e) => setIds(e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id))}
              />
              {zh ? '产物统计' : 'Output stats'} · {a.id.slice(0, 8)} · {a.size} B
            </label>
          ))}
          <button type="button" className="button secondary" onClick={() => save('export')}>
            {zh ? '导出诊断' : 'Export diagnostics'}
          </button>
        </>
      ) : (
        <p>{zh ? '先选择一个任务以导出诊断。' : 'Select a run to export diagnostics.'}</p>
      )}
      <p>
        {zh
          ? '完整备份含历史、记忆与原文，请私密保存。恢复仅写入新文件，不切换当前数据库。'
          : 'Private backups contain history, memory and original files. Restore writes a new database without switching.'}
      </p>
      <div className="library-row">
        <button type="button" className="button secondary" onClick={() => save('backup')}>
          {zh ? '备份数据库' : 'Back up database'}
        </button>
        <button type="button" className="button secondary" onClick={() => save('restore')}>
          {zh ? '恢复到新文件' : 'Restore to new file'}
        </button>
      </div>
      {feedback}
    </fieldset>
  );
}

export interface Extras {
  memoryRevision?: string;
  pageId?: string;
  pack?: Selection;
  extensionProvider?: Selection;
}
type ToolsProps = Common & {
  sourceId: string | undefined;
  draft: Omit<TaskTemplate, 'name'>;
  apply: (t: TaskTemplate, source: TaskTemplate) => void;
  extras: Extras;
  change: (e: Extras) => void;
  local: boolean;
};
export function WorkspaceTools(props: ToolsProps) {
  const { root, bridge, zh, extras, change, local } = props;
  const [items, set] = useState<Library>();
  const [error, fail] = useState('');
  useEffect(() => {
    if (!root) return;
    let active = true;
    const timer = setTimeout(() => {
      void bridge
        .library({ root, action: 'list' })
        .then((data) => {
          if (active) set(data);
        })
        .catch((e: unknown) => {
          if (active) fail(errorMessage(e, 'Failed'));
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [root, bridge]);
  const { memoryRevision, pageId, pack, extensionProvider } = extras;
  const enabled = items?.extensions.filter((e) => e.enabled) ?? [];
  const options = enabled.flatMap((e) =>
    e.agents.map((a) => ({
      label: a.name + ' · ' + e.id + ' / ' + a.tools.join(', '),
      value: { id: e.id, revision: e.revision, name: a.id },
    })),
  );
  const providers = enabled
    .filter((e) => e.provider)
    .map((e) => ({ label: e.provider, value: { id: e.id, revision: e.revision, name: e.provider.split('.')[2]! } }));
  function choose(type: 'pack' | 'extensionProvider', choices: typeof options) {
    if (local || !choices.length) return;
    const selection = extras[type];
    const label = type === 'pack' ? (zh ? '只读 Agent 包' : 'Read-only agent pack') : zh ? '本地扩展模型' : 'Extension provider';
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={selection ? selection.id + '.' + selection.name : ''}
          onChange={(e) => {
            const next = { ...extras };
            const chosen = choices.find((o) => o.value.id + '.' + o.value.name === e.target.value);
            if (chosen) next[type] = chosen.value;
            else delete next[type];
            change(next);
          }}
        >
          <option value="">{zh ? '不使用' : 'None'}</option>
          {choices.map((o) => (
            <option key={o.label} value={o.value.id + '.' + o.value.name}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <details className="workspace-library library">
      <summary>
        <LibraryBig size={15} />
        <span>
          {[
            zh ? '模板、记忆与网页验证' : 'Templates, memory & page checks',
            pack?.name,
            extensionProvider?.name,
            memoryRevision && (zh ? '已附加记忆' : 'Memory attached'),
            pageId && (zh ? '已附加网页' : 'Page attached'),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <ChevronDown className="fold-icon" size={13} />
      </summary>
      {error && <p role="alert">{error}</p>}
      {!root && <p>{zh ? '请先选择工作区。' : 'Choose a workspace first.'}</p>}
      {items && (
        <>
          {items.memory?.enabled && (
            <fieldset>
              <legend>{zh ? '工作区记忆' : 'Workspace memory'}</legend>
              <pre>{items.memory.text}</pre>
              <label>
                <input
                  type="checkbox"
                  checked={!!memoryRevision}
                  onChange={(e) => {
                    const next = { ...extras };
                    if (e.target.checked) next.memoryRevision = items.memory!.revision;
                    else delete next.memoryRevision;
                    change(next);
                  }}
                />
                {zh ? '发送给本次任务的模型' : 'Include memory in this request'}
              </label>
            </fieldset>
          )}
          {enabled.length > 0 && (
            <fieldset>
              <legend>{zh ? '已启用扩展' : 'Enabled extensions'}</legend>
              <p>{enabled.map((e) => e.tool || e.id).join(' · ')}</p>
              {choose('pack', options)}
              {choose('extensionProvider', providers)}
              {(pack || extensionProvider) && (
                <p>
                  {zh
                    ? '本次只读，使用询问模式。扩展模型替代下方模型。'
                    : 'Read-only, Ask mode. An extension provider replaces the model below.'}
                </p>
              )}
            </fieldset>
          )}
          <Templates {...props} items={items} update={set} />
          <Web {...props} />
        </>
      )}
    </details>
  );
}

function Templates({ zh, root, bridge, draft, sourceId, apply, items, update, local }: ToolsProps & Shelf) {
  const { busy, run, feedback } = useOperation();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [edit, setEdit] = useState<TaskTemplate>();
  const [ceiling, setCeiling] = useState<TaskTemplate['tools']>();
  const [values, setValues] = useState(new Map<string, string>());
  const [restore, setRestore] = useState(false);
  const starters = starterTemplates(zh);
  const saved = items.templates.find((t) => t.revision === key);
  const selected = saved ?? starters.find((_, i) => key === 'starter-' + i);
  const owner = edit ?? draft;
  const limit = ceiling ?? (key ? undefined : draft.tools);
  const available = templateTools(owner.agent).filter((tool) => !limit || limit.includes(tool));
  const tools = available.filter((tool) => !owner.tools || owner.tools.includes(tool));
  const dirty =
    !!selected &&
    (owner.goal !== selected.goal ||
      owner.criteria !== selected.criteria ||
      JSON.stringify(owner.tools) !== JSON.stringify(selected.tools));

  function choose(next: string) {
    const entry = items.templates.find((t) => t.revision === next) ?? starters.find((_, i) => next === 'starter-' + i);
    setKey(next);
    setName(items.templates.some((t) => t.revision === next) ? entry!.name : '');
    setCeiling(entry?.tools);
    setEdit(entry);
    setValues(new Map());
    setRestore(false);
  }
  function change(patch: Partial<TaskTemplate>) {
    setEdit({ ...owner, name, ...patch });
  }
  function fromRun() {
    if (!sourceId) return;
    run(async () => {
      const snapshot = await bridge.templateSource({ root, runId: sourceId });
      choose('');
      setCeiling(snapshot.tools);
      setEdit(snapshot);
      return zh
        ? '已提取目标、预算和工具上限。修改参数与验收说明后保存。'
        : 'Review the goal, tool limits and acceptance criteria before saving.';
    });
  }
  function save(remove = false) {
    run(async () => {
      const id = remove ? saved!.name : name.trim();
      const value = {
        name: id,
        agent: owner.agent,
        permissionMode: owner.permissionMode,
        goal: owner.goal,
        budget: owner.budget,
        tools,
        criteria: owner.criteria ?? '',
      };
      const next = await bridge.library({
        root,
        action: 'template',
        name: id,
        revision: saved?.name === id ? saved.revision : null,
        value: remove ? null : value,
      });
      update(next);
      const t = next.templates.find((t) => t.name === id);
      setCeiling(t?.tools);
      setKey(t?.revision ?? '');
      setName(t?.name ?? '');
      setEdit(t);
      setValues(new Map());
      setRestore(false);
      return remove ? (zh ? '已删除' : 'Deleted') : zh ? '模板已保存' : 'Template saved';
    });
  }
  const preview = selected && (selected.tools ?? templateTools(selected.agent));
  const actual = preview?.filter((tool) => !local || templateTools('reviewer').includes(tool));
  return (
    <fieldset disabled={busy}>
      <legend>{zh ? '任务模板' : 'Task templates'}</legend>
      <div className="library-row">
        <select aria-label={zh ? '选择模板' : 'Select template'} value={key} onChange={(e) => choose(e.target.value)}>
          <option value="">{zh ? '当前草稿' : 'Current draft'}</option>
          <optgroup label={zh ? '内置只读模板' : 'Built-in · read only'}>
            {starters.map((t, i) => (
              <option key={i} value={'starter-' + i}>
                {t.name}
              </option>
            ))}
          </optgroup>
          {items.templates.map((t) => (
            <option key={t.revision} value={t.revision}>
              {t.name}
            </option>
          ))}
        </select>
        {sourceId && (
          <button type="button" className="button secondary" onClick={fromRun}>
            {zh ? '从成功任务提取' : 'From completed task'}
          </button>
        )}
      </div>
      {selected && (
        <>
          <pre>{selected.goal}</pre>
          {selected.criteria && (
            <p>
              {zh ? '验收说明' : 'Acceptance criteria'} · {selected.criteria}
            </p>
          )}
          <p>
            {selected.agent} · {selected.budget.maxSteps} {zh ? '步' : 'steps'} · {selected.budget.maxTokens} tokens
          </p>
          <p>
            {zh ? '所需工具' : 'Required tools'} · {actual?.join(', ') || '—'}
          </p>
          {dirty && <p role="status">{zh ? '保存修改后才能应用。' : 'Save your changes before applying.'}</p>}
          {templateParameters(selected).map((k) => (
            <label key={k}>
              {k}
              <input
                aria-label={'{{' + k + '}}'}
                maxLength={2000}
                value={values.get(k) ?? ''}
                onChange={(e) => setValues(new Map(values).set(k, e.target.value))}
              />
            </label>
          ))}
          {!local && selected.permissionMode !== 'ask' && (
            <label>
              <input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} />
              {zh ? '沿用权限偏好，仍需单独委托' : 'Restore permission preference, without delegation'}
            </label>
          )}
          <div className="library-row">
            <button
              type="button"
              className="button secondary"
              disabled={dirty || !actual?.length}
              onClick={() =>
                run(async () =>
                  apply(
                    { ...renderTemplate(selected, values), permissionMode: restore && !local ? selected.permissionMode : 'ask' },
                    selected,
                  ),
                )
              }
            >
              {zh ? '应用到草稿' : 'Apply to draft'}
            </button>
            {saved && (
              <button type="button" className="button ghost" onClick={() => save(true)}>
                {zh ? '删除模板' : 'Delete template'}
              </button>
            )}
          </div>
        </>
      )}
      <div className="template-editor">
        <b>{saved ? (zh ? '编辑已保存的模板' : 'Edit saved template') : zh ? '另存为工作区模板' : 'Save a workspace template'}</b>
        <p>
          {zh
            ? '目标和验收说明中可使用 {{name}} 参数。只保存下列设置，不复制对话、附件或授权。'
            : 'Use {{name}} in the goal or checks. No transcripts, references or grants are saved.'}
        </p>
        {edit && (
          <label>
            {zh ? '模板目标' : 'Template goal'}
            <textarea
              aria-label={zh ? '模板目标' : 'Template goal'}
              value={owner.goal}
              maxLength={20000}
              onChange={(e) => change({ goal: e.target.value })}
            />
          </label>
        )}
        <label>
          {zh ? '模板验收说明' : 'Template acceptance criteria'}
          <textarea
            aria-label={zh ? '模板验收说明' : 'Template acceptance criteria'}
            maxLength={2000}
            value={owner.criteria ?? ''}
            onChange={(e) => change({ criteria: e.target.value })}
          />
        </label>
        <p>
          {owner.agent} · {owner.permissionMode} · {owner.budget.maxSteps} {zh ? '步' : 'steps'} · {owner.budget.maxTokens} tokens
        </p>
        <div className="template-tools">
          {available.map((tool) => (
            <label key={tool}>
              <input
                type="checkbox"
                checked={tools.includes(tool)}
                onChange={(e) => change({ tools: e.target.checked ? [...tools, tool] : tools.filter((k) => k !== tool) })}
              />
              {tool}
            </label>
          ))}
        </div>
        <div className="library-row">
          <input
            placeholder={zh ? '模板名称' : 'Template name'}
            aria-label={zh ? '模板名称' : 'Template name'}
            value={name}
            maxLength={64}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            className="button secondary"
            disabled={!name.trim() || !owner.goal.trim() || !tools.length}
            onClick={() => save()}
          >
            {saved?.name === name.trim() ? (zh ? '更新模板' : 'Update template') : zh ? '保存模板' : 'Save template'}
          </button>
          {edit && !selected && (
            <button className="button ghost" type="button" onClick={() => choose('')}>
              {zh ? '重置' : 'Reset'}
            </button>
          )}
        </div>
      </div>
      {feedback}
    </fieldset>
  );
}

function Web({ bridge, root, zh, extras, change }: ToolsProps) {
  const [input, set] = useState<PageInput>({ url: '', selector: '', expand: false, expected: '' });
  const [preview, show] = useState<PagePreview & { id: string }>();
  const { busy, run, feedback } = useOperation();
  function attach(id?: string) {
    const next = { ...extras };
    if (id) next.pageId = id;
    else delete next.pageId;
    change(next);
  }
  function edit(p: Partial<PageInput>) {
    set({ ...input, ...p });
    show(undefined);
    if (extras.pageId) attach();
  }
  return (
    <fieldset disabled={busy}>
      <legend>{zh ? '网页读取与验证' : 'Page check'}</legend>
      <p>
        {zh
          ? '仅公开 HTTPS 或本地 HTML。无登录、脚本或外部资源。留空网址可选择本地文件。'
          : 'Public HTTPS or local HTML. No login, scripts or subresources. Leave URL empty to choose a file.'}
      </p>
      <label>
        {zh ? '网址' : 'Page URL'}
        <input value={input.url} placeholder="https://…" onChange={(e) => edit({ url: e.target.value })} />
      </label>
      <div className="library-row">
        <label>
          {zh ? '标签、#id 或 .class' : 'Tag, #id or .class'}
          <input maxLength={100} value={input.selector} onChange={(e) => edit({ selector: e.target.value })} />
        </label>
        <label>
          {zh ? '期望文本' : 'Expected text'}
          <input value={input.expected} onChange={(e) => edit({ expected: e.target.value })} />
        </label>
      </div>
      <label>
        <input type="checkbox" checked={input.expand} onChange={(e) => edit({ expand: e.target.checked })} />
        {zh ? '展开折叠内容' : 'Expand details'}
      </label>
      <button
        type="button"
        className="button secondary"
        onClick={() =>
          run(async () => {
            show(undefined);
            attach();
            const r = await bridge.inspect({ ...input, root });
            if (r) show(r);
          })
        }
      >
        {zh ? '读取并验证' : 'Read and verify'}
      </button>
      {feedback}
      {preview && (
        <>
          <p role="status">
            {preview.passed ? (zh ? '验证通过' : 'Check passed') : zh ? '未匹配' : 'No match'} · {preview.title} · {preview.matches}{' '}
            {zh ? '处匹配' : 'matches'} · {preview.expanded} {zh ? '处展开' : 'expanded'} {preview.truncated ? '…' : ''}
          </p>
          <pre>{preview.text}</pre>
          {preview.passed && (
            <label>
              <input
                type="checkbox"
                checked={extras.pageId === preview.id}
                onChange={(e) => attach(e.target.checked ? preview.id : undefined)}
              />
              {zh ? '将此快照发送给模型并写入任务历史' : 'Send this snapshot to the model and include it in history'}
            </label>
          )}
        </>
      )}
    </fieldset>
  );
}
