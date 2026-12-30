import { z } from 'zod';
import { budgetSchema, permissionModeSchema } from './types.js';

const scope = z.string().trim().min(1).max(4096);
const revision = z.string().uuid();
const name = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const id = z.string().regex(/^[a-z][a-z0-9-]{0,22}$/);
export const selectionSchema = z.strictObject({ id, revision, name: id });
export type Selection = z.infer<typeof selectionSchema>;
const builtin = z.enum(['fs.read', 'fs.list', 'fs.search', 'fs.write', 'fs.delete', 'shell.exec']);
const tools = z
  .array(builtin)
  .min(1)
  .max(6)
  .refine((names) => new Set(names).size === names.length);
const criteria = z.string().trim().max(2000);
const goal = z.string().trim().min(1).max(20000);
const pattern = z.strictObject({ goal, criteria });
export const templateScopeSchema = z.strictObject({ tools, criteria, pattern: pattern.optional() });
export type TemplateScope = z.infer<typeof templateScopeSchema>;
export const templateSourceSchema = z.strictObject({ root: scope, runId: revision });
export function templateTools(agent: string) {
  return builtin.options.slice(0, agent === 'coding-assistant' ? 6 : 3);
}
export const templateSchema = z
  .strictObject({
    name,
    goal,
    agent: z.enum(['planner', 'coding-assistant', 'reviewer']),
    permissionMode: permissionModeSchema,
    budget: budgetSchema,
    tools: tools.optional(),
    criteria: criteria.optional(),
  })
  .refine((t) => !t.tools || t.tools.every((k) => templateTools(t.agent).includes(k)), { message: 'Tool outside agent scope' });
export type TaskTemplate = z.infer<typeof templateSchema>;
export function templateParameters(t: Pick<TaskTemplate, 'goal' | 'criteria'>) {
  return parameters(t.goal + '\n' + (t.criteria ?? ''));
}
export function renderTemplate(t: TaskTemplate, values: Map<string, string>): TaskTemplate {
  templateParameters(t);
  const { name, agent, permissionMode, budget, tools } = t;
  const result = templateSchema.parse({
    name,
    agent,
    permissionMode,
    budget,
    tools: tools ?? templateTools(agent),
    goal: instantiate(t.goal, values),
    criteria: instantiate(t.criteria ?? '', values),
  });
  return result;
}
export function starterTemplates(zh: boolean): TaskTemplate[] {
  const common = {
    agent: 'reviewer' as const,
    permissionMode: 'ask' as const,
    tools: templateTools('reviewer'),
    budget: budgetSchema.parse({}),
  };
  return [
    {
      ...common,
      name: zh ? '仓库审查' : 'Repository review',
      goal: zh ? '只读审查 {{path}}，重点检查 {{focus}}。' : 'Review {{path}} without editing. Focus on {{focus}}.',
      criteria: zh
        ? '按严重性列出问题，引用路径和行号，说明未覆盖的风险。'
        : 'Rank findings by severity, cite paths and line numbers, and note coverage gaps.',
    },
    {
      ...common,
      name: zh ? '资料整理' : 'Organize sources',
      goal: zh
        ? '从 {{folder}} 整理与 {{topic}} 相关的资料，保留原件。'
        : 'Organize material about {{topic}} from {{folder}}. Preserve the originals.',
      criteria: zh
        ? '按主题归纳，逐条标注来源文件，列出冲突和待确认项。'
        : 'Group by topic, cite each source file, and flag contradictions and open questions.',
    },
  ];
}
export const memorySchema = z.strictObject({
  text: z.string().trim().min(1).max(4096),
  enabled: z.boolean(),
  days: z.number().int().min(1).max(365),
});
export const librarySchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), root: scope }),
  z.strictObject({ action: z.literal('memory'), root: scope, value: memorySchema.nullable(), revision: revision.nullable() }),
  z.strictObject({
    action: z.literal('template'),
    root: scope,
    name,
    value: templateSchema.nullable(),
    revision: revision.nullable(),
  }),
  z.strictObject({ action: z.literal('install'), root: scope }),
  z.strictObject({ action: z.enum(['enable', 'disable', 'remove']), root: scope, id, revision }),
]);
export type LibraryRequest = z.infer<typeof librarySchema>;
export interface Library {
  memory?: z.infer<typeof memorySchema> & { revision: string; expires: number };
  templates: (TaskTemplate & { revision: string })[];
  extensions: {
    id: string;
    version: string;
    revision: string;
    enabled: boolean;
    permissions: string[];
    tool: string;
    provider: string;
    agents: { id: string; name: string; version: string; tools: string[] }[];
    error: string;
  }[];
}
export function parameters(goal: string) {
  const syntax = /\{\{([a-zA-Z][a-zA-Z0-9_]{0,31})\}\}/g;
  if (/[{}]{2}/.test(goal.replace(syntax, ''))) throw Error('Invalid placeholder. Use {{name}}');
  const names = [...new Set([...goal.matchAll(syntax)].map((m) => m[1]!))];
  if (names.length > 12) throw Error('Too many parameters');
  return names;
}
export function instantiate(goal: string, values: Map<string, string>) {
  for (const key of parameters(goal)) if (!values.get(key)?.trim()) throw Error('Missing parameter ' + key);
  const result = goal.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values.get(key)!);
  if (result.length > 20000) throw Error('Task is too long');
  return result;
}
export const diagnosticSchema = z.strictObject({ id: revision, events: z.boolean(), artifacts: z.array(revision).max(8) });
export type DiagnosticInput = z.infer<typeof diagnosticSchema>;
export const pageSchema = z.strictObject({
  url: z.string().trim().max(2048),
  selector: z
    .string()
    .trim()
    .max(100)
    .regex(/^(?:[.#]?[a-zA-Z][\w-]*)?$/),
  expand: z.boolean(),
  expected: z.string().trim().max(256),
});
export type PageInput = z.infer<typeof pageSchema>;
export interface PagePreview {
  url: string;
  title: string;
  text: string;
  matches: number;
  expanded: number;
  passed: boolean;
  truncated: boolean;
}
