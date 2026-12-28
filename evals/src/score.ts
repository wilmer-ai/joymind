export interface Summary {
  total: number;
  passed: number;
  successRate: number;
  hardPassed: boolean;
  durationMs: number;
  recordedTokens: number;
  estimatedCost: number | null;
  actualCost: number | null;
}
export interface Reference {
  fingerprint: string;
  platform: string;
  summary: Summary;
}
export function price(input?: string, output?: string) {
  if (input === undefined && output === undefined) return null;
  if (!input?.trim() || !output?.trim() || ![+input, +output].every((n) => Number.isFinite(n) && n >= 0))
    throw new Error('Supply two non-negative USD prices per million tokens');
  return { input: +input, output: +output };
}
export function acceptance(summary: Summary, live: boolean) {
  return summary.total > 0 && summary.hardPassed && summary.successRate >= 0.8 && (!live || summary.total === summary.passed);
}
function costDelta(now: number | null, then: number | null) {
  return typeof now === 'number' && typeof then === 'number' ? now - then : null;
}
export function compare(current: Reference, reference?: Reference) {
  if (!reference) return { baseline: 'none', delta: null };
  if (reference.fingerprint !== current.fingerprint) return { baseline: 'different', delta: null };
  const prev = reference.summary;
  const { summary } = current;
  return {
    baseline: 'matched',
    delta: {
      successRate: summary.successRate - prev.successRate,
      recordedTokens: summary.recordedTokens - prev.recordedTokens,
      durationMs: current.platform === reference.platform ? summary.durationMs - prev.durationMs : null,
      estimatedCost: costDelta(summary.estimatedCost, prev.estimatedCost),
      actualCost: costDelta(summary.actualCost, prev.actualCost),
    },
  };
}
