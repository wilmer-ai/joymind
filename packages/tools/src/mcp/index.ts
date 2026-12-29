import { randomUUID, createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { redactText, type ToolDefinition } from '@joymind/core';
import { ToolError, approvalRequired } from '../errors.js';
import { minimalEnvironment } from '../shell.js';
import { StdioSession } from './transport.js';

const plain = z
  .string()
  .max(2048)
  .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s) && redactText(s) === s);
export const serverSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,15}$/),
    command: plain.refine(isAbsolute),
    args: z.array(plain).max(32),
    cwd: plain.refine(isAbsolute),
    env: z.array(z.string().regex(/^JOYMIND_MCP_[A-Z0-9_]{1,48}$/)).max(12),
    timeoutMs: z.number().int().min(100).max(60000),
  })
  .strict()
  .refine((c) => c.args.every((arg) => !/(?:password|authorization|token|secret|api[-_]?key)/i.test(arg)));
export type ServerConfig = z.infer<typeof serverSchema>;
const tool = z.object({ name: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/), inputSchema: z.unknown() });
const handshake = z.object({
  protocolVersion: z.enum(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']),
  capabilities: z.object({ tools: z.object({}) }),
});
const page = z.object({ tools: z.array(tool).max(32), nextCursor: z.string().min(1).max(512).optional() });
const resultSchema = z.object({
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })).max(64),
  isError: z.boolean().optional(),
});

// Project only data types and property names. Server prose, defaults, annotations,
// regexes and remote $refs never enter prompts or execute in the host.
function schema(input: unknown, depth = 0): z.ZodType {
  if (depth > 5) throw Error();
  const node = z
    .object({
      type: z.string(),
      properties: z.record(z.string(), z.unknown()).optional(),
      required: z.array(z.string()).optional(),
      items: z.unknown().optional(),
    })
    .parse(input);
  switch (node.type) {
    case 'integer':
      return z.number().int();
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'string':
      return z.string().max(32768);
    case 'array':
      return z.array(schema(node.items, depth + 1)).max(128);
    case 'object': {
      const fields: Record<string, z.ZodType> = {};
      for (const [key, value] of Object.entries(node.properties ?? {})) {
        if (!/^[a-zA-Z][\w-]{0,63}$/.test(key) || key in fields) throw Error();
        const type = schema(value, depth + 1);
        fields[key] = node.required?.includes(key) ? type : type.optional();
      }
      if (node.required?.some((k) => !Object.hasOwn(fields, k))) throw Error();
      return z.strictObject(fields);
    }
    default:
      throw Error();
  }
}

