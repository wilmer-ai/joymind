import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolContext } from '@joymind/core';
import { projectContext, createBuiltinTools, executeTool } from './index.js';

let workspacePath: string;
let context: ToolContext;

beforeEach(async () => {
  workspacePath = await mkdtemp(join(tmpdir(), 'joymind-tools-'));
  context = { workspacePath, signal: new AbortController().signal };
});

afterEach(async () => {
  await rm(workspacePath, { recursive: true, force: true });
});

async function call(name: string, args: unknown, overrides: Partial<ToolContext> = {}) {
  return executeTool(createBuiltinTools(), {
    id: 'call-1',
    runId: 'run-1',
    name,
    arguments: args,
  }, { ...context, ...overrides });
}

describe('fs.write', () => {
  it('requires approval without modifying the file', async () => {
    const result = await call('fs.write', { path: 'note.txt', content: 'approved text' });

    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('approval_required');
    expect(result.metadata).toMatchObject({ truncated: false, retryable: false });
    await expect(readFile(join(workspacePath, 'note.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes an approved change and returns its diff', async () => {
    await writeFile(join(workspacePath, 'note.txt'), 'before\n');

    const result = await call('fs.write', { path: 'note.txt', content: 'after\n' }, { approved: true });

    expect(result.status).toBe('success');
    expect(result.content[0]).toMatchObject({ type: 'text' });
    expect(result.content[0]?.type === 'text' && result.content[0].text).toContain('-before');
    expect(result.content[0]?.type === 'text' && result.content[0].text).toContain('+after');
    await expect(readFile(join(workspacePath, 'note.txt'), 'utf8')).resolves.toBe('after\n');
  });
});

describe('workspace file safety', () => {
  it.each(['../outside.txt', '/absolute/path', 'C:\\\\outside.txt'])('rejects escaping path %s', async (requestedPath) => {
    const result = await call('fs.read', { path: requestedPath });

    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('permission_denied');
  });

  it('rejects a symlink that resolves outside the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'joymind-outside-'));
    try {
      await writeFile(join(outside, 'secret.txt'), 'secret');
      await symlink(outside, join(workspacePath, 'escape'), 'junction');

      const result = await call('fs.read', { path: 'escape/secret.txt' });

      expect(result.status).toBe('error');
      expect(result.error?.code).toBe('permission_denied');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('does not delete a file before approval', async () => {
    await writeFile(join(workspacePath, 'keep.txt'), 'keep');

    const result = await call('fs.delete', { path: 'keep.txt' });

    expect(result.error?.code).toBe('approval_required');
    await expect(readFile(join(workspacePath, 'keep.txt'), 'utf8')).resolves.toBe('keep');
  });

  it('limits file reads and reports truncation', async () => {
    await writeFile(join(workspacePath, 'large.txt'), 'x'.repeat(4096));

    const result = await call('fs.read', { path: 'large.txt', maxBytes: 128 });

    expect(result.status).toBe('success');
    expect(result.metadata.truncated).toBe(true);
    const output = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}');
    expect(output.content).toHaveLength(128);
    expect(output.size).toBe(4096);
  });

  it('searches text with bounded results', async () => {
    await writeFile(join(workspacePath, 'a.txt'), 'needle one\nneedle two\n');

    const result = await call('fs.search', { query: 'needle', maxResults: 1 });

    expect(result.status).toBe('success');
    expect(result.metadata.truncated).toBe(true);
    const output = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}');
    expect(output.matches).toEqual([{ path: 'a.txt', line: 1, text: 'needle one' }]);
  });

  it('previews a unified write diff without modifying the file', async () => {
    await writeFile(join(workspacePath, 'existing.txt'), 'before\n');
    const tool = createBuiltinTools().find((candidate) => candidate.name === 'fs.write');
    const previewWrite = tool?.preview?.bind(tool);
    expect(previewWrite).toBeDefined();
    const preview = await previewWrite?.({ path: 'existing.txt', content: 'after\n' }, context);
    expect(JSON.stringify(preview)).toContain('-before');
    expect(JSON.stringify(preview)).toContain('+after');
    await expect(readFile(join(workspacePath, 'existing.txt'), 'utf8')).resolves.toBe('before\n');
  });
});

it('protects a newly created file against concurrent stale writes and deletes',async()=>{
 const path='one.txt';
 const tool=createBuiltinTools().find(t=>t.name==='fs.write')!;
 const input={path,content:'one'};
 const expectedPreview=await tool.preview?.(input,context);
 const results=await Promise.all([1,2].map(()=>call('fs.write',input,{approved:true,expectedPreview})));
 expect(results.filter(r=>r.status==='success')).toHaveLength(1);
 const del=createBuiltinTools().find(t=>t.name==='fs.delete')!;
 const old=await del.preview?.({path,recursive:false},context);
 await writeFile(join(workspacePath,path),'two');
 expect((await call('fs.delete',{path},{approved:true,expectedPreview:old})).error?.code).toBe('stale_preview');
 expect((await call('fs.write',input,{approved:true,validUntil:Date.now()-1})).error?.code).toBe('stale_preview');
 expect(await readFile(join(workspacePath,path),'utf8')).toBe('two');
});

it('omits sensitive files from read, listing and search',async()=>{
 await writeFile(join(workspacePath,'.env.local'),'needle');
 expect((await call('fs.read',{path:'.env.local'})).error?.code).toBe('permission_denied');
 expect(JSON.stringify((await call('fs.list',{})).content)).not.toContain('.env.local');
 expect(JSON.stringify((await call('fs.search',{query:'needle'})).content)).not.toContain('needle');
});

describe('project files', () => {
  it('applies nested ignore files, skips sensitive inputs and only includes opted-in instructions', async () => {
    const root = workspacePath;
    await mkdir(join(root,'doc'));
    await writeFile(join(root,'.gitignore'), '*.tmp\n');
    await writeFile(join(root,'AGENTS.md'),'Root instructions');
    await writeFile(join(root,'doc','AGENTS.md'),'Nested instructions');
    await writeFile(join(root,'doc','.gitignore'), 'hidden*\n!included.tmp\n');
    await writeFile(join(root,'doc','hidden.md'),'private needle');
    await writeFile(join(root,'doc','ignored.tmp'),'ignored needle');
    await writeFile(join(root,'doc','included.tmp'),'visible needle');
    await writeFile(join(root,'doc','.env'),'sensitive needle');
    await writeFile(join(root,'doc','ok.txt'),'token=secret-token-value');
    const preview = await projectContext(root, ['doc'], false);
    expect(preview.content).not.toMatch(/(sensitive|private|ignored) needle|secret-token-value|instructions/);
    expect(preview.content).toContain('visible needle');
    const enabled = await projectContext(root, ['doc'], true);
    expect(enabled.content).toContain('Root instructions');
    expect(enabled.content).toContain('Nested instructions');
    expect(enabled.tokens).toBeGreaterThan(0);
    expect(enabled.digest).not.toBe(preview.digest);
    await writeFile(join(root,'doc','included.tmp'),'modified needle');
    expect((await projectContext(root, ['doc'], true)).digest).not.toBe(enabled.digest);
    const result = await call('fs.search', {query:'needle'});
    expect(JSON.stringify(result)).toContain('modified needle');
    expect(JSON.stringify(result)).not.toMatch(/(sensitive|private|ignored) needle/);
    await expect(projectContext(root,['doc/.env'],false)).rejects.toThrow();
    await expect(projectContext(root,['doc/ignored.tmp'],false)).rejects.toThrow();
    await expect(projectContext(root,['../other'],false)).rejects.toThrow();
  });
  it('refuses binary and oversized references instead of silently sending them', async () => {
    await writeFile(join(workspacePath,'binary'),Buffer.from([0,123]));
    await writeFile(join(workspacePath,'large'),'x'.repeat(33000));
    for (const source of ['binary','large']) await expect(projectContext(workspacePath,[source],false)).rejects.toThrow();
  });
});
