import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, BookOpenText, FolderTree, ListChecks, X } from 'lucide-react';
import type { RunReport } from '@joymind/core';
import { useI18n } from './i18n';
import { errorMessage, type JoymindBridge } from './bridge';
import { formatJson } from './run-view';

export function QuickStart({ insert, remaining }: { insert: (text: string) => void; remaining: number }) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const examples = [
    { icon: FolderTree, title: zh ? '梳理项目结构' : 'Explore the project', prompt: t.exampleReview },
    { icon: ListChecks, title: zh ? '排查测试缺口' : 'Check test coverage', prompt: t.exampleTests },
    { icon: BookOpenText, title: zh ? '检查文档' : 'Review documentation', prompt: t.exampleReadme },
  ];
  return (
    <section className="quick-start">
      <h3>{t.exampleTitle}</h3>
      <div className="example-list">
        {examples.map(({ icon: Icon, title, prompt }) => (
          <button key={title} type="button" disabled={prompt.length > remaining} onClick={() => insert(prompt)}>
            <span className="example-icon">
              <Icon size={17} />
            </span>
            <strong>{title}</strong>
            <ArrowUpRight className="example-arrow" size={15} />
            <span className="example-prompt">{prompt}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function TaskDialog({
  title,
  alert,
  close,
  children,
}: {
  title: string;
  alert?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      role={alert ? 'alertdialog' : 'dialog'}
      className="settings-dialog task-dialog"
      aria-label={title}
      onCancel={close}
    >
      <header className="settings-header">
        <h2>{title}</h2>
        <button type="button" className="icon-button" aria-label={t.close} onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="settings-content">{children}</div>
    </dialog>
  );
}

export function ReportDialog({ bridge, runId, close }: { bridge: JoymindBridge; runId: string; close: () => void }) {
  const { locale, t } = useI18n();
  const zh = locale === 'zh-CN';
  const [data, setData] = useState<RunReport>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void bridge
      .report(runId || undefined)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [bridge, runId]);
  const rate = (n: number | null) => (n == null ? '—' : n.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }));
  const rows =
    data &&
    ([
      [zh ? '任务总数' : 'Total runs', data.runs],
      [t.statuses.completed, data.completed],
      [zh ? '成功率' : 'Success rate', rate(data.successRate)],
      [zh ? '模型请求' : 'Model requests', data.requests],
      [zh ? '工具调用' : 'Tool calls', data.usage.toolCalls],
      [zh ? '审批通过率' : 'Approval rate', rate(data.approvalRate)],
      [zh ? '输入 Token' : 'Input tokens', data.usage.usageUnknown ? '—' : data.usage.inputTokens],
      [zh ? '输出 Token' : 'Output tokens', data.usage.usageUnknown ? '—' : data.usage.outputTokens],
      [zh ? '重试次数' : 'Retries', data.retries],
    ] as const);
  return (
    <TaskDialog title={runId ? t.runStats : t.localStats} close={close}>
      {error ? (
        <p role="alert" className="error-text">
          {error}
        </p>
      ) : rows ? (
        <>
          <dl className="stats-grid">
            {rows.map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value.toLocaleString(locale)}</dd>
              </div>
            ))}
          </dl>
          <details>
            <summary>{zh ? '查看原始数据' : 'View raw data'}</summary>
            <pre>{formatJson(data)}</pre>
          </details>
        </>
      ) : (
        <p role="status">{t.loading}</p>
      )}
    </TaskDialog>
  );
}
