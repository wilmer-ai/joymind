import { expect, it } from 'vitest';
import { verifyNotary } from './verify-notary.js';

const id = '5b961f08-f6c6-4f4a-8060-1ef67f9a305b';
const digest = '21ac'.repeat(16);
const ok = { jobId: id, status: 'Accepted', sha256: digest };

it('accepts only a completed receipt bound to the exact uploaded file', () => {
  expect(() => verifyNotary({ ...ok, issues: null }, id, digest.toUpperCase())).not.toThrow();
});
it.each([
  { ...ok, status: 'Invalid' },
  { ...ok, status: 'In Progress' },
  { ...ok, jobId: '2a834587-5149-4e4d-8a8b-07f572f44254' },
  { ...ok, sha256: '00'.repeat(32) },
  { status: 'Accepted' },
])('rejects a failed, incomplete or mismatched notarization receipt %#', (value) => {
  expect(() => verifyNotary(value, id, digest)).toThrow(/receipt/);
});
