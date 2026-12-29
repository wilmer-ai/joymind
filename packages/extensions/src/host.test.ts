import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseManifest, compare, type Manifest } from './manifest.js';
import { replySchema, sandbox } from './worker.js';
const fixture = readFileSync(new URL('../../../examples/extensions/uppercase.json', import.meta.url), 'utf8');
const valid = parseManifest(fixture);
const loop = 'AGFzbQEAAAABBgFgAX8BfwMCAQAFBAEBAQIHEAIGbWVtb3J5AgADcnVuAAAKCwEJAANADAALQQAL';
it('executes bounded UTF-8 in an isolated worker', async () => {
  expect(await sandbox(valid.spec.entry!, 'Hello, 世界')).toBe('HELLO, 世界');
  expect(compare('1.2.11', '1.2.9')).toBeGreaterThan(0);
});
it.each(['1.0.0', '0.5.1', '0.5', '0.05.0', '0.4.0-beta'])('refuses unsupported minimum version %s', (v) => {
  const m = structuredClone(valid);
  m.spec.minHostVersion = v;
  expect(() => parseManifest(JSON.stringify(m))).toThrow();
});
it('rejects new API majors, undeclared capabilities, duplicate permissions and unknown keys', () => {
  for (const change of [
    (m: Manifest) => Object.assign(m, { extra: true }),
    (m: Manifest) => Object.assign(m, { apiVersion: 'joymind.dev/v2' }),
    (m: Manifest) => m.spec.permissions.pop(),
    (m: Manifest) => m.spec.permissions.fill('tools.register'),
    (m: Manifest) => Object.assign(m.spec, { path: 'bad' }),
  ]) {
    const m = structuredClone(valid);
    change(m);
    expect(() => parseManifest(JSON.stringify(m))).toThrow();
  }
});
it('rejects invalid replies, input overflow, host imports, unbounded allocation and oversized output', async () => {
  for (const data of [
    { v: 2, text: '' },
    { v: 1, text: '', ipc: true },
    { v: 1, text: 1 },
  ])
    expect(replySchema.safeParse(data).success).toBe(false);
  await expect(sandbox(valid.spec.entry!, 'x'.repeat(32769))).rejects.toThrow();
  const prefix = Buffer.from(valid.spec.entry!, 'base64').subarray(0, 8);
  const imports = Buffer.concat([prefix, Buffer.from([2, 1, 0])]).toString('base64');
  const huge = Buffer.from(valid.spec.entry!, 'base64');
  huge[huge.indexOf(Buffer.from([5, 4, 1, 1, 1, 1])) + 5] = 50;
  for (const entry of [imports, huge.toString('base64'), 'AGFzbQEAAAABBgFgAX8BfwMCAQAFBAEBAQIHEAIGbWVtb3J5AgADcnVuAAAKCAEGAEHAuAIL'])
    await expect(sandbox(entry, 'test')).rejects.toThrow();
});
it('terminates a busy worker on cancellation or deadline', async () => {
  await expect(sandbox(loop, 'busy', undefined, 200)).rejects.toThrow(/timeout/);
  const controller = new AbortController();
  const pending = sandbox(loop, 'busy', controller.signal);
  setTimeout(() => controller.abort(), 50);
  await expect(pending).rejects.toThrow(/cancel/);
});
