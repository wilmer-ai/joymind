import { Activity } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { RunSnapshot } from '@joymind/core';
import type { BackgroundState, JoymindBridge, LocalModel, ServerConfig, ServerStatus, TaskNotice } from './bridge';
import { errorMessage } from './bridge';
import { useI18n } from './i18n';

type Props = { bridge: JoymindBridge; zh: boolean };
export function LocalModels({ bridge, zh, choose, current }: { choose: (m: LocalModel) => Promise<void>; current: string } & Props) {
  const [port, setPort] = useState(current.split('@')[1] ?? '11434');
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<LocalModel[]>();
  const [error, setError] = useState('');
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="provider-form">
      <h3>{zh ? '本地模型 · Ollama' : 'Local models · Ollama'}</h3>
      <p className="small muted">
        {zh
          ? '启动本机 Ollama 并安装模型后再检测。仅连接 127.0.0.1，不发送云端密钥。选择后使用只读审查员，重启应用后需重新检测。'
          : 'Start Ollama with a model installed. Only 127.0.0.1 is contacted, without cloud keys. Selection uses the read-only reviewer. Detect again after restarting Joymind.'}
      </p>
      <div className="service-row">
        <label>
          {zh ? '本机端口' : 'Local port'}
          <input
            type="number"
            value={port}
            min={1}
            max={65535}
            disabled={busy}
            onChange={(e) => {
              setPort(e.target.value);
              setModels(undefined);
            }}
          />
        </label>
        <button
          type="button"
          className="button secondary"
          disabled={busy || !Number.isInteger(+port) || +port < 1 || +port > 65535}
          onClick={() =>
            void run(async () => {
              setModels(undefined);
              setModels(await bridge.localModels(+port));
            })
          }
        >
          {busy ? '…' : zh ? '检测本地模型' : 'Detect local models'}
        </button>
      </div>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {models?.length === 0 && <p>{zh ? '未发现已安装的本地模型。' : 'No installed local models found.'}</p>}
      {models?.map((m) => (
        <div className="service-row service-item" key={m.id}>
          <div>
            <strong>{m.name}</strong>
            <div className="small muted">
              {zh ? '模型上下文上限' : 'Model context limit'} · {m.context ?? '—'} ·{' '}
              {m.toolCalling ? (zh ? '声明支持工具' : 'Tools advertised') : zh ? '未声明工具能力' : 'No tool support advertised'}
            </div>
          </div>
          <button type="button" className="button primary" disabled={busy || !m.toolCalling} onClick={() => void run(() => choose(m))}>
            {zh ? '只读使用' : 'Use read-only'}
          </button>
        </div>
      ))}
    </section>
  );
}

