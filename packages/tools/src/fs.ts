import { lstatSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { privateDirectory, withResource, withWorkspaceWrite } from './locks.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { realpath, open, readFile, readdir, rm, stat, writeFile, link, rename, lstat } from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { z } from 'zod';
import type { FileCheckpoint, ToolContext, ToolDefinition, WorkspaceWrites } from '@joymind/core';
import { projectFilter } from './project.js';
import { approvalRequired, ToolError } from './errors.js';
import { resolveWorkspacePath, sensitive } from './paths.js';

const MAX_READ_BYTES = 1024 * 1024;
const MAX_WRITE_BYTES = 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;

const readInput = z.object({
  path: z.string().min(1),
  maxBytes: z.number().int().min(1).max(MAX_READ_BYTES).default(256 * 1024),
}).strict();
const listInput = z.object({
  path: z.string().min(1).default('.'),
  maxEntries: z.number().int().min(1).max(1000).default(200),
}).strict();
const searchInput = z.object({
  query: z.string().min(1).max(1000),
  path: z.string().min(1).default('.'),
  caseSensitive: z.boolean().default(true),
  maxResults: z.number().int().min(1).max(200).default(100),
  maxFileBytes: z.number().int().min(1).max(MAX_SEARCH_FILE_BYTES).default(256 * 1024),
  maxFiles: z.number().int().min(1).max(10_000).default(1000),
}).strict();
const writeInput = z.object({
  path: z.string().min(1),
  content: z.string().refine((value) => Buffer.byteLength(value, 'utf8') <= MAX_WRITE_BYTES, {
    message: `Content must not exceed ${MAX_WRITE_BYTES} UTF-8 bytes`,
  }),
}).strict();
const deleteInput = z.object({
  path: z.string().min(1),
  recursive: z.boolean().default(false),
}).strict();

const readOutput = z.object({
  path: z.string(), content: z.string(), size: z.number(), truncated: z.boolean(),
});
const listOutput = z.object({
  path: z.string(),
  entries: z.array(z.object({ name: z.string(), type: z.enum(['file', 'directory', 'symlink', 'other']) })),
  truncated: z.boolean(),
});
const searchOutput = z.object({
  matches: z.array(z.object({ path: z.string(), line: z.number(), text: z.string() })),
  filesSearched: z.number(),
  truncated: z.boolean(),
});
const writeOutput = z.object({ path: z.string(), bytesWritten: z.number(), diff: z.string() });
const deleteOutput = z.object({ path: z.string(), recursive: z.boolean() });

type ReadInput = z.infer<typeof readInput>;
type ListInput = z.infer<typeof listInput>;
type SearchInput = z.infer<typeof searchInput>;
type WriteInput = z.infer<typeof writeInput>;
type DeleteInput = z.infer<typeof deleteInput>;

function modelSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: 'draft-07' });
}

function containsBinaryData(content: Buffer): boolean {
  return content.includes(0);
}

async function readLimited(filePath: string, maxBytes: number): Promise<{ content: Buffer; size: number; truncated: boolean }> {
  const handle = await open(filePath, 'r');
  try {
    const fileStat = await handle.stat();
    if (!fileStat.isFile()) throw new ToolError('tool_error', `Not a regular file: ${filePath}`);
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return {
      content: buffer.subarray(0, Math.min(bytesRead, maxBytes)),
      size: fileStat.size,
      truncated: bytesRead > maxBytes || fileStat.size > maxBytes,
    };
  } finally {
    await handle.close();
  }
}

async function executeRead(input: ReadInput, context: ToolContext) {
  const resolved = await resolveWorkspacePath(context.workspacePath, input.path, { allowWorkspaceRoot: true });
  const result = await readLimited(resolved, input.maxBytes);
  if (containsBinaryData(result.content)) {
    throw new ToolError('tool_error', `Binary files are not supported: ${input.path}`);
  }
  return {
    path: input.path,
    content: result.content.toString('utf8'),
    size: result.size,
    truncated: result.truncated,
  };
}

