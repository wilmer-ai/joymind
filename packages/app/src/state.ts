import type { NormalizedError, RunEvent, RunSnapshot, RunStatus } from '@joymind/core';

export interface RunState {
  snapshot?: RunSnapshot;
  events: RunEvent[];
  seenSeq: Record<number, true>;
  error?: string | undefined;
}

export interface AppState {
  runs: Record<string, RunState>;
  selectedRunId?: string;
  history: RunSnapshot[];
  historyHasMore: boolean;
}

export const initialAppState: AppState = { runs: {}, history: [], historyHasMore: false };

export type AppAction =
  | { type: 'select'; runId: string }
  | { type: 'snapshot'; snapshot: RunSnapshot }
  | { type: 'events'; events: RunEvent[]; historical?: boolean }
  | { type: 'forget'; ids: string[] }
  | { type: 'event'; event: RunEvent }
  | { type: 'history'; runs: RunSnapshot[]; hasMore: boolean; append: boolean }
  | { type: 'runError'; runId: string; message: string };

const eventStatuses: Record<string, RunStatus> = {
  'run.started': 'running',
  'input.requested': 'waiting_for_input',
  'message.user': 'running',
  'run.paused': 'paused',
  'run.resumed': 'running',
  'run.cancelled': 'cancelled',
  'run.completed': 'completed',
  'run.failed': 'failed',
  'run.interrupted': 'interrupted',
  'tool.approval_required': 'waiting_for_approval',
  'approval.approved': 'running',
  'approval.rejected': 'running',
};

function mergeHistory(history: RunSnapshot[], snapshot: RunSnapshot): RunSnapshot[] {
  const exists = history.some((run) => run.id === snapshot.id);
  const next = exists
    ? history.map((run) => (run.id === snapshot.id && run.version <= snapshot.version ? snapshot : run))
    : [...history, snapshot];
  return next.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function snapshotFromEvent(snapshot: RunSnapshot, event: RunEvent): RunSnapshot {
  const status = eventStatuses[event.type];
  let error: NormalizedError | undefined;
  if (event.type === 'run.failed') {
    const payload = event.payload as { error?: NormalizedError };
    error = payload.error;
  }
  if (event.type === 'budget.updated') return { ...snapshot, usage: (event.payload as { usage: RunSnapshot['usage'] }).usage };
  if (!status && !error) return snapshot;
  return {
    ...snapshot,
    ...(status ? { status } : {}),
    ...(error ? { error } : {}),
    ...(status && ['completed', 'failed', 'cancelled'].includes(status) ? { finishedAt: event.occurredAt } : {}),
  };
}

export function appReducer(state: AppState, action: AppAction): AppState {
  if (action.type === 'select') {
    const selected = state.runs[action.runId];
    return { ...state, selectedRunId: action.runId, runs: selected ? { [action.runId]: selected } : {} };
  }

  if (action.type === 'history') {
    const byId = new Map(state.history.map((run) => [run.id, run]));
    for (const run of action.runs) {
      const previous = byId.get(run.id);
      if (!previous || previous.version <= run.version) byId.set(run.id, run);
    }
    const history = action.append ? [...byId.values()] : action.runs;
    return {
      ...state,
      history: history.sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
      historyHasMore: action.hasMore,
    };
  }

  if (action.type === 'snapshot') {
    const { snapshot } = action;
    const previous = state.runs[snapshot.id] ?? { events: [], seenSeq: {} };
    if (previous.snapshot && previous.snapshot.version > snapshot.version) return state;
    return {
      ...state,
      runs: { ...state.runs, [snapshot.id]: { ...previous, snapshot, error: undefined } },
      history: mergeHistory(state.history, snapshot),
    };
  }

  if (action.type === 'runError') {
    const previous = state.runs[action.runId] ?? { events: [], seenSeq: {} };
    return {
      ...state,
      runs: { ...state.runs, [action.runId]: { ...previous, error: action.message } },
    };
  }

  if (action.type === 'forget') {
    const runs = { ...state.runs };
    for (const id of action.ids) delete runs[id];
    return {
      ...state,
      runs,
      selectedRunId: action.ids.includes(state.selectedRunId ?? '') ? '' : (state.selectedRunId ?? ''),
      history: state.history.filter((r) => !action.ids.includes(r.id)),
    };
  }
  const incoming = action.type === 'event' ? [action.event] : action.events;
  const id = incoming[0]?.runId;
  if (!id) return state;
  const previous = state.runs[id] ?? { events: [], seenSeq: {} };
  const seenSeq = { ...previous.seenSeq };
  const fresh = incoming
    .filter((e) => {
      if (e.runId !== id || !Number.isSafeInteger(e.seq) || e.seq < 1 || seenSeq[e.seq]) return false;
      seenSeq[e.seq] = true;
      return true;
    })
    .sort((a, b) => a.seq - b.seq);
  if (!fresh.length) return state;
  const last = previous.events.at(-1)?.seq ?? 0;
  const events = fresh[0]!.seq > last ? previous.events.concat(fresh) : fresh.concat(previous.events).sort((a, b) => a.seq - b.seq);
  let snapshot = previous.snapshot;
  if (action.type !== 'events' || !action.historical)
    for (const event of fresh) {
      if (snapshot && event.seq > last) snapshot = snapshotFromEvent(snapshot, event);
    }
  const nextRun: RunState = { ...previous, ...(snapshot ? { snapshot } : {}), events, seenSeq };
  return { ...state, runs: { ...state.runs, [id]: nextRun }, ...(snapshot ? { history: mergeHistory(state.history, snapshot) } : {}) };
}
