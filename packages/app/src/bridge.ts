import type {
  AgentRuntime,
  Artifact,
  RunReview,
  ProjectPreview,
  Budget,
  Workspace,
  Session,
  HistoryPreview,
  HistoryTarget,
  RunReport,
  ModelCapabilities,
  PermissionMode,
  RunCommand,
  RunEvent,
  RunSnapshot,
} from '@joymind/core';

export type ProviderId =
  | 'scripted'
  | 'ollama'
  | 'openai'
  | 'deepseek'
  | 'anthropic'
  | 'gemini'
  | 'moonshot'
  | 'qwen'
  | 'zhipu'
  | 'openai-compatible';
export type SecretProviderId = Exclude<ProviderId, 'scripted' | 'ollama'>;
export type Locale = 'zh-CN' | 'en-US';
export type MenuAction = { action: 'new-task' | 'open-settings' | 'select-workspace' } | { action: 'set-locale'; locale: Locale };

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  protocol: 'scripted' | 'openai-compatible' | 'anthropic';
  modelList: 'none' | 'openai' | 'anthropic' | 'gemini' | 'qwen';
  defaultBaseUrl?: string;
  defaultModel: string;
  models: string[];
  apiKeyEnv?: string;
  baseUrlEnv?: string;
  docsUrl?: string;
  customEndpoint: boolean;
}

export interface Preferences {
  locale: Locale;
  workspacePath: string;
  provider: ProviderId;
  models: Partial<Record<ProviderId, string>>;
  baseUrls: Partial<Record<SecretProviderId, string>>;
  modelListBaseUrls: Partial<Record<SecretProviderId, string>>;
  permissionMode: PermissionMode;
  runDetail: 'detailed' | 'compact';
  showToolTimeline: boolean;
}

import type { TaskTemplate, TemplateScope, Library, LibraryRequest, DiagnosticInput, PageInput, PagePreview, Selection } from '@joymind/core';
export interface StartRunInput {
  templateScope?: TemplateScope;
  pack?:Selection;extensionProvider?:Selection;memoryRevision?:string;pageId?:string;
  reference?: { sources: string[]; instructions: boolean; digest: string };
  plan?: { id: string; scope: string; criteria: string };
  delegated?: boolean;
  agent?: string;
  budget?: Budget;
  sessionId?: string;
  workspacePath: string;
  goal: string;
  provider: ProviderId;
  model: string;
  permissionMode: PermissionMode;
}

export interface RunHistoryPage {
  runs: RunSnapshot[];
  hasMore: boolean;
}

export interface ProviderSecretStatus {
  provider: SecretProviderId;
  configured: boolean;
  source: 'encrypted' | 'environment' | 'none';
}

export interface SecretSettings {
  encryptionAvailable: boolean;
  providers: ProviderSecretStatus[];
}

export interface RunSubscriptionError {
  message: string;
}

export type Unsubscribe = () => void;

export interface ServerConfig {
  id: string;
  command: string;
  cwd: string;
  args: string[];
  env: string[];
  timeoutMs: number;
}
export interface ServerStatus {
  config?: ServerConfig;
  running: boolean;
  version: string;
  tools: { name: string; alias: string; enabled: boolean }[];
  messages: string[];
  inherited: string[];
}
export interface LocalModel {
  id: string;
  name: string;
  port: number;
  toolCalling: boolean;
  context: number | null;
}
export interface TaskNotice {
  id: string;
  status: RunSnapshot['status'];
  open: boolean;
}
export interface BackgroundState {
  runs: RunSnapshot[];
  notify: boolean;
  supported: boolean;
}
export interface JoymindBridge {
  supervise: AgentRuntime['supervise'];
  graph: AgentRuntime['graph'];
  templateSource(input: { root: string; runId: string }): Promise<TaskTemplate>;
  library(input: LibraryRequest): Promise<Library>;
  data(
    input: { action: 'backup' | 'restore' } | { action: 'outputs'; id: string } | { action: 'export'; request: DiagnosticInput },
  ): Promise<{ path?: string; outputs?: { id: string; size: number }[] }>;
  inspect(input: PageInput & { root: string }): Promise<(PagePreview & { id: string }) | null>;
  mcp(
    input:
      | { action: 'status' }
      | { action: 'stop'; version: string }
      | { action: 'start'; config: ServerConfig }
      | { action: 'permit'; version: string; name: string; allow: boolean },
  ): Promise<ServerStatus>;
  localModels(port: number): Promise<LocalModel[]>;
  background(enable?: boolean): Promise<BackgroundState>;
  onNotice(listener: (event: TaskNotice) => void): Unsubscribe;
  projectPick(workspacePath: string, folder: boolean): Promise<string[]>;
  projectPreview(input: { workspacePath: string; sources: string[]; instructions: boolean }): Promise<ProjectPreview>;
  review(id: string): Promise<RunReview>;
  undoFile(id: string, artifactId: string): Promise<RunReview>;
  navigation(): Promise<{ workspaces: Workspace[]; sessions: Session[] }>;
  tail(runId: string, before?: number): Promise<RunEvent[]>;
  report(id?: string): Promise<RunReport>;
  output(id: string): Promise<{ artifact: Artifact; text: string }>;
  historyPreview(target: HistoryTarget): Promise<HistoryPreview>;
  historyDelete(target: HistoryTarget, revision: string): Promise<HistoryPreview>;
  startRun(input: StartRunInput): Promise<RunSnapshot>;
  getRun(runId: string): Promise<RunSnapshot>;
  listRuns(input: {
    limit: number;
    offset: number;
    sessionId?: string;
    workspaceId?: string;
    query?: string;
    status?: RunSnapshot['status'];
  }): Promise<RunHistoryPage>;
  command(runId: string, command: RunCommand): Promise<RunSnapshot>;
  getCatalog(): Promise<ProviderDefinition[]>;
  selectWorkspace(): Promise<{ path: string | null }>;
  openExternal(url: string): Promise<{ opened: boolean }>;
  probeTools(input: { provider: SecretProviderId; model: string; baseUrl?: string; apiKey?: string }): Promise<ModelCapabilities>;
  testConnection(input: {
    provider: SecretProviderId;
    model: string;
    baseUrl?: string;
    apiKey?: string;
  }): Promise<{ connected: boolean }>;
  listModels(input: {
    provider: SecretProviderId;
    baseUrl?: string;
    modelListBaseUrl?: string;
    apiKey?: string;
  }): Promise<{ models: string[] }>;
  onMenuAction(listener: (action: MenuAction) => void): Unsubscribe;
  preferences: {
    get(): Promise<Preferences>;
    save(input: Preferences): Promise<Preferences>;
  };
  subscribe(
    runId: string,
    afterSeq: number,
    onEvent: (events: RunEvent[]) => void,
    onError: (error: RunSubscriptionError) => void,
  ): Unsubscribe;
  secrets: {
    getSettings(): Promise<SecretSettings>;
    save(provider: SecretProviderId, apiKey: string): Promise<SecretSettings>;
    remove(provider: SecretProviderId): Promise<SecretSettings>;
  };
}

declare global {
  interface Window {
    joymind: JoymindBridge;
  }
}

export function errorMessage(error: unknown, fallback = 'Operation failed.'): string {
  if (error instanceof Error) {
    return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  }
  return fallback;
}
