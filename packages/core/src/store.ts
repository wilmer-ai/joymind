import type { GraphState } from './graph.js';
import type {
  Approval,
  Artifact,
  NewRunEvent,
  RunCommand,
  RunEvent,
  RunSnapshot,
  Session,
  ToolCallRecord,
  Workspace,
} from './types.js';

export interface RunStore {
  graph(rootId: string): GraphState | undefined;
  tree(rootId: string): RunSnapshot[];
  readOutput(id: string): { artifact: Artifact; text: string };
  settling?(id: string): boolean;
  saveOutput?(runId: string, source: string, text: string): Promise<Artifact>;
  listSessionRuns?(sessionId: string): Promise<RunSnapshot[]>;
  listWorkspaces(): Promise<Workspace[]>;
  createWorkspace(rootPath: string, name?: string): Promise<Workspace>;
  getWorkspace(id: string): Promise<Workspace>;
  createSession(workspaceId: string, title: string): Promise<Session>;
  getSession(id: string): Promise<Session>;
  listSessions(workspaceId?: string): Promise<Session[]>;
  claim?(runId: string, version: number): boolean;
  release?(runId: string): void;
  forward?(runId: string, command: RunCommand): Promise<void>;
  incoming?(runId: string): RunCommand | undefined;
  decline?(runId: string, command: RunCommand, error: string): void;
  /** Persist a new session (if needed), ownership, running state and initial events together. */
  startOwnedRun?(run: RunSnapshot, events: NewRunEvent[], newSessionTitle?: string): Promise<void>;
  createRun(run: RunSnapshot, owned?: boolean): Promise<void>;
  getRun(id: string): Promise<RunSnapshot>;
  listRuns(limit?: number): Promise<RunSnapshot[]>;
  commit(
    runId: string,
    expectedVersion: number,
    patch: Partial<RunSnapshot>,
    events: NewRunEvent[],
    command?: RunCommand,
    decision?: Approval,
  ): Promise<RunEvent[]>;
  listEvents(runId: string, afterSeq?: number, limit?: number): Promise<RunEvent[]>;
  upsertToolCall(call: ToolCallRecord): Promise<void>;
  getToolCall(id: string): Promise<ToolCallRecord>;
  createApproval(approval: Approval): Promise<void>;
  getApproval(id: string): Promise<Approval>;
  updateApproval(approval: Approval): Promise<void>;
  createArtifact(artifact: Artifact): Promise<void>;
  listArtifacts(runId: string): Promise<Artifact[]>;
  hasCommand(runId: string, commandId: string): Promise<boolean>;
  recordCommand(runId: string, command: RunCommand): Promise<void>;
  close(): Promise<void>;
}
