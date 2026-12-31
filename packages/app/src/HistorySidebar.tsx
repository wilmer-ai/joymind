import { useEffect, useRef, useState } from 'react';
import {
  Ban,
  ChartNoAxesColumn,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleX,
  Clock3,
  Folder,
  Inbox,
  KeyRound,
  ListFilter,
  LoaderCircle,
  MessageCircleQuestion,
  MessagesSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldQuestion,
  Trash2,
} from 'lucide-react';
import type { RunSnapshot, RunStatus } from '@joymind/core';
import type { JoymindBridge } from './bridge';
import { useI18n } from './i18n';

const icons = {
  queued: Clock3,
  running: LoaderCircle,
  waiting_for_approval: ShieldQuestion,
  waiting_for_input: MessageCircleQuestion,
  completed: CircleCheck,
  failed: CircleX,
  paused: CirclePause,
  cancelled: Ban,
  interrupted: CircleAlert,
} satisfies Record<RunStatus, typeof CircleCheck>;

export const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';

export interface HistoryFilter {
  query: string;
  status: RunStatus | '';
}

type Props = {
  hidden: boolean;
  show: () => void;
  navigation: Awaited<ReturnType<JoymindBridge['navigation']>>;
  folder: string;
  session: string;
  selectFolder: (id: string) => void;
  selectSession: (id: string) => void;
  deleteSession: () => void;
  newSession: () => void;
  filter: HistoryFilter;
  setFilter: (filter: HistoryFilter) => void;
  loading: boolean;
  runs: RunSnapshot[];
  hasMore: boolean;
  selected: string | undefined;
  openRun: (run: RunSnapshot) => void;
  refresh: (append?: boolean) => void;
  stats: () => void;
  settings: () => void;
};

