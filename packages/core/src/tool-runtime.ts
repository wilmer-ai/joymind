import { JoymindError, normalizeError } from './errors.js';
import type { ToolCallRequest, ToolContext, ToolDefinition, ToolResult, WriteLock } from './types.js';

export class ToolRuntime {
  constructor(
    private readonly definitions: ToolDefinition[],
    private readonly writeLock?: WriteLock,
  ) {}

  list(allowed?: string[]): ToolDefinition[] {
    return allowed ? this.definitions.filter((tool) => allowed.includes(tool.name)) : [...this.definitions];
  }

  get(name: string): ToolDefinition {
    const tool = this.definitions.find((candidate) => candidate.name === name);
    if (!tool) throw new JoymindError({ code: 'configuration_error', message: `Unknown tool: ${name}`, retryable: false });
    return tool;
  }

  async execute(request: ToolCallRequest, context: ToolContext, allowed: string[]): Promise<ToolResult> {
    const started = Date.now();
    try {
      if (!this.definitions.some((d) => d.name === request.name))
        throw new JoymindError({ code: 'tool_not_found', message: 'Unknown tool: ' + request.name, retryable: false });
      context.signal.throwIfAborted();
      if (!allowed.includes(request.name)) {
        throw new JoymindError({
          code: 'permission_denied',
          message: `Tool ${request.name} is not allowed for this agent`,
          retryable: false,
        });
      }
      const tool = this.get(request.name);
      if (tool.risk !== 'read' && !context.approved) {
        throw new JoymindError({ code: 'approval_required', message: `Approval required for ${request.name}`, retryable: false });
      }
      const parsed = tool.inputSchema.safeParse(request.arguments);
      if (!parsed.success)
        throw new JoymindError({ code: 'invalid_input', message: 'Invalid input for ' + request.name, retryable: false });
      const input = parsed.data;
      const execute = () => tool.execute(context.draft && tool.name === 'fs.write' ? context.draft.consume(input) : input, context);
      const output =
        this.writeLock && (tool.risk === 'write' || tool.risk === 'execute')
          ? await this.writeLock(context.workspacePath, context.signal, execute)
          : await execute();
      if (tool.outputSchema) tool.outputSchema.parse(output);
      const data = output && typeof output === 'object' ? (output as Record<string, unknown>) : {};
      return {
        status: 'success',
        content: output === undefined ? [] : [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }],
        metadata: {
          durationMs: Date.now() - started,
          truncated: data.truncated === true,
          retryable: false,
          ...(typeof data.exitCode === 'number' ? { exitCode: data.exitCode } : {}),
          ...(typeof data.discardedBytes === 'number' ? { discardedBytes: data.discardedBytes } : {}),
        },
      };
    } catch (error) {
      const normalized = normalizeError(error, 'tool_error');
      const toolError =
        error instanceof Error && error.name === 'ToolError'
          ? (error as Error & { content?: ToolResult['content']; truncated?: boolean; details?: Record<string, unknown> })
          : undefined;
      if (toolError?.details) normalized.details = toolError.details;
      const details = normalized.details;
      return {
        status: normalized.code === 'cancelled' ? 'cancelled' : 'error',
        content: toolError?.content?.length ? toolError.content : [{ type: 'text', text: normalized.message }],
        error: normalized,
        metadata: {
          durationMs: Date.now() - started,
          truncated: toolError?.truncated ?? false,
          retryable: normalized.retryable,
          ...(typeof details?.exitCode === 'number' || details?.exitCode === null ? { exitCode: details.exitCode } : {}),
          ...(typeof details?.discardedBytes === 'number' ? { discardedBytes: details.discardedBytes } : {}),
        },
      };
    }
  }
}