async function executeList(input: ListInput, context: ToolContext) {
  const resolved = await resolveWorkspacePath(context.workspacePath, input.path, { allowWorkspaceRoot: true });
  const entries = (await readdir(resolved, { withFileTypes: true })).filter(entry => !sensitive(entry.name));
  entries.sort((left, right) => left.name.localeCompare(right.name));
  const selected = entries.slice(0, input.maxEntries);
  return {
    path: input.path,
    entries: selected.map((entry) => ({
      name: entry.name,
      type: entry.isFile() ? 'file' as const : entry.isDirectory() ? 'directory' as const : entry.isSymbolicLink() ? 'symlink' as const : 'other' as const,
    })),
    truncated: entries.length > selected.length,
  };
}

async function executeSearch(input: SearchInput, context: ToolContext) {
  const root = await resolveWorkspacePath(context.workspacePath, input.path, { allowWorkspaceRoot: true });
  const matches: Array<{ path: string; line: number; text: string }> = [];
  const visible = projectFilter(await realpath(context.workspacePath));
  const pending = [root];
  let filesSearched = 0;
  const query = input.caseSensitive ? input.query : input.query.toLocaleLowerCase();

  while (pending.length > 0 && matches.length < input.maxResults && filesSearched < input.maxFiles) {
    if (context.signal.aborted) throw new ToolError('cancelled', 'Search was cancelled');
    const current = pending.pop();
    if (current === undefined) break;
    const currentStat = await stat(current);
    if (!await visible(current, currentStat.isDirectory())) continue;
    if (currentStat.isDirectory()) {
      const entries = await readdir(current, { withFileTypes: true });
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (entry !== undefined && !sensitive(entry.name) && !entry.isSymbolicLink()) pending.push(path.join(current, entry.name));
      }
      continue;
    }
    if (!currentStat.isFile() || currentStat.size > input.maxFileBytes) continue;
    filesSearched += 1;
    const file = await readFile(current);
    if (containsBinaryData(file)) continue;
    const lines = file.toString('utf8').split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length && matches.length < input.maxResults; lineIndex += 1) {
      const line = lines[lineIndex] ?? '';
      const compared = input.caseSensitive ? line : line.toLocaleLowerCase();
      if (compared.includes(query)) {
        matches.push({
          path: path.relative(root, current) || path.basename(current),
          line: lineIndex + 1,
          text: line.length > 500 ? `${line.slice(0, 500)}…` : line,
        });
      }
    }
  }
  const truncated = matches.length >= input.maxResults || filesSearched >= input.maxFiles || pending.length > 0;
  return { matches, filesSearched, truncated };
}

function digest(value: Buffer | string) { return createHash('sha256').update(value).digest('hex'); }

async function previewWrite(input: WriteInput, context: ToolContext) {
  const resolved = await resolveWorkspacePath(context.workspacePath, input.path, {allowMissing:true});
  const info = await stat(resolved).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (info && (!info.isFile() || info.size > MAX_WRITE_BYTES)) throw new ToolError('permission_denied', 'Only regular files up to 1 MiB may be replaced');
  const previous = info ? await readFile(resolved) : Buffer.alloc(0);
  if (containsBinaryData(previous) || !previous.equals(Buffer.from(previous.toString()))) throw new ToolError('permission_denied', 'Cannot replace non-UTF-8 content');
  return { resolved, exists: !!info, mode: info ? info.mode & 0o777 : 0o600, before: digest(previous), after: digest(input.content),
    diff: createTwoFilesPatch(input.path, input.path, previous.toString(), input.content, '', '', { context: 3 }) };
}

