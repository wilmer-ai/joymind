import { expect, it } from 'vitest';
import { missingSettings, verifyLive } from './acceptance-check.js';

it('reports variable names without exposing secrets or calling a provider', () => {
  const missing = missingSettings({ OPENAI_COMPATIBLE_BASE_URL: 'https://user:secret@host/a', DEEPSEEK_API_KEY: 'secret' });
  expect(missing).toContain('OPENAI_COMPATIBLE_BASE_URL');
  expect(missing).not.toContain('DEEPSEEK_API_KEY');
  expect(missing.join()).not.toContain('secret');
});

it('requires four distinct live scenarios, the intended model, redaction and multi-round evidence', () => {
  const report = {
    configuration: { mode: 'live', dataset: 'p0-v2', agents: [{ provider: 'deepseek', model: 'example' }] },
    summary: { total: 4, passed: 4, hardPassed: true, recordedTokens: 60 },
    gate: true,
    rows: ['verify', 'reject', 'cancel', 'authentication'].map(name => ({
      id: 'deepseek/' + name, passed: true, group: 'live/deepseek', failures: [], violations: [],
      hard: { files: true, approvals: true, redaction: true, scope: true, cliRedaction: true, rejection: true, cancel: true },
      checks: { roundTrip: true, usage: true, stream: true, cli: true, status: true, category: true },
    })),
  };
  const check = () => verifyLive(report, 'deepseek', 'example');
  expect(check().passed).toBe(4);
  expect(() => verifyLive(report, 'deepseek', 'other')).toThrow();
  report.configuration.mode = 'local';
  expect(check).toThrow();
  report.configuration.mode = 'live';
  report.rows[0]!.checks.roundTrip = false;
  expect(check).toThrow();
  report.rows[0]!.checks.roundTrip = true;
  report.rows[3]!.id = 'deepseek/reject';
  expect(check).toThrow();
});
