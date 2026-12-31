import { templateScopeSchema, supervisorSchema, selectionSchema, budgetSchema, permissionModeSchema, runStatuses } from '@joymind/core';
import { providerIdSchema } from '@joymind/providers';
import { z } from 'zod';
import { serverSchema } from '@joymind/runtime';

export const channels = {
  supervise: 'joymind:graph:start',
  graph: 'joymind:graph:get',
  templateSource: 'joymind:template:source',
  library: 'joymind:library',
  data: 'joymind:data',
  inspect: 'joymind:inspect',
  mcp: 'joymind:mcp',
  localModels: 'joymind:local-models',
  background: 'joymind:background',
  taskNotice: 'joymind:notice',
  projectPick: 'joymind:project:pick',
  projectPreview: 'joymind:project:preview',
  review: 'joymind:run:review',
  undoFile: 'joymind:run:undo',
  navigation: 'joymind:navigation',
  historyPreview: 'joymind:history:preview',
  historyDelete: 'joymind:history:delete',
  tail: 'joymind:run:tail',
  output: 'joymind:run:output',
  report: 'joymind:report',
  startRun: 'joymind:run:start',
  getRun: 'joymind:run:get',
  listRuns: 'joymind:run:list',
  command: 'joymind:run:command',
  subscribe: 'joymind:run:subscribe',
  unsubscribe: 'joymind:run:unsubscribe',
  event: 'joymind:run:event',
  subscriptionError: 'joymind:run:subscription-error',
  catalog: 'joymind:providers:catalog',
  secretSettings: 'joymind:secrets:settings',
  secretSave: 'joymind:secrets:save',
  secretDelete: 'joymind:secrets:delete',
  probeTools: 'joymind:providers:probe',
  connectionTest: 'joymind:providers:test',
  modelList: 'joymind:providers:models',
  preferencesGet: 'joymind:preferences:get',
  preferencesSave: 'joymind:preferences:save',
  workspaceSelect: 'joymind:workspace:select',
  externalOpen: 'joymind:external:open',
  menuAction: 'joymind:menu:action',
} as const;

const runIdSchema = z.string().min(1).max(200);
const commandIdSchema = z.string().min(1).max(200);
const approvalIdSchema = z.string().min(1).max(200);

export const providerSchema = z.enum([...providerIdSchema.options, 'ollama']);
export const mcpSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }).strict(),
  z.object({ action: z.literal('start'), config: serverSchema }).strict(),
  z.object({ action: z.literal('stop'), version: z.string().uuid() }).strict(),
  z.object({ action: z.literal('permit'), version: z.string().uuid(), name: z.string().max(128), allow: z.boolean() }).strict(),
]);
// Desktop plans never supply their own artifact grants or provider overrides.
export const desktopGraphSchema = supervisorSchema
  .pick({ workspacePath: true, goal: true, plan: true, budget: true, writePaths: true, limits: true })
  .extend({ model: z.strictObject({ provider: providerIdSchema, model: z.string().trim().min(1).max(200) }) })
  .refine((input) => !input.writePaths?.length || !!input.plan, { message: 'Generated desktop plans are read-only' });
export const secretProviderSchema = providerIdSchema.exclude(['scripted']);
export const localeSchema = z.enum(['zh-CN', 'en-US']);

export const historyTargetSchema = z.object({ kind: z.enum(['session', 'run']), id: runIdSchema }).strict();
const referenceSchema = z
  .object({
    sources: z.array(z.string().trim().min(1).max(1024)).max(32),
    instructions: z.boolean(),
  })
  .strict();