async function previewDelete(input: DeleteInput, context: ToolContext) {
  const resolved = await resolveWorkspacePath(context.workspacePath, input.path);
  const hash = createHash('sha256');
  let entries = 0;
  let bytes = 0;
  async function visit(target: string) {
    context.signal.throwIfAborted();
    const info = await lstat(target);
    if (++entries > 1000 || (!info.isDirectory() && !info.isFile()) || sensitive(path.basename(target))) throw new ToolError('permission_denied','Unsafe or oversized deletion');
    hash.update(JSON.stringify([target, info.mode, info.size]));
    if (info.isDirectory()) {
      if (!input.recursive) throw new ToolError('permission_denied','Directory deletion requires recursive approval');
      for (const name of (await readdir(target)).sort()) await visit(path.join(target,name));
    } else {
      bytes += info.size;
      if (bytes > 16 * MAX_WRITE_BYTES) throw new ToolError('permission_denied','Deletion exceeds preview limit');
      hash.update(digest(await readFile(target)));
    }
  }
  await visit(resolved);
  return { resolved, exists:true, before:hash.digest('hex'), entries, bytes, recursive:input.recursive };
}

// Cooperating Joymind writers use a common exclusive lock. External editors are
// checked again immediately before replacement but are not subject to this lock.
async function guarded<T extends {resolved:string}, R>(context:ToolContext, inspect:()=>Promise<T>, operation:(snapshot:T, check:()=>Promise<void>)=>Promise<R>) {
  const snapshot = await inspect();
  return withResource('file:' + snapshot.resolved, context.signal, async () => {
    const check = async () => {
      if (!isDeepStrictEqual(context.expectedPreview ?? snapshot, await inspect()) || (context.validUntil && Date.now() >= context.validUntil)) throw new ToolError('stale_preview','File preview has changed');
      context.signal.throwIfAborted();
    };
    return await operation(snapshot,check);
  });
}

async function checkpoint(
  context: ToolContext,
  resolved: string,
  exists: boolean,
  after: string | null,
  afterMode: number | null,
  expected?: string,
  temporary?: string,
) {
  if (!context.checkpoint) return;
  const info = exists ? await lstat(resolved) : undefined;
  if (info && (!info.isFile() || info.size > MAX_WRITE_BYTES)) {
    if (context.draft) throw conflict();
    return;
  }
  const bytes = info ? await readFile(resolved) : Buffer.alloc(0);
  if (expected && digest(bytes) !== expected) throw new ToolError('stale_preview', 'Original content changed');
  if (bytes.length > MAX_WRITE_BYTES || containsBinaryData(bytes) || !bytes.equals(Buffer.from(bytes.toString()))) {
    if (context.draft) throw conflict();
    return;
  }
  const root = await realpath(context.workspacePath);
  await context.checkpoint(
    {
      path: path.relative(root, resolved),
      before: exists ? digest(bytes) : null,
      after,
      afterMode,
      mode: info ? info.mode & 0o777 : 0o600,
      ...(temporary ? { temporary } : {}),
    },
    bytes.toString(),
  );
}

async function executeWrite(input: WriteInput, context: ToolContext) {
  if (context.approved !== true) throw approvalRequired('fs.write');
  return guarded(
    context,
    () => previewWrite(input, context),
    async ({ resolved, diff, mode, exists, before }, check) => {
      const temporary = path.join(path.dirname(resolved), '.joymind-write-' + randomUUID());
      const handle = await open(temporary, 'wx', mode);
      try {
        try {
          await checkpoint(
            context,
            resolved,
            exists,
            digest(input.content),
            (await handle.stat()).mode & 0o777,
            before,
            context.draft ? path.basename(temporary) : undefined,
          );
          await handle.writeFile(input.content);
        } finally {
          await handle.close();
        }
        if (context.draft) {
          const prepared = await lstat(temporary);
          if (
            !prepared.isFile() ||
            prepared.size !== Buffer.byteLength(input.content) ||
            digest(await readFile(temporary)) !== digest(input.content)
          )
            throw conflict();
        }
        await check();
        if (exists) await rename(temporary, resolved);
        else await link(temporary, resolved);
      } finally {
        await rm(temporary, { force: true });
      }
      return { path: input.path, bytesWritten: Buffer.byteLength(input.content, 'utf8'), diff };
    },
  );
}