export function HistorySidebar({
  hidden,
  show,
  navigation,
  folder,
  session,
  selectFolder,
  selectSession,
  deleteSession,
  newSession,
  filter,
  setFilter,
  loading,
  runs,
  hasMore,
  selected,
  openRun,
  refresh,
  stats,
  settings,
}: Props) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const [text, setText] = useState(filter.query);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const workspace = navigation.workspaces.find((w) => w.id === folder);
  const sessions = navigation.sessions.filter((s) => !folder || s.workspaceId === folder).reverse();
  const filtered = !!(text.trim() || filter.status);
  useEffect(() => {
    if (text.trim() === filter.query) return;
    const timer = setTimeout(() => setFilter({ ...filter, query: text.trim() }), text ? 160 : 0);
    return () => clearTimeout(timer);
  }, [text, filter, setFilter]);
  useEffect(() => {
    list.current?.scrollTo(0, 0);
  }, [folder, session, filter]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((!e.ctrlKey && !e.metaKey) || e.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      show();
      requestAnimationFrame(() => {
        search.current?.focus();
        search.current?.select();
      });
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [show]);

  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const days = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const times = new Intl.DateTimeFormat(locale, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  function historyDay(run: RunSnapshot) {
    const date = new Date(run.createdAt);
    if (date.toDateString() === today.toDateString()) return zh ? '今天' : 'Today';
    if (date.toDateString() === yesterday.toDateString()) return zh ? '昨天' : 'Yesterday';
    return date.getFullYear() === today.getFullYear() ? days.format(date) : date.toLocaleDateString(locale);
  }
  const groups = new Map<string, RunSnapshot[]>();
  for (const run of runs) {
    const key = historyDay(run);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(run);
  }

  return (
    <aside className="sidebar" id="history-sidebar" hidden={hidden}>
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          J
        </div>
        <h1>Joymind</h1>
      </div>
      <button className="button primary new-session" type="button" onClick={newSession}>
        <Plus size={17} />
        {zh ? '新会话' : 'New session'}
        <kbd aria-hidden="true">{modifier} N</kbd>
      </button>
      <div className="history-navigation">
        <label className="search-field">
          <Search size={15} />
          <input
            ref={search}
            type="search"
            maxLength={200}
            aria-label={t.searchHistory}
            placeholder={t.searchHistory}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {!text && <kbd aria-hidden="true">{modifier} K</kbd>}
        </label>
        <label className="history-select">
          <Folder size={15} />
          <select
            aria-label={zh ? '历史工作区' : 'History workspace'}
            title={workspace?.rootPath}
            value={folder}
            onChange={(e) => selectFolder(e.target.value)}
          >
            <option value="">{zh ? '全部工作区' : 'All workspaces'}</option>
            {navigation.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.rootPath}
              </option>
            ))}
          </select>
        </label>
        <div className="session-picker">
          <label className="history-select">
            <MessagesSquare size={15} />
            <select
              aria-label={zh ? '会话' : 'Session'}
              title={sessions.find((s) => s.id === session)?.title}
              value={session}
              onChange={(e) => selectSession(e.target.value)}
            >
              <option value="">{zh ? '全部会话' : 'All sessions'}</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} · {s.id.slice(0, 6)}
                </option>
              ))}
            </select>
          </label>
          {session && (
            <button
              type="button"
              className="icon-button danger-text"
              aria-label={t.deleteSession}
              title={t.deleteSession}
              onClick={deleteSession}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      </div>
      <div className="history-heading">
        <h2>{t.history}</h2>
        <label className="status-filter">
          <ListFilter size={14} />
          <select
            aria-label={t.status}
            value={filter.status}
            title={filter.status ? t.statuses[filter.status] : t.allStatuses}
            onChange={(e) => setFilter({ ...filter, status: e.target.value as HistoryFilter['status'] })}
          >
            <option value="">{t.allStatuses}</option>
            {Object.entries(t.statuses).map(([key, label]) => (
              <option key={key} label={label} value={key} />
            ))}
          </select>
        </label>
        <button
          type="button"
          className="icon-button"
          title={t.refresh}
          aria-label={t.refresh}
          disabled={loading}
          onClick={() => refresh()}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="history-list" ref={list} aria-busy={loading}>
        {!runs.length && (
          <div className="history-empty" role="status">
            <Inbox size={22} />
            {loading ? t.loading : filtered ? t.noMatches : t.emptyHistory}
            {!loading && filtered && (
              <button
                className="button ghost small-button"
                onClick={() => {
                  setText('');
                  setFilter({ status: '', query: '' });
                }}
              >
                {zh ? '清除搜索和状态' : 'Clear search and status'}
              </button>
            )}
          </div>
        )}
        {Array.from(groups, ([day, items]) => (
          <section key={day}>
            <h3>{day}</h3>
            {items.map((run) => {
              const Icon = icons[run.status];
              const stamp = new Date(run.createdAt);
              return (
                <button
                  type="button"
                  key={run.id}
                  className="history-item"
                  onClick={() => openRun(run)}
                  aria-current={selected === run.id ? 'true' : undefined}
                  title={run.goal + '\n' + t.statuses[run.status] + ' · ' + stamp.toLocaleString(locale)}
                >
                  <Icon className={'history-status status-' + run.status} aria-label={t.statuses[run.status]} size={15} />
                  <span>{run.goal}</span>
                  <time dateTime={run.createdAt}>{times.format(stamp)}</time>
                </button>
              );
            })}
          </section>
        ))}
        {hasMore && (
          <button type="button" className="button ghost load-more" disabled={loading} onClick={() => refresh(true)}>
            {t.loadMore}
          </button>
        )}
      </div>
      <footer className="sidebar-footer">
        <button type="button" onClick={stats}>
          <ChartNoAxesColumn size={16} />
          {t.localStats}
        </button>
        <button type="button" onClick={settings}>
          <KeyRound size={16} />
          {t.providerSettings}
        </button>
        <div>
          <ShieldCheck size={13} />
          {t.localData}
        </div>
      </footer>
    </aside>
  );
}