export class McpServer {
  private session: StdioSession | undefined;
  private config: ServerConfig | undefined;
  private version = '';
  private entries = new Map<string, ToolDefinition>();
  private allowed = new Map<string, string>();
  onInvalidated?: (version: string, name?: string) => void;
  private messages: string[] = [];
  private log = (text: string) => {
    this.messages = [...this.messages.slice(-19), text];
  };
  status() {
    const running = !!this.session && !this.session.closed && this.entries.size > 0;
    return {
      config: this.config,
      running,
      version: this.version,
      tools: Array.from(this.entries, ([name, t]) => ({ name, alias: t.name, enabled: running && this.allowed.has(name) })),
      messages: [...this.messages],
      inherited: Object.keys(minimalEnvironment()),
    };
  }
  async stop() {
    const source = this.session;
    this.session = undefined;
    this.allowed.clear();
    await source?.close();
  }
  async start(input: ServerConfig) {
    const parsed = serverSchema.safeParse(input);
    if (!parsed.success) throw Error('Invalid MCP configuration. Use absolute paths and no secrets.');
    const config = parsed.data;
    if (this.session && !this.session.closed) throw Error('Stop the current MCP server first');
    const env = minimalEnvironment();
    for (const key of config.env) {
      if (!process.env[key]) throw Error('Missing MCP environment variable: ' + key);
      env[key] = process.env[key];
    }
    const secrets = config.env.map((k) => env[k]!);
    const protect = (s: string) => redactText(secrets.reduce((v, secret) => v.replaceAll(secret, '[redacted]'), s));
    this.entries.clear();
    this.allowed.clear();
    this.config = config;
    const version = (this.version = randomUUID());
    const session = (this.session = new StdioSession(config.command, config.args, config.cwd, env, config.timeoutMs, this.log, () =>
      this.onInvalidated?.(version),
    ));
    try {
      handshake.parse(
        await session.request('initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'joymind', version: '0.5.0-rc.1' },
        }),
      );
      session.send({ method: 'notifications/initialized' });
      const entries = new Map<string, ToolDefinition>();
      const aliases = new Set<string>();
      let cursor: string | undefined;
      let size = 0;
      for (let i = 0; i < 8; i++) {
        const response = page.parse(await session.request('tools/list', cursor ? { cursor } : {}));
        for (const { name, inputSchema } of response.tools) {
          if (entries.size >= 32 || entries.has(name) || protect(name) !== name) throw Error();
          const short =
            name.length <= 36 && !name.includes('.') ? name : 'tool_' + createHash('sha256').update(name).digest('hex').slice(0, 20);
          const alias = 'mcp.' + config.id + '.' + short;
          if (aliases.has(alias)) throw Error();
          aliases.add(alias);
          const validator = schema(inputSchema);
          const jsonSchema = z.toJSONSchema(validator, { target: 'draft-07' });
          if (
            jsonSchema.type !== 'object' ||
            (size += JSON.stringify(jsonSchema).length) > 32768 ||
            protect(JSON.stringify(jsonSchema)) !== JSON.stringify(jsonSchema)
          )
            throw Error();
          entries.set(name, {
            name: alias,
            version,
            origin: { server: config.id, tool: name },
            description: 'Local MCP tool ' + name + ' on ' + config.id + '. Requires individual approval.',
            inputSchema: validator,
            jsonSchema,
            risk: 'execute',
            capabilities: ['mcp'],
            idempotency: 'unknown',
            preview: async () => ({ server: config.id, tool: name, version, command: config.command, cwd: config.cwd }),
            execute: async (args, ctx) => {
              if (!ctx.approved) throw approvalRequired(alias);
              if (
                !this.allowed.has(name) ||
                this.session !== session ||
                session.closed ||
                (ctx.validUntil !== undefined && ctx.validUntil <= Date.now())
              )
                throw new ToolError('permission_denied', 'MCP snapshot no longer available');
              this.log('Call ' + alias);
              const raw = await session.request('tools/call', { name, arguments: args }, ctx.signal);
              const decoded = resultSchema.safeParse(raw);
              if (!decoded.success || decoded.data.isError)
                throw new ToolError('tool_error', 'MCP tool returned an error or unsupported output');
              const text = protect(decoded.data.content.map((c) => c.text).join('\n'));
              if (Buffer.byteLength(text) > 65536) throw new ToolError('tool_error', 'MCP output limit exceeded', { truncated: true });
              return text;
            },
          });
        }
        cursor = response.nextCursor;
        if (!cursor) break;
      }
      if (cursor || !entries.size || session.closed || this.session !== session) throw Error();
      this.entries = entries;
      this.log('Discovered ' + entries.size + ' tools');
      return this.status();
    } catch {
      await session.close('Discovery failed');
      throw Error('MCP discovery failed. Check the executable, directory and supported tool schemas.');
    }
  }
  permit(version: string, name: string, allow: boolean) {
    if (version !== this.version || !this.entries.has(name) || !this.session || this.session.closed) throw Error('Stale MCP tool');
    if (allow) {
      if (!this.allowed.has(name)) this.allowed.set(name, randomUUID());
    } else if (this.allowed.delete(name)) this.onInvalidated?.(version, name);
    this.log((allow ? 'Enabled ' : 'Disabled ') + name);
    return this.status();
  }
  snapshot(): ToolDefinition[] {
    if (!this.session || this.session.closed) return [];
    return [...this.entries]
      .filter(([name]) => this.allowed.has(name))
      .map(([name, t]) => {
        const grant = this.allowed.get(name);
        return {
          ...t,
          execute: async (input, ctx) => {
            if (this.allowed.get(name) !== grant) throw new ToolError('permission_denied', 'MCP tool permission revoked');
            return t.execute(input, ctx);
          },
        };
      });
  }
}