async function executeDelete(input: DeleteInput, context: ToolContext) {
  if (context.approved !== true) throw approvalRequired('fs.delete');
  return guarded(context, () => previewDelete(input,context), async ({resolved},check) => {
    await checkpoint(context, resolved, true, null, null);
    await check();
    await rm(resolved, { recursive: input.recursive, force: false });
    return { path: input.path, recursive: input.recursive };
  });
}

export function createFileTools(): ToolDefinition[] {
  return [
    {
      name: 'fs.read', version: '0.1.0', description: 'Read a UTF-8 text file inside the workspace, with a byte limit.',
      inputSchema: readInput, outputSchema: readOutput, jsonSchema: modelSchema(readInput), risk: 'read',
      capabilities: ['filesystem:read'], idempotency: 'safe', execute: executeRead,
    },
    {
      name: 'fs.list', version: '0.1.0', description: 'List one directory inside the workspace without following symlinks.',
      inputSchema: listInput, outputSchema: listOutput, jsonSchema: modelSchema(listInput), risk: 'read',
      capabilities: ['filesystem:read'], idempotency: 'safe', execute: executeList,
    },
    {
      name: 'fs.search', version: '0.1.0', description: 'Search UTF-8 text below a workspace path with file, result, and size limits.',
      inputSchema: searchInput, outputSchema: searchOutput, jsonSchema: modelSchema(searchInput), risk: 'read',
      capabilities: ['filesystem:read', 'filesystem:search'], idempotency: 'safe', execute: executeSearch,
    },
    {
      name: 'fs.write', version: '0.1.0', description: 'Create or replace one UTF-8 workspace file after approval and return a unified diff.',
      inputSchema: writeInput, outputSchema: writeOutput, jsonSchema: modelSchema(writeInput), risk: 'write',
      capabilities: ['filesystem:read', 'filesystem:write'], idempotency: 'idempotent', preview: previewWrite, execute: executeWrite,
    },
    {
      name: 'fs.delete', version: '0.1.0', description: 'Delete a workspace file or directory after approval; recursion is opt-in.',
      inputSchema: deleteInput, outputSchema: deleteOutput, jsonSchema: modelSchema(deleteInput), risk: 'write',
      capabilities: ['filesystem:delete'], idempotency: 'idempotent', preview: previewDelete, execute: executeDelete,
    },
  ];
}

async function inspectCheckpoint(root: string, point: FileCheckpoint) {
  const resolved = await resolveWorkspacePath(root, point.path, { allowMissing: true });
  if (resolved !== path.resolve(await realpath(root), point.path)) throw new Error('Checkpoint target moved');
  const info = await lstat(resolved).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return undefined;
  });
  if (info && (!info.isFile() || info.size > MAX_WRITE_BYTES)) throw new Error('Checkpoint target changed');
  const bytes = info ? await readFile(resolved) : Buffer.alloc(0);
  if ((info ? info.mode & 0o777 : null) !== point.afterMode || (info ? digest(bytes) : null) !== point.after) throw new Error('File changed after the agent edit');
  return { resolved, content: bytes.toString(), mode: info?.mode };
}

export async function checkpointDiff(root: string, point: FileCheckpoint, original: string) {
  const current = await inspectCheckpoint(root, point);
  return createTwoFilesPatch(point.path, point.path, original, current.content, '', '', { context: 3, timeout: 200 }) ?? '';
}

// Restore only the original bytes captured by the host. No renderer-supplied paths or content.
export async function restoreCheckpoint(root: string, point: FileCheckpoint, original: string) {
  if (point.before !== null && digest(original) !== point.before) throw new Error('Invalid checkpoint data');
  const context = { workspacePath: root, signal: new AbortController().signal };
  return withWorkspaceWrite(root, context.signal, () =>
    guarded(
      context,
      () => inspectCheckpoint(root, point),
      async ({ resolved }, check) => {
        if (point.before === null) {
          if (point.after === null) throw new Error('No file change');
          await check();
          await rm(resolved);
          return;
        }
        const temporary = path.join(path.dirname(resolved), '.joymind-write-' + randomUUID());
        await writeFile(temporary, original, { flag: 'wx', mode: point.mode & 0o777 });
        try {
          await check();
          if (point.after === null) await link(temporary, resolved);
          else await rename(temporary, resolved);
        } finally {
          await rm(temporary, { force: true });
        }
      },
    ),
  );
}

