import { existsSync, mkdirSync, lstatSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { inspectDatabase, snapshot, schemaVersion } from './backup.js';
import { JoymindError } from '@joymind/core';
import type {
  Approval,
  GraphState,
  Task,
  Artifact,
  HistoryTarget,
  HistoryPreview,
  NewRunEvent,
  NormalizedError,
  RunCommand,
  RunEvent,
  RunSnapshot,
  RunStore,
  Session,
  ToolCallRecord,
  ToolResult,
  Workspace,
} from '@joymind/core';
import { conflict, notFound } from './errors.js';

interface Migration {
  version: number;
  sql: string;
}

interface JsonEnvelope<T> {
  schemaVersion: number;
  value: T;
}

interface WorkspaceRow {
  id: string;
  name: string;
  root_path: string;
  created_at: string;
  last_opened_at: string;
}

interface SessionRow {
  id: string;
  workspace_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  session_id: string;
  workspace_id: string;
  parent_run_id: string | null;
  root_run_id: string;
  agent_definition_id: string;
  mode: RunSnapshot['mode'];
  permission_mode: RunSnapshot['permissionMode'];
  goal: string;
  status: RunSnapshot['status'];
  version: number;
  budget_json: string;
  usage_json: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
  finish_reason: string | null;
  error_json: string | null;
}

interface EventRow {
  id: string;
  run_id: string;
  seq: number;
  type: string;
  actor: RunEvent['actor'];
  payload_json: string;
  occurred_at: string;
  correlation_id: string | null;
  causation_id: string | null;
}

interface ToolCallRow {
  id: string;
  run_id: string;
  tool_name: string;
  status: ToolCallRecord['status'];
  arguments_json: string;
  result_json: string | null;
  created_at: string;
  updated_at: string;
}

interface ApprovalRow {
  id: string;
  run_id: string;
  tool_call_id: string;
  decision: Approval['decision'];
  scope: string;
  expires_at: string | null;
  created_at: string;
  decided_at: string | null;
  reason: string | null;
}

interface ArtifactRow {
  id: string;
  run_id: string;
  kind: string;
  path: string;
  mime: string;
  size: number;
  checksum: string;
  created_at: string;
}

const migrations: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        parent_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
        root_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        agent_definition_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        version INTEGER NOT NULL,
        budget_json TEXT NOT NULL,
        usage_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        finish_reason TEXT,
        error_json TEXT
      );
      CREATE TABLE run_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        actor TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        correlation_id TEXT,
        causation_id TEXT,
        UNIQUE (run_id, seq)
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content_ref TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE tool_calls (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        status TEXT NOT NULL,
        arguments_json TEXT NOT NULL,
        result_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        tool_call_id TEXT NOT NULL REFERENCES tool_calls(id) ON DELETE CASCADE,
        decision TEXT NOT NULL,
        scope TEXT NOT NULL,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        decided_at TEXT,
        reason TEXT
      );
      CREATE TABLE artifacts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        path TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        checksum TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE commands (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        command_id TEXT NOT NULL,
        command_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, command_id)
      );
      CREATE INDEX idx_sessions_workspace_id ON sessions(workspace_id);
      CREATE INDEX idx_runs_session_id ON runs(session_id);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE INDEX idx_runs_parent_run_id ON runs(parent_run_id);
      CREATE INDEX idx_tool_calls_run_id ON tool_calls(run_id);
      CREATE INDEX idx_approvals_run_id ON approvals(run_id);
      CREATE INDEX idx_artifacts_run_id ON artifacts(run_id);
    `,
  },
  {
    version: 3,
    sql: "ALTER TABLE runs ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'ask';",
  },
  {
    version: 4,
    sql: `CREATE TABLE owners (run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, pid INTEGER NOT NULL, token TEXT NOT NULL);
      CREATE TABLE inbox (run_id TEXT REFERENCES runs(id) ON DELETE CASCADE, id TEXT, body TEXT NOT NULL,
        token TEXT NOT NULL, expires INTEGER NOT NULL, error TEXT, PRIMARY KEY(run_id,id));`,
  },
  {
    version: 5,
    sql: 'CREATE INDEX idx_runs_workspace_created ON runs(workspace_id, created_at DESC, id DESC); CREATE INDEX idx_runs_created ON runs(created_at DESC, id DESC);',
  },
  {
    version: 6,
    sql: `CREATE TABLE library (
      category TEXT NOT NULL CHECK(category IN ('extension','memory','template')),
      scope TEXT NOT NULL, id TEXT NOT NULL, revision TEXT NOT NULL,
      content TEXT NOT NULL, expires INTEGER, PRIMARY KEY(category,scope,id)
    );
    CREATE INDEX idx_library_expiry ON library(expires) WHERE expires IS NOT NULL;`,
  },
  {
    version: 7,
    sql: `CREATE TABLE tasks(
     root_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     id TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL,
     PRIMARY KEY(root_id,id)
   );
   CREATE INDEX idx_runs_root ON runs(root_run_id);
   CREATE INDEX idx_tasks_state ON tasks(root_id,status);`,
  },
];

function encodeJson(value: unknown): string {
  return JSON.stringify({ schemaVersion: 1, value });
}

function decodeJson<T>(json: string): T {
  return (JSON.parse(json) as JsonEnvelope<T>).value;
}

function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.root_path,
    createdAt: row.created_at,
    lastOpenedAt: row.last_opened_at,
  };
}

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRun(row: RunRow): RunSnapshot {
  return {
    id: row.id,
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    rootRunId: row.root_run_id,
    agentDefinitionId: row.agent_definition_id,
    mode: row.mode,
    permissionMode: row.permission_mode,
    goal: row.goal,
    status: row.status,
    version: row.version,
    budget: decodeJson<RunSnapshot['budget']>(row.budget_json),
    usage: decodeJson<RunSnapshot['usage']>(row.usage_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.parent_run_id === null ? {} : { parentRunId: row.parent_run_id }),
    ...(row.started_at === null ? {} : { startedAt: row.started_at }),
    ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
    ...(row.finish_reason === null ? {} : { finishReason: row.finish_reason }),
    ...(row.error_json === null ? {} : { error: decodeJson<NormalizedError>(row.error_json) }),
  };
}

function toEvent(row: EventRow): RunEvent {
  return {
    id: row.id,
    runId: row.run_id,
    seq: row.seq,
    type: row.type,
    actor: row.actor,
    payload: decodeJson(row.payload_json),
    occurredAt: row.occurred_at,
    ...(row.correlation_id === null ? {} : { correlationId: row.correlation_id }),
    ...(row.causation_id === null ? {} : { causationId: row.causation_id }),
  };
}

function toToolCall(row: ToolCallRow): ToolCallRecord {
  return {
    id: row.id,
    runId: row.run_id,
    toolName: row.tool_name,
    status: row.status,
    arguments: decodeJson(row.arguments_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.result_json === null ? {} : { result: decodeJson<ToolResult>(row.result_json) }),
  };
}

function toApproval(row: ApprovalRow): Approval {
  return {
    id: row.id,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    decision: row.decision,
    scope: row.scope,
    ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    createdAt: row.created_at,
    ...(row.decided_at === null ? {} : { decidedAt: row.decided_at }),
    ...(row.reason === null ? {} : { reason: row.reason }),
  };
}

function toArtifact(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    runId: row.run_id,
    kind: row.kind,
    path: row.path,
    mime: row.mime,
    size: row.size,
    checksum: row.checksum,
    createdAt: row.created_at,
  };
}

type LibraryCategory='extension'|'memory'|'template';
interface LibraryItem {id:string; revision:string; content:string; expires:number|null}

export class SqliteRunStore implements RunStore {
  private readonly db: Database.Database;

  private readonly directory: string | undefined;
  private readonly outputs = new Map<string, string>();

  readonly migrationBackup: string | undefined;

  constructor(filename = ':memory:') {
    this.directory = filename === ':memory:' ? undefined : resolve(filename) + '.artifacts';
    const existing = this.directory && existsSync(filename);
    if (existing && !lstatSync(filename).size) throw new Error('Empty existing database. Original retained.');
    this.db = new Database(filename);
    try {
      this.db.pragma('busy_timeout = 5000');
      this.db.pragma('foreign_keys = ON');
      const version = this.db.transaction(() => inspectDatabase(this.db)).deferred();
      if (existing && !version) throw new Error('Unrecognized existing database');
      if (version < schemaVersion) this.migrationBackup = this.migrate(filename);
      if (this.db.pragma('journal_mode', { simple: true }) !== 'wal') this.db.pragma('journal_mode = WAL');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  library(category: LibraryCategory, scope: string): LibraryItem[] {
    const now = Date.now();
    const expired = this.db.prepare('SELECT 1 FROM library WHERE expires <= ? LIMIT 1').get(now);
    if (expired) this.db.prepare('DELETE FROM library WHERE expires <= ?').run(now);
    return this.db
      .prepare('SELECT id,revision,content,expires FROM library WHERE category=? AND scope=? ORDER BY id')
      .all(category, scope) as LibraryItem[];
  }

  // Compare inside the write transaction. A stale editor cannot resurrect a removed item.
  saveLibrary(
    category: LibraryCategory,
    scope: string,
    id: string,
    expected: string | null,
    content: string | null,
    expires: number | null = null,
  ) {
    return this.db
      .transaction(() => {
        const items = this.library(category, scope);
        const current = items.find((i) => i.id === id);
        if ((current?.revision ?? null) !== expected) throw Error('Version conflict. Refresh and try again.');
        if (content === null) {
          this.db.prepare('DELETE FROM library WHERE category=? AND scope=? AND id=?').run(category, scope, id);
          return;
        }
        if (!current && items.length >= 32) throw Error('Library limit reached');
        if (Buffer.byteLength(content) > 196608) throw Error('Library entry too large');
        this.db
          .prepare('INSERT OR REPLACE INTO library(category,scope,id,revision,content,expires) VALUES(?,?,?,?,?,?)')
          .run(category, scope, id, randomUUID(), content, expires);
      })
      .immediate();
  }

  async listWorkspaces() {
    return (this.db.prepare('SELECT * FROM workspaces ORDER BY last_opened_at DESC').all() as WorkspaceRow[]).map(toWorkspace);
  }

  async listSessionRuns(id: string) {
    return (this.db.prepare('SELECT * FROM runs WHERE session_id=? ORDER BY created_at DESC,rowid DESC').all(id) as RunRow[]).map(toRun);
  }

  backgroundRuns(): RunSnapshot[] {
    const current = this.db.prepare("SELECT * FROM runs WHERE status IN ('queued','running','waiting_for_input','waiting_for_approval','paused','interrupted') ORDER BY updated_at DESC").all() as RunRow[];
    const recent = this.db.prepare("SELECT * FROM runs WHERE status IN ('completed','failed','cancelled') ORDER BY updated_at DESC LIMIT 8").all() as RunRow[];
    return [...current,...recent].map(toRun);
  }

  async listPage(
    limit: number,
    offset: number,
    sessionId?: string,
    workspaceId?: string,
    filters: { status?: RunSnapshot['status'] | undefined; query?: string | undefined } = {},
  ) {
    const { status, query } = filters;
    const conditions: string[] = [];
    const params: string[] = [];
    if (sessionId) {
      conditions.push('session_id = ?');
      params.push(sessionId);
    }
    if (workspaceId) {
      conditions.push('workspace_id = ?');
      params.push(workspaceId);
    }
    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    if (query) {
      conditions.push('(instr(lower(goal), lower(?)) OR instr(lower(id), lower(?)))');
      params.push(query, query);
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    const rows = this.db.prepare(`SELECT * FROM runs ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);
    return (rows as RunRow[]).map(toRun);
  }

  tail(id: string, before = Number.MAX_SAFE_INTEGER, limit = 200) {
    return (
      this.db.prepare('SELECT * FROM run_events WHERE run_id=? AND seq<? ORDER BY seq DESC LIMIT ?').all(id, before, limit) as EventRow[]
    )
      .reverse()
      .map(toEvent);
  }

  private managed(id: string) {
    if (!this.directory || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid artifact location');
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(this.directory).isDirectory()) throw new Error('Unsafe artifact directory');
    return join(this.directory, id);
  }

  async saveOutput(runId: string, source: string, text: string): Promise<Artifact> {
    const id = randomUUID();
    const artifact: Artifact = {
      id,
      runId,
      kind: 'output/' + source,
      path: 'managed/' + id,
      mime: 'text/plain',
      size: Buffer.byteLength(text),
      checksum: createHash('sha256').update(text).digest('hex'),
      createdAt: new Date().toISOString(),
    };
    if (this.directory) writeFileSync(this.managed(id), text, { mode: 0o600, flag: 'wx' });
    else this.outputs.set(id, text);
    try {
      await this.createArtifact(artifact);
    } catch (error) {
      this.removeOutput(id);
      throw error;
    }
    return artifact;
  }

  readOutput(id: string) {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id=?').get(id) as ArtifactRow | undefined;
    if (!row || row.path !== 'managed/' + id) throw new Error('Artifact unavailable');
    let text = this.outputs.get(id);
    if (this.directory) {
      const location = this.managed(id);
      const stat = lstatSync(location);
      if (!stat.isFile() || stat.size !== row.size || stat.size > 1048576) throw new Error('Invalid artifact');
      text = readFileSync(location, 'utf8');
    }
    if (text === undefined || createHash('sha256').update(text).digest('hex') !== row.checksum)
      throw new Error('Artifact checksum mismatch');
    return { artifact: toArtifact(row), text };
  }

  private removeOutput(id: string) {
    if (this.directory) {
      try {
        unlinkSync(this.managed(id));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    } else this.outputs.delete(id);
  }

  previewHistory(target: HistoryTarget): HistoryPreview {
    const rows = (
      target.kind === 'session'
        ? this.db.prepare('SELECT * FROM runs WHERE session_id=? ORDER BY id').all(target.id)
        : [this.requireRun(target.id)]
    ) as RunRow[];
    if (target.kind === 'session') this.requireSession(target.id);
    const runs = rows.map((r) => r.id);
    const artifacts = rows.flatMap((row) =>
      (this.db.prepare('SELECT * FROM artifacts WHERE run_id=? ORDER BY id').all(row.id) as ArtifactRow[]).map(toArtifact),
    );
    const bytes = artifacts.reduce((sum, item) => sum + item.size, 0);
    const revision = createHash('sha256')
      .update(JSON.stringify([target, rows.map((row) => [row.id, row.version]), artifacts]))
      .digest('hex');
    // Logical payload bytes only. SQLite may keep free pages for future runs.
    const sizes = this.db.prepare(`SELECT
      (SELECT coalesce(sum(length(cast(payload_json as blob))),0) FROM run_events WHERE run_id=@id) +
      (SELECT coalesce(sum(length(cast(arguments_json as blob))+coalesce(length(cast(result_json as blob)),0)),0) FROM tool_calls WHERE run_id=@id) +
      (SELECT coalesce(sum(length(cast(command_json as blob))),0) FROM commands WHERE run_id=@id) AS bytes`);
    const recordBytes = runs.reduce((sum, id) => sum + (sizes.get({ id }) as { bytes: number }).bytes, 0);
    return { runs, artifacts, bytes, recordBytes, revision };
  }

  deleteHistory(target: HistoryTarget, revision: string) {
    const removed = this.db
      .transaction(() => {
        const preview = this.previewHistory(target);
        if (revision !== preview.revision) throw new Error('History changed. Preview again.');
        for (const id of preview.runs) {
          const row = this.requireRun(id);
          if (
            !['completed', 'failed', 'cancelled', 'interrupted'].includes(row.status) ||
            this.db.prepare('SELECT 1 FROM owners WHERE run_id=?').get(id)
          )
            throw new Error('Run is active');
          if (row.parent_run_id && !preview.runs.includes(row.root_run_id))
            throw Error('Delete the supervisor session to preserve the audit chain');
          const children = this.db.prepare('SELECT id FROM runs WHERE parent_run_id=? OR root_run_id=?').all(id, id) as {
            id: string;
          }[];
          if (children.some((c) => !preview.runs.includes(c.id))) throw new Error('Other runs depend on this history');
        }
        if (target.kind === 'session') this.db.prepare('DELETE FROM sessions WHERE id=?').run(target.id);
        else this.db.prepare('DELETE FROM runs WHERE id=?').run(target.id);
        return preview;
      })
      .immediate();
    for (const item of removed.artifacts) if (item.path === 'managed/' + item.id) this.removeOutput(item.id);
    return removed;
  }

  async createWorkspace(rootPath: string, name?: string): Promise<Workspace> {
    const now = new Date().toISOString();
    const workspace: Workspace = {
      id: randomUUID(),
      name: name ?? rootPath,
      rootPath,
      createdAt: now,
      lastOpenedAt: now,
    };
    this.db
      .prepare(
        `
      INSERT INTO workspaces (id, name, root_path, created_at, last_opened_at)
      VALUES (?, ?, ?, ?, ?)
    `,
      )
      .run(workspace.id, workspace.name, workspace.rootPath, workspace.createdAt, workspace.lastOpenedAt);
    return workspace;
  }

  async getWorkspace(id: string): Promise<Workspace> {
    return toWorkspace(this.requireWorkspace(id));
  }

  async createSession(workspaceId: string, title: string): Promise<Session> {
    return this.insertSession(randomUUID(), workspaceId, title);
  }

  private insertSession(id: string, workspaceId: string, title: string): Session {
    this.requireWorkspace(workspaceId);
    const now = new Date().toISOString();
    const session: Session = { id, workspaceId, title, createdAt: now, updatedAt: now };
    this.db
      .prepare(
        `
      INSERT INTO sessions (id, workspace_id, title, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `,
      )
      .run(session.id, session.workspaceId, session.title, session.createdAt, session.updatedAt);
    return session;
  }

  async getSession(id: string): Promise<Session> {
    return toSession(this.requireSession(id));
  }

  async listSessions(workspaceId?: string): Promise<Session[]> {
    const rows =
      workspaceId === undefined
        ? (this.db.prepare('SELECT * FROM sessions ORDER BY created_at, id').all() as SessionRow[])
        : (this.db.prepare('SELECT * FROM sessions WHERE workspace_id = ? ORDER BY created_at, id').all(workspaceId) as SessionRow[]);
    return rows.map(toSession);
  }

  private readonly token = randomUUID();

  claim(id: string, version: number): boolean {
    return this.db
      .transaction(() => {
        if (this.requireRun(id).version !== version) return false;
        const row = this.db.prepare('SELECT pid FROM owners WHERE run_id=?').get(id) as { pid: number } | undefined;
        if (row) {
          try {
            process.kill(row.pid, 0);
            return false;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false;
          }
        }
        this.db.prepare('INSERT OR REPLACE INTO owners VALUES(?,?,?)').run(id, process.pid, this.token);
        this.db.prepare('DELETE FROM inbox WHERE run_id=?').run(id);
        return true;
      })
      .immediate();
  }

  settling(id: string) {
    const owner = this.db.prepare('SELECT pid FROM owners WHERE run_id=?').get(id) as { pid: number } | undefined;
    if (!owner) return false;
    try {
      process.kill(owner.pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  release(id: string) {
    this.db.prepare('DELETE FROM owners WHERE run_id=? AND token=?').run(id, this.token);
  }

  async forward(id: string, command: RunCommand) {
    const expires = Date.now() + 5000;
    this.db
      .prepare('INSERT OR IGNORE INTO inbox(run_id,id,body,token,expires) SELECT run_id,?,?,token,? FROM owners WHERE run_id=?')
      .run(command.commandId, encodeJson(command), expires, id);
    while (!(await this.hasCommand(id, command.commandId))) {
      const row = this.db
        .prepare('SELECT error FROM inbox JOIN owners USING(run_id,token) WHERE run_id=? AND id=?')
        .get(id, command.commandId) as { error: string | null } | undefined;
      if (!row || row.error || Date.now() >= expires) {
        if (await this.hasCommand(id, command.commandId)) return;
        conflict(row?.error ?? 'Executor unavailable. Check run status before retrying.', { runId: id });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  incoming(id: string) {
    const row = this.db
      .prepare('SELECT body FROM inbox WHERE run_id=? AND token=? AND error IS NULL AND expires>? ORDER BY rowid LIMIT 1')
      .get(id, this.token, Date.now()) as { body: string } | undefined;
    return row ? decodeJson<RunCommand>(row.body) : undefined;
  }

  decline(id: string, command: RunCommand, error: string) {
    this.db.prepare('UPDATE inbox SET error=? WHERE run_id=? AND id=? AND token=?').run(error, id, command.commandId, this.token);
  }

  async startOwnedRun(run: RunSnapshot, events: NewRunEvent[], newSessionTitle?: string): Promise<void> {
    // Only synchronous operations inside the outer transaction. Nested writes use SQLite savepoints.
    this.db.transaction(() => {
      if (newSessionTitle !== undefined) this.insertSession(run.sessionId, run.workspaceId, newSessionTitle);
      this.insertRun(run, true);
      this.writeCommit(run.id, 0, { status: 'running', startedAt: run.createdAt }, events);
    }).immediate();
  }

  async createRun(run: RunSnapshot, owned = false): Promise<void> {
    this.insertRun(run, owned);
  }

  private insertRun(run: RunSnapshot, owned: boolean): void {
    const session = this.requireSession(run.sessionId);
    this.requireWorkspace(run.workspaceId);
    if (session.workspace_id !== run.workspaceId) {
      conflict('Run workspace does not match its session', { runId: run.id, sessionId: run.sessionId });
    }
    if (run.parentRunId !== undefined) {
      const parent = this.requireRun(run.parentRunId);
      if (
        parent.root_run_id !== run.rootRunId ||
        parent.workspace_id !== run.workspaceId ||
        parent.session_id !== run.sessionId ||
        parent.status !== 'running' ||
        parent.mode !== 'supervisor'
      )
        throw Error('Invalid parent run');
    } else if (run.rootRunId !== run.id) throw Error('Missing parent');
    if (run.rootRunId !== run.id) this.requireRun(run.rootRunId);
    this.asConflict(
      () =>
        this.db
          .transaction(() => {
            this.db
              .prepare(
                `
        INSERT INTO runs (
          id, session_id, workspace_id, parent_run_id, root_run_id, agent_definition_id,
          mode, permission_mode, goal, status, version, budget_json, usage_json, created_at, updated_at,
          started_at, finished_at, finish_reason, error_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
              )
              .run(
                run.id,
                run.sessionId,
                run.workspaceId,
                run.parentRunId ?? null,
                run.rootRunId,
                run.agentDefinitionId,
                run.mode,
                run.permissionMode,
                run.goal,
                run.status,
                run.version,
                encodeJson(run.budget),
                encodeJson(run.usage),
                run.createdAt,
                run.updatedAt,
                run.startedAt ?? null,
                run.finishedAt ?? null,
                run.finishReason ?? null,
                run.error === undefined ? null : encodeJson(run.error),
              );
            if (owned) this.db.prepare('INSERT INTO owners VALUES(?,?,?)').run(run.id, process.pid, this.token);
          })
          .immediate(),
      `Could not create run: ${run.id}`,
    );
  }

  tree(rootId: string) {
    return (this.db.prepare('SELECT * FROM runs WHERE root_run_id=? ORDER BY created_at,id').all(rootId) as RunRow[]).map(toRun);
  }
  graph(rootId: string): GraphState | undefined {
    const row = this.db
      .prepare("SELECT payload_json FROM run_events WHERE run_id=? AND type='supervisor.plan' ORDER BY seq DESC LIMIT 1")
      .get(rootId) as { payload_json: string } | undefined;
    if (!row) return;
    const tasks = this.db.prepare('SELECT body FROM tasks WHERE root_id=? ORDER BY rowid').all(rootId) as { body: string }[];
    return { ...decodeJson<Omit<GraphState, 'tasks'>>(row.payload_json), tasks: tasks.map((t) => decodeJson<Task>(t.body)) };
  }

  async getRun(id: string): Promise<RunSnapshot> {
    return toRun(this.requireRun(id));
  }

  async listRuns(limit?: number): Promise<RunSnapshot[]> {
    const normalizedLimit = this.normalizeLimit(limit);
    const rows =
      normalizedLimit === undefined
        ? (this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC, id DESC').all() as RunRow[])
        : (this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC, id DESC LIMIT ?').all(normalizedLimit) as RunRow[]);
    return rows.map(toRun);
  }

  async commit(
    runId: string,
    expectedVersion: number,
    patch: Partial<RunSnapshot>,
    newEvents: NewRunEvent[],
    command?: RunCommand,
    decision?: Approval,
  ): Promise<RunEvent[]> {
    return this.writeCommit(runId, expectedVersion, patch, newEvents, command, decision);
  }

  private writeCommit(
    runId: string,
    expectedVersion: number,
    patch: Partial<RunSnapshot>,
    newEvents: NewRunEvent[],
    command?: RunCommand,
    decision?: Approval,
  ): RunEvent[] {
    return this.asConflict(
      () =>
        this.db
          .transaction((): RunEvent[] => {
            const owner = this.db.prepare('SELECT token FROM owners WHERE run_id=?').get(runId) as { token: string } | undefined;
            if (owner && owner.token !== this.token) conflict('Another executor owns this run', { runId });
            if (command) {
              const queued = this.db.prepare('SELECT expires FROM inbox WHERE run_id=? AND id=?').get(runId, command.commandId) as
                { expires: number } | undefined;
              if (queued && queued.expires <= Date.now()) conflict('Command expired', { runId });
              this.db
                .prepare('INSERT INTO commands VALUES(?,?,?,?)')
                .run(runId, command.commandId, encodeJson(command), new Date().toISOString());
              this.db.prepare('DELETE FROM inbox WHERE run_id=? AND id=?').run(runId, command.commandId);
            }
            if (decision) {
              const result = this.db
                .prepare("UPDATE approvals SET decision=?,decided_at=?,reason=? WHERE id=? AND run_id=? AND decision='pending'")
                .run(decision.decision, decision.decidedAt ?? null, decision.reason ?? null, decision.id, runId);
              if (!result.changes) conflict('Stale approval', { runId });
            }
            const currentRow = this.requireRun(runId);
            if (currentRow.version !== expectedVersion) {
              conflict('Run version conflict', { runId, expectedVersion, actualVersion: currentRow.version });
            }
            const current = toRun(currentRow);
            const updated: RunSnapshot = {
              ...current,
              ...patch,
              id: current.id,
              version: current.version + 1,
              updatedAt: patch.updatedAt ?? new Date().toISOString(),
            };
            const result = this.db
              .prepare(
                `
        UPDATE runs SET
          session_id = ?, workspace_id = ?, parent_run_id = ?, root_run_id = ?,
          agent_definition_id = ?, mode = ?, permission_mode = ?, goal = ?, status = ?, version = ?,
          budget_json = ?, usage_json = ?, created_at = ?, updated_at = ?,
          started_at = ?, finished_at = ?, finish_reason = ?, error_json = ?
        WHERE id = ? AND version = ?
      `,
              )
              .run(
                updated.sessionId,
                updated.workspaceId,
                updated.parentRunId ?? null,
                updated.rootRunId,
                updated.agentDefinitionId,
                updated.mode,
                updated.permissionMode,
                updated.goal,
                updated.status,
                updated.version,
                encodeJson(updated.budget),
                encodeJson(updated.usage),
                updated.createdAt,
                updated.updatedAt,
                updated.startedAt ?? null,
                updated.finishedAt ?? null,
                updated.finishReason ?? null,
                updated.error === undefined ? null : encodeJson(updated.error),
                runId,
                expectedVersion,
              );
            if (result.changes !== 1) conflict('Run version conflict', { runId, expectedVersion });

            const sequence = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM run_events WHERE run_id = ?').get(runId) as {
              max_seq: number;
            };
            const occurredAt = new Date().toISOString();
            const committed = newEvents.map((event, index): RunEvent => ({
              id: randomUUID(),
              runId,
              seq: sequence.max_seq + index + 1,
              type: event.type,
              actor: event.actor,
              payload: event.payload,
              occurredAt,
              ...(event.correlationId === undefined ? {} : { correlationId: event.correlationId }),
              ...(event.causationId === undefined ? {} : { causationId: event.causationId }),
            }));
            const insert = this.db.prepare(`
        INSERT INTO run_events (
          id, run_id, seq, type, actor, payload_json, occurred_at, correlation_id, causation_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
            for (const event of committed) {
              if (event.type.startsWith('task.')) {
                const { task } = event.payload as { task: Task };
                if (updated.mode !== 'supervisor' || updated.rootRunId !== runId || event.type !== 'task.' + task.status)
                  throw Error('Invalid task transition');
                this.db
                  .prepare(
                    `INSERT INTO tasks(root_id,id,status,body) VALUES(?,?,?,?)
                  ON CONFLICT(root_id,id) DO UPDATE SET status=excluded.status,body=excluded.body`,
                  )
                  .run(runId, task.spec.id, task.status, encodeJson(task));
              }
              insert.run(
                event.id,
                event.runId,
                event.seq,
                event.type,
                event.actor,
                encodeJson(event.payload),
                event.occurredAt,
                event.correlationId ?? null,
                event.causationId ?? null,
              );
            }
            return committed;
          })
          .immediate(),
      `Could not commit run: ${runId}`,
    );
  }

  async listEvents(runId: string, afterSeq = 0, limit?: number): Promise<RunEvent[]> {
    this.requireRun(runId);
    const normalizedLimit = this.normalizeLimit(limit);
    const rows =
      normalizedLimit === undefined
        ? (this.db.prepare('SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq').all(runId, afterSeq) as EventRow[])
        : (this.db
            .prepare('SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?')
            .all(runId, afterSeq, normalizedLimit) as EventRow[]);
    return rows.map(toEvent);
  }

  async upsertToolCall(call: ToolCallRecord): Promise<void> {
    this.requireRun(call.runId);
    this.asConflict(() => {
      this.db
        .prepare(
          `
        INSERT INTO tool_calls (id, run_id, tool_name, status, arguments_json, result_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          run_id = excluded.run_id,
          tool_name = excluded.tool_name,
          status = excluded.status,
          arguments_json = excluded.arguments_json,
          result_json = excluded.result_json,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at
      `,
        )
        .run(
          call.id,
          call.runId,
          call.toolName,
          call.status,
          encodeJson(call.arguments),
          call.result === undefined ? null : encodeJson(call.result),
          call.createdAt,
          call.updatedAt,
        );
    }, `Could not upsert tool call: ${call.id}`);
  }

  async getToolCall(id: string): Promise<ToolCallRecord> {
    const row = this.db.prepare('SELECT * FROM tool_calls WHERE id = ?').get(id) as ToolCallRow | undefined;
    return toToolCall(row ?? notFound('Tool call', id));
  }

  async createApproval(approval: Approval): Promise<void> {
    this.validateApproval(approval);
    this.asConflict(() => {
      this.db
        .prepare(
          `
        INSERT INTO approvals (id, run_id, tool_call_id, decision, scope, created_at, decided_at, reason, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          approval.id,
          approval.runId,
          approval.toolCallId,
          approval.decision,
          approval.scope,
          approval.createdAt,
          approval.decidedAt ?? null,
          approval.reason ?? null,
          approval.expiresAt ?? null,
        );
    }, `Could not create approval: ${approval.id}`);
  }

  async getApproval(id: string): Promise<Approval> {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as ApprovalRow | undefined;
    return toApproval(row ?? notFound('Approval', id));
  }

  async updateApproval(approval: Approval): Promise<void> {
    this.requireApproval(approval.id);
    this.validateApproval(approval);
    this.asConflict(() => {
      this.db
        .prepare(
          `
        UPDATE approvals SET run_id = ?, tool_call_id = ?, decision = ?, scope = ?,
          created_at = ?, decided_at = ?, reason = ?
        WHERE id = ?
      `,
        )
        .run(
          approval.runId,
          approval.toolCallId,
          approval.decision,
          approval.scope,
          approval.createdAt,
          approval.decidedAt ?? null,
          approval.reason ?? null,
          approval.id,
        );
    }, `Could not update approval: ${approval.id}`);
  }

  async createArtifact(artifact: Artifact): Promise<void> {
    this.requireRun(artifact.runId);
    this.asConflict(() => {
      this.db
        .prepare(
          `
        INSERT INTO artifacts (id, run_id, kind, path, mime, size, checksum, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          artifact.id,
          artifact.runId,
          artifact.kind,
          artifact.path,
          artifact.mime,
          artifact.size,
          artifact.checksum,
          artifact.createdAt,
        );
    }, `Could not create artifact: ${artifact.id}`);
  }

  async listArtifacts(runId: string): Promise<Artifact[]> {
    this.requireRun(runId);
    const rows = this.db.prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at, id').all(runId) as ArtifactRow[];
    return rows.map(toArtifact);
  }

  async hasCommand(runId: string, commandId: string): Promise<boolean> {
    const row = this.db.prepare('SELECT 1 AS present FROM commands WHERE run_id = ? AND command_id = ?').get(runId, commandId) as
      { present: number } | undefined;
    return row !== undefined;
  }

  async recordCommand(runId: string, command: RunCommand): Promise<void> {
    this.requireRun(runId);
    this.asConflict(() => {
      this.db
        .prepare(
          `
        INSERT OR IGNORE INTO commands (run_id, command_id, command_json, created_at)
        VALUES (?, ?, ?, ?)
      `,
        )
        .run(runId, command.commandId, encodeJson(command), new Date().toISOString());
    }, `Could not record command: ${command.commandId}`);
  }

  async close(): Promise<void> {
    if (this.db.open) {
      this.db.prepare('DELETE FROM owners WHERE token=?').run(this.token);
      this.db.close();
    }
  }

  private migrate(filename: string) {
    return this.db
      .transaction(() => {
        const from = inspectDatabase(this.db);
        if (from === schemaVersion) return undefined;
        const backup = from > 0 && this.directory ? snapshot(this.db, filename, from) : undefined;
        try {
          if (!from) this.db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
          for (const migration of migrations) {
            if (migration.version <= from) continue;
            this.db.exec(migration.sql);
            this.db
              .prepare('INSERT INTO schema_migrations(version,applied_at) VALUES (?,?)')
              .run(migration.version, new Date().toISOString());
          }
          if (inspectDatabase(this.db) !== schemaVersion) throw new Error('Incomplete migration');
          return backup;
        } catch (error) {
          throw new Error('Migration rolled back.' + (backup ? ' Backup: ' + backup : ''), { cause: error });
        }
      })
      .immediate();
  }

  private requireWorkspace(id: string): WorkspaceRow {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRow | undefined;
    return row ?? notFound('Workspace', id);
  }

  private requireSession(id: string): SessionRow {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
    return row ?? notFound('Session', id);
  }

  private requireRun(id: string): RunRow {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined;
    return row ?? notFound('Run', id);
  }

  private requireApproval(id: string): ApprovalRow {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as ApprovalRow | undefined;
    return row ?? notFound('Approval', id);
  }

  private validateApproval(approval: Approval): void {
    this.requireRun(approval.runId);
    const row = this.db.prepare('SELECT run_id FROM tool_calls WHERE id = ?').get(approval.toolCallId) as { run_id: string } | undefined;
    if (row === undefined) notFound('Tool call', approval.toolCallId);
    if (row.run_id !== approval.runId) {
      conflict('Approval run does not match its tool call', { approvalId: approval.id, toolCallId: approval.toolCallId });
    }
  }

  private asConflict<T>(operation: () => T, message: string): T {
    try {
      return operation();
    } catch (error) {
      if (error instanceof JoymindError) throw error;
      return conflict(message, undefined, error);
    }
  }

  private normalizeLimit(limit: number | undefined): number | undefined {
    if (limit === undefined || limit === Number.POSITIVE_INFINITY) return undefined;
    if (!Number.isFinite(limit)) return 0;
    return Math.max(0, Math.floor(limit));
  }
}