export const projectPreviewSchema = referenceSchema.extend({ workspacePath: z.string().trim().min(1).max(4096) });
export const startRunSchema = z
  .object({
    sessionId: runIdSchema.optional(),
    templateScope: templateScopeSchema.optional(),
    pack:selectionSchema.optional(), extensionProvider:selectionSchema.optional(),
    memoryRevision:z.string().uuid().optional(),pageId:z.string().uuid().optional(),
    delegated: z.boolean().optional(),
    reference: referenceSchema.extend({ digest: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
    plan: z
      .object({
        id: z.string().uuid(),
        scope: z.string().trim().min(1).max(2000),
        criteria: z.string().trim().min(1).max(2000),
      })
      .strict()
      .optional(),
    agent: z.enum(['coding-assistant', 'reviewer', 'planner']).default('coding-assistant'),
    budget: budgetSchema.optional(),
    workspacePath: z.string().trim().min(1).max(4096),
    goal: z.string().trim().min(1).max(20_000),
    provider: providerSchema,
    model: z.string().trim().min(1).max(200),
    permissionMode: permissionModeSchema,
  })
  .strict()
  .refine(
    (input) =>
      !input.plan || (input.sessionId && input.agent === 'coding-assistant' && input.permissionMode === 'ask' && !input.delegated),
    { message: 'Plan execution needs a new approval scope' },
  )
  .refine(input=>!(input.pack||input.extensionProvider) || (input.agent==='reviewer' && input.permissionMode==='ask' && !input.delegated && !input.plan && input.provider!=='ollama'),{message:'Select a read-only extension run'})
  .refine(input=>!input.extensionProvider||input.provider==='scripted',{message:'Choose the local extension separately'})
  .refine((input) => input.agent !== 'planner' || input.permissionMode === 'ask', { message: 'Planning is read-only' })
  .refine((input) => input.permissionMode !== 'autonomous' || input.delegated === true, { message: 'Confirm delegation for this run' });

export const preferencesInputSchema = z
  .object({
    locale: localeSchema,
    workspacePath: z.string().trim().max(4096),
    provider: providerSchema,
    models: z.partialRecord(providerSchema, z.string().trim().min(1).max(200)),
    baseUrls: z.partialRecord(secretProviderSchema, z.url()),
    modelListBaseUrls: z.partialRecord(secretProviderSchema, z.url()),
    permissionMode: permissionModeSchema,
    runDetail: z.enum(['detailed', 'compact']),
    showToolTimeline: z.boolean(),
  })
  .strict();

export const preferencesFileSchema = z
  .object({
    version: z.literal(1),
    locale: localeSchema.default('zh-CN'),
    workspacePath: z.string().trim().max(4096).default(''),
    provider: providerSchema.default('scripted'),
    models: z.partialRecord(providerSchema, z.string().trim().min(1).max(200)).default({}),
    baseUrls: z.partialRecord(secretProviderSchema, z.url()).default({}),
    modelListBaseUrls: z.partialRecord(secretProviderSchema, z.url()).default({}),
    permissionMode: permissionModeSchema.default('ask'),
    runDetail: z.enum(['detailed', 'compact']).default('detailed'),
    showToolTimeline: z.boolean().default(true),
  })
  .strict();

export const modelListSchema = z
  .object({
    provider: secretProviderSchema,
    baseUrl: z.url().optional(),
    modelListBaseUrl: z.url().optional(),
    apiKey: z.string().trim().min(1).max(16_384).optional(),
  })
  .strict();

export const connectionTestSchema = modelListSchema
  .extend({
    model: z.string().trim().min(1).max(200),
  })
  .strict();

export const externalOpenSchema = z
  .object({
    url: z.url().refine((value) => ['http:', 'https:'].includes(new URL(value).protocol)),
  })
  .strict();

export const getRunSchema = z.object({ runId: runIdSchema }).strict();
export const listRunsSchema = z
  .object({
    workspaceId: runIdSchema.optional(),
    sessionId: runIdSchema.optional(),
    query: z.string().trim().max(200).optional(),
    status: z.enum(runStatuses).optional(),
    limit: z.number().int().min(1).max(50),
    offset: z.number().int().min(0).max(100_000),
  })
  .strict();

export const runCommandSchema = z.discriminatedUnion('type', [
  z.object({ commandId: commandIdSchema, type: z.literal('pause') }).strict(),
  z.object({ commandId: commandIdSchema, type: z.literal('resume') }).strict(),
  z.object({ commandId: commandIdSchema, type: z.literal('cancel'), reason: z.string().max(2000).optional() }).strict(),
  z.object({ commandId: commandIdSchema, type: z.literal('revoke') }).strict(),
  z
    .object({ commandId: commandIdSchema, type: z.literal('approve'), sameFile: z.boolean().optional(), approvalId: approvalIdSchema })
    .strict(),
  z
    .object({
      commandId: commandIdSchema,
      type: z.literal('reject'),
      approvalId: approvalIdSchema,
      reason: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      commandId: commandIdSchema,
      type: z.literal('answer'),
      requestId: z.string().min(1).max(200),
      answer: z.string().max(20_000),
    })
    .strict(),
]);

export const commandSchema = z.object({ runId: runIdSchema, command: runCommandSchema }).strict();
export const subscribeSchema = z
  .object({
    subscriptionId: z.string().min(1).max(200),
    runId: runIdSchema,
    afterSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
export const unsubscribeSchema = z
  .object({
    subscriptionId: z.string().min(1).max(200),
  })
  .strict();
export const secretSaveSchema = z
  .object({
    provider: secretProviderSchema,
    apiKey: z.string().trim().min(1).max(16_384),
  })
  .strict();
export const secretDeleteSchema = z.object({ provider: secretProviderSchema }).strict();