function draftDir(id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('Invalid staging ID');
  return path.join(privateDirectory(), 'draft-' + id);
}
const conflict = () => new ToolError('merge_conflict', 'Merge conflict: workspace or proposal changed');
function discard(id: string) {
  const dir = draftDir(id);
  try {
    if (!lstatSync(dir).isDirectory()) throw conflict();
    try {
      unlinkSync(path.join(dir, 'proposal'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    rmdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}
export const workspaceWrites: WorkspaceWrites = {
  lock: withWorkspaceWrite,
  discard,
  async capture(root, target, id) {
    const dir = draftDir(id);
    const file = path.join(dir, 'proposal');
    const baseline = await previewWrite({ path: target, content: '' }, { workspacePath: root, signal: new AbortController().signal });
    if (baseline.resolved !== path.resolve(await realpath(root), target))
      throw new ToolError('permission_denied', 'Indirect merge target');
    let staged: string | undefined;
    return {
      path: target,
      stage(value, preview) {
        const input = writeInput.parse(value);
        const next = preview as Awaited<ReturnType<typeof previewWrite>>;
        if (
          input.path !== target ||
          !next ||
          next.resolved !== baseline.resolved ||
          next.before !== baseline.before ||
          next.mode !== baseline.mode ||
          next.exists !== baseline.exists ||
          !next.diff ||
          input.content.includes('\0') ||
          Buffer.from(input.content).toString('utf8') !== input.content ||
          (next.exists && next.before === next.after)
        )
          throw conflict();
        if (staged !== undefined) {
          if (staged !== next.after) throw conflict();
          return;
        }
        mkdirSync(dir, { mode: 0o700 });
        writeFileSync(file, input.content, { mode: 0o600, flag: 'wx' });
        staged = next.after;
      },
      consume(value) {
        const input = writeInput.parse(value);
        if (!staged || input.path !== target || !lstatSync(dir).isDirectory()) throw conflict();
        const info = lstatSync(file);
        if (!info.isFile() || info.size > MAX_WRITE_BYTES) throw conflict();
        const bytes = readFileSync(file);
        if (digest(bytes) !== staged || !bytes.equals(Buffer.from(input.content))) throw conflict();
        staged = undefined;
        return { path: target, content: bytes.toString('utf8') };
      },
    };
  },
  async reconcile(root, point) {
    return withWorkspaceWrite(root, new AbortController().signal, async () => {
      try {
        const current = await previewWrite(
          { path: point.path, content: '' },
          { workspacePath: root, signal: new AbortController().signal },
        );
        if (current.resolved !== path.resolve(await realpath(root), point.path)) return 'conflict';
        if (point.temporary && /^\.joymind-write-[a-f0-9-]{36}$/.test(point.temporary)) {
          const leftover = path.join(path.dirname(current.resolved), point.temporary);
          const info = await lstat(leftover).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== 'ENOENT') throw e;
            return undefined;
          });
          if (
            info &&
            info.isFile() &&
            info.size <= MAX_WRITE_BYTES &&
            (info.size === 0 || digest(await readFile(leftover)) === point.after)
          )
            await rm(leftover, { force: true });
        }
        if (current.exists && current.before === point.after && current.mode === point.afterMode) return 'applied';
        if (!current.exists ? point.before === null : current.before === point.before && point.mode === current.mode)
          return 'unchanged';
      } catch {
        /* A moved, binary or inaccessible target must be reviewed manually. */
      }
      return 'conflict';
    });
  },
};
