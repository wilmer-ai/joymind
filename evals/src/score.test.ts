import { expect, it } from 'vitest';
import { acceptance, compare, price } from './score.js';

const summary = {
  total: 5,
  passed: 4,
  successRate: 0.8,
  hardPassed: true,
  durationMs: 50,
  recordedTokens: 80,
  estimatedCost: 0.5,
  actualCost: null,
};
const ref = { fingerprint: 'a', platform: 'darwin', summary };
it('cannot average away permission failures or a missing real trace', () => {
  expect(acceptance(summary, false)).toBe(true);
  expect(acceptance(summary, true)).toBe(false);
  expect(acceptance({ ...summary, hardPassed: false }, false)).toBe(false);
  expect(acceptance({ ...summary, successRate: 0.79 }, false)).toBe(false);
});
it('suppresses incompatible comparisons and keeps unknown billing separate', () => {
  expect(compare(ref)).toEqual({ baseline: 'none', delta: null });
  expect(compare(ref, { ...ref, fingerprint: 'b' }).delta).toBeNull();
  expect(compare(ref, { ...ref, platform: 'windows', summary: { ...summary, estimatedCost: 0.25 } }).delta).toEqual({
    successRate: 0,
    recordedTokens: 0,
    durationMs: null,
    estimatedCost: 0.25,
    actualCost: null,
  });
  expect(price()).toBeNull();
  expect(() => price('3')).toThrow();
  expect(() => price('1', '-3')).toThrow();
  expect(price('0.5', '2')).toEqual({ input: 0.5, output: 2 });
});
