import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { z } from 'zod';
import { ToolError } from '../errors.js';
import { terminateProcessTree } from '../shell.js';

const frame = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number().int(), z.string().max(128)]).optional(),
  method: z.string().max(128).optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
const maxBytes = 128 * 1024;

export class StdioSession {
  private child: ChildProcessWithoutNullStreams;
  private serial = 0;
  private pending = new Map<number, { finish: (error?: Error, result?: unknown) => void }>();
  private tail: Buffer = Buffer.alloc(0);
  private closing: Promise<void> | undefined;
  private stderrBytes = 0;
  get closed() {
    return !!this.closing;
  }

  constructor(
    command: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    private timeoutMs: number,
    private log: (s: string) => void,
    private invalidate: () => void,
  ) {
    this.child = spawn(command, args, {
      cwd,
      env,
      stdio: 'pipe',
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const fail = () => void this.close('Server disconnected');
    this.child.once('error', fail).once('exit', fail);
    this.child.stdin.on('error', fail);
    this.child.stdout.on('error', fail).on('data', (chunk: Buffer) => {
      try {
        this.consume(chunk);
      } catch {
        void this.close('Malformed MCP message');
      }
    });
    // Never forward third-party stderr, even when it spans multiple chunks.
    this.child.stderr.on('error', fail).on('data', (b: Buffer) => {
      if (!this.stderrBytes) this.log('Server stderr suppressed');
      if ((this.stderrBytes += b.length) > maxBytes) void this.close('Stderr limit exceeded');
    });
  }
  private consume(chunk: Buffer) {
    if (this.closed) return;
    this.tail = Buffer.concat([this.tail, chunk]);
    let index: number;
    while ((index = this.tail.indexOf(10)) !== -1) {
      if (index > maxBytes) return void this.close('MCP frame too large');
      const bytes = this.tail.subarray(0, index);
      this.tail = this.tail.subarray(index + 1);
      if (!bytes.length) continue;
      const msg = frame.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (msg.method) {
        if (msg.method === 'notifications/tools/list_changed') return void this.close('Tool list changed. Restart and confirm again');
        if (msg.id !== undefined)
          this.send({
            id: msg.id,
            ...(msg.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Unsupported method' } }),
          });
        continue;
      }
      if (typeof msg.id !== 'number' || !this.pending.has(msg.id) || (msg.error === undefined) === (msg.result === undefined))
        return void this.close('Unexpected response');
      this.pending
        .get(msg.id)!
        .finish(msg.error === undefined ? undefined : new ToolError('tool_error', 'MCP request rejected'), msg.result);
    }
    if (this.tail.length > maxBytes) void this.close('MCP frame too large');
  }
  send(payload: object) {
    if (this.closed) throw new ToolError('tool_error', 'MCP server stopped');
    const data = JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n';
    if (Buffer.byteLength(data) > maxBytes || this.child.stdin.writableLength > maxBytes)
      throw new ToolError('invalid_input', 'MCP input limit exceeded');
    this.child.stdin.write(data);
  }
  request(method: string, params: object, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    if (this.pending.size >= 8) throw new ToolError('tool_error', 'MCP server busy');
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const finish = (error?: Error, result?: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        this.pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      };
      const end = (why: string) => {
        try {
          this.send({ method: 'notifications/cancelled', params: { requestId: id, reason: why } });
        } catch {
          /* Broken pipe */
        }
        finish(new ToolError(why === 'Cancelled' ? 'cancelled' : 'timeout', why));
        void this.close(why);
      };
      const cancel = () => end('Cancelled');
      const timer = setTimeout(() => end('MCP timeout'), this.timeoutMs);
      this.pending.set(id, { finish });
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        this.send({ id, method, params });
      } catch {
        finish(new ToolError('tool_error', 'MCP send failed'));
      }
    });
  }
  close(reason = 'Server stopped'): Promise<void> {
    if (this.closing) return this.closing;
    this.log(reason);
    for (const p of this.pending.values()) p.finish(new ToolError('tool_error', reason));
    this.child.stdin.end();
    this.closing = terminateProcessTree(this.child);
    this.invalidate();
    return this.closing;
  }
}