export function McpPanel({ bridge, zh, root }: Props & { root: string }) {
  const [state, setState] = useState<ServerStatus>();
  const [config, setConfig] = useState<ServerConfig>({ id: 'local', command: '', args: [], cwd: root, env: [], timeoutMs: 15000 });
  const directoryTouched = useRef(false);
  const revision = useRef(0);
  const changing = useRef(false);
  // Preferences can arrive after the panel has opened on a cold start.
  useEffect(() => {
    if (root && !directoryTouched.current) setConfig((previous) => (previous.cwd ? previous : { ...previous, cwd: root }));
  }, [root]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    let loading = false;
    let initial = true;
    const refresh = async () => {
      if (changing.current || loading) return;
      loading = true;
      const current = revision.current;
      try {
        const s = await bridge.mcp({ action: 'status' });
        if (alive && current === revision.current) {
          setState(s);
          if (initial && s.config) {
            directoryTouched.current = true;
            setConfig(s.config);
          }
          initial = false;
        }
      } catch (err) {
        if (alive && current === revision.current) setError(errorMessage(err));
      } finally {
        loading = false;
      }
    };
    void refresh();
    const id = setInterval(() => void refresh(), 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [bridge]);
  async function act(input: Parameters<JoymindBridge['mcp']>[0]) {
    if (changing.current) return;
    changing.current = true;
    ++revision.current;
    setBusy(true);
    setError('');
    try {
      setState(await bridge.mcp(input));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }
  const running = !!state?.running;
  return (
    <section className="provider-form">
      <div className="provider-form-title">
        <h3>MCP · stdio</h3>
        <span className={running ? 'secure-ok' : 'muted'}>{running ? (zh ? '运行中' : 'Running') : zh ? '已停止' : 'Stopped'}</span>
      </div>
      <p className="small muted">
        {zh
          ? '仅启动信任的本机程序。每次启动都要确认，退出后不自动重启。工具仅对新建的编程任务开放，调用逐次审批。'
          : 'Only start trusted programs. Confirm each launch. No automatic restart. Tools apply to new coding runs and each call requires approval.'}
      </p>
      <fieldset className="server-inputs" disabled={running || busy || !state}>
        <label>
          {zh ? '服务标识' : 'Server ID'}
          <input value={config.id} maxLength={16} onChange={(e) => setConfig({ ...config, id: e.target.value })} />
        </label>
        <label>
          {zh ? '程序绝对路径' : 'Executable path'}
          <input value={config.command} onChange={(e) => setConfig({ ...config, command: e.target.value })} />
        </label>
        <label>
          {zh ? '参数（每行一个，禁止填入密钥）' : 'Arguments (one per line, no secrets)'}
          <textarea
            rows={2}
            value={config.args.join('\n')}
            onChange={(e) => setConfig({ ...config, args: e.target.value ? e.target.value.split('\n') : [] })}
          />
        </label>
        <label>
          {zh ? '工作目录' : 'Working directory'}
          <input
            value={config.cwd}
            onChange={(e) => {
              directoryTouched.current = true;
              setConfig({ ...config, cwd: e.target.value });
            }}
          />
        </label>
        <label>
          {zh ? '附加环境变量名（每行一个）' : 'Extra environment names (one per line)'}
          <textarea
            rows={2}
            placeholder="JOYMIND_MCP_EXAMPLE"
            value={config.env.join('\n')}
            onChange={(e) => setConfig({ ...config, env: e.target.value ? e.target.value.split('\n') : [] })}
          />
        </label>
        <div className="small muted">
          {zh ? '默认传递' : 'Inherited'} · {state?.inherited.join(', ')}
        </div>
        <label>
          {zh ? '请求超时（毫秒）' : 'Request timeout (ms)'}
          <input
            type="number"
            min={100}
            max={60000}
            value={config.timeoutMs}
            onChange={(e) => setConfig({ ...config, timeoutMs: +e.target.value })}
          />
        </label>
      </fieldset>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className={'button ' + (running ? 'danger' : 'primary')}
        disabled={busy || !state || (!running && (!config.command || !config.cwd))}
        onClick={() => void act(running ? { action: 'stop', version: state.version } : { action: 'start', config })}
      >
        {running ? (zh ? '停止服务' : 'Stop server') : zh ? '检查并启动' : 'Review and start'}
      </button>
      {running &&
        state?.tools.map((t) => (
          <label key={t.name} className="checkbox-setting service-item">
            <input
              type="checkbox"
              checked={t.enabled}
              disabled={busy}
              onChange={(e) => void act({ action: 'permit', name: t.name, version: state.version, allow: e.target.checked })}
            />
            <span>
              {t.name} · {t.alias}
            </span>
          </label>
        ))}
      {!!state?.messages.length && (
        <details>
          <summary>
            {zh ? '服务日志' : 'Server log'} · {state.messages.at(-1)}
          </summary>
          <pre>{state.messages.join('\n')}</pre>
        </details>
      )}
    </section>
  );
}

export function BackgroundTasks({ bridge, openRun }: { bridge: JoymindBridge; openRun: (r: RunSnapshot) => void }) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const panel = useRef<HTMLDialogElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<BackgroundState>();
  const [notice, setNotice] = useState<TaskNotice>();
  const [error, setError] = useState('');
  const open = async (id: string) => {
    try {
      const run = await bridge.getRun(id);
      openRun(run);
      setNotice(undefined);
      setVisible(false);
    } catch (e) {
      setError(errorMessage(e));
      setVisible(true);
    }
  };
  useEffect(
    () =>
      bridge.onNotice((n) => {
        if (n.open) void open(n.id);
        else setNotice(n);
      }),
    [bridge, openRun],
  );
  // Only visibility changes may open the modal. Refreshing a notice can happen
  // before the browser delivers the native close event.
  useEffect(() => {
    const dialog = panel.current;
    if (visible && !dialog?.open) dialog?.showModal();
    if (!visible && dialog?.open) dialog.close();
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    function refresh() {
      void bridge
        .background()
        .then((s) => {
          if (alive) setState(s);
        })
        .catch((e) => {
          if (alive) setError(errorMessage(e));
        });
    }
    refresh();
    const id = setInterval(refresh, 1500);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [visible, bridge, notice]);
  const items = state?.runs ?? [];
  const active = items.filter((r) => !['completed', 'cancelled', 'failed'].includes(r.status));
  const recent = items.filter((r) => !active.includes(r));
  return (
    <>
      <button
        type="button"
        className="button ghost task-toggle"
        onClick={() => {
          setError('');
          setVisible(true);
        }}
      >
        <Activity size={16} />{zh ? '后台任务' : 'Background tasks'}
        {notice && <span className="task-dot" />}
      </button>
      {notice && (
        <button type="button" className="notice-link" onClick={() => void open(notice.id)} aria-live="polite">
          {notice.id.slice(0, 6)} · {t.statuses[notice.status]}
        </button>
      )}
      <dialog
        ref={panel}
        className="settings-dialog task-dialog"
        aria-labelledby="tasks-title"
        onCancel={(event) => {
          event.preventDefault();
          setVisible(false);
        }}
      >
        <header className="settings-header">
          <h2 id="tasks-title">{zh ? '后台任务' : 'Background tasks'}</h2>
          <button type="button" className="icon-button" aria-label={t.close} onClick={() => setVisible(false)}>
            ×
          </button>
        </header>
        <div className="settings-content">
          <label className="checkbox-setting">
            <input
              type="checkbox"
              checked={!!state?.notify}
              disabled={!state?.supported}
              onChange={(e) =>
                void bridge
                  .background(e.target.checked)
                  .then(setState)
                  .catch((err) => setError(errorMessage(err)))
              }
            />
            {zh ? '本次会话启用系统通知' : 'System notifications for this session'}
          </label>
          <p className="muted small">
            {zh
              ? '有本机桌面任务时关闭窗口会最小化。退出应用后任务停止，重启后需手动恢复。'
              : 'Closing the window minimizes it while desktop tasks are active. Quitting stops execution. Resume manually after a restart.'}
          </p>
          {error && <p role="alert">{error}</p>}
          {[active, recent].map((group, i) => (
            <section key={i}>
              <h3>
                {i ? (zh ? '最近结束' : 'Recently finished') : zh ? '正在执行与待办' : 'Active and pending'} · {group.length}
              </h3>
              {group.map((r) => (
                <button type="button" key={r.id} className="task-item" onClick={() => void open(r.id)}>
                  <span>{r.goal}</span>
                  <small>
                    {r.id.slice(0, 8)} · {t.statuses[r.status]}
                  </small>
                </button>
              ))}
            </section>
          ))}
        </div>
      </dialog>
    </>
  );
}
