import { z } from 'zod';
import { agentDefinitionSchema, redactText } from '@joymind/core';
import { sandbox } from './worker.js';

const segment = '(0|[1-9][0-9]{0,5})';
const version = z.string().regex(new RegExp('^' + [segment, segment, segment].join('\\.') + '$'));
export const packageId = z.string().regex(/^[a-z][a-z0-9-]{0,22}$/);
const exportName = z.string().regex(/^[a-z][a-z0-9-]{0,22}$/);
const permission = z.enum(['tools.register', 'providers.register', 'agents.register']);
export const extensionSchema = z.strictObject({
  apiVersion: z.literal('joymind.dev/v1alpha1'),
  kind: z.literal('Extension'),
  metadata: z.strictObject({ id: packageId, version }),
  spec: z.strictObject({
    minHostVersion: version,
    runtime: z.enum(['wasm-worker', 'declarative']),
    entry: z
      .string()
      .min(4)
      .max(131072)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .optional(),
    permissions: z.array(permission).min(1).max(3),
    contributes: z.strictObject({
      tool: exportName.optional(),
      provider: exportName.optional(),
      agents: z.array(agentDefinitionSchema).min(1).max(8).optional(),
    }),
  }),
});
export type Manifest = z.infer<typeof extensionSchema>;
export function compare(a: string, b: string) {
  const right = version.parse(b).split('.').map(Number);
  for (const [i, v] of version.parse(a).split('.').entries()) {
    const d = Number(v) - right[i]!;
    if (d) return d;
  }
  return 0;
}
export function parseManifest(source: string) {
  if (Buffer.byteLength(source) > 196608) throw Error('Extension too large');
  const parsed = extensionSchema.safeParse(JSON.parse(source));
  if (!parsed.success) throw Error('Invalid manifest or unsupported API version');
  const m = parsed.data;
  const { spec: s } = m;
  // Target the stable API baseline supported by the 0.5.0 release line.
  if (compare(s.minHostVersion, '0.5.0') > 0) throw Error('Incompatible host version');
  const { tool, provider, agents = [] } = s.contributes;
  const required = [
    ...(tool ? ['tools.register'] : []),
    ...(provider ? ['providers.register'] : []),
    ...(agents.length ? ['agents.register'] : []),
  ];
  if (required.length !== s.permissions.length || !required.every((p) => s.permissions.some((x) => p === x)))
    throw Error('Permission mismatch');
  if (
    !!(tool || provider) !== !!s.entry ||
    (s.runtime === 'wasm-worker') !== !!s.entry ||
    (s.entry && Buffer.from(s.entry, 'base64').toString('base64') !== s.entry)
  )
    throw Error('Invalid entry');
  if (new Set(agents.map((a) => a.metadata.id)).size !== agents.length) throw Error('Agent version conflict');
  for (const a of agents) {
    exportName.parse(a.metadata.id);
    version.parse(a.metadata.version);
    if (
      !a.metadata.name.trim() ||
      a.metadata.name.length > 80 ||
      a.spec.runtime.mode !== 'single' ||
      !a.spec.prompt.template.trim() ||
      a.spec.prompt.template.length > 8000 ||
      !a.spec.tools.allow.some((t) => ['fs.read', 'fs.list', 'fs.search'].includes(t))
    )
      throw Error('Pack needs a read-only tool and single mode');
  }
  const summary = JSON.stringify({ ...m, spec: { ...s, entry: undefined } });
  if (redactText(summary) !== summary) throw Error('Credentials not allowed in manifest');
  return m;
}
export async function validateModule(m: Manifest) {
  if (m.spec.entry) await sandbox(m.spec.entry);
}
