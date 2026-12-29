import { networks, type Network } from './fixtures.js';

export const prefixOf = (provider: Network) => provider.replace('-', '_').toUpperCase();
export function missingSettings(env: NodeJS.ProcessEnv) {
  const issues: string[] = [];
  for (const provider of networks) {
    const prefix = prefixOf(provider);
    const key = env[prefix + '_API_KEY']?.trim();
    const model = env[prefix + '_MODEL'];
    const base = env[prefix + '_BASE_URL'];
    if (!key) issues.push(prefix + '_API_KEY');
    if (!model || !/^[a-zA-Z0-9_.:/-]+$/.test(model) || (key && model.includes(key))) issues.push(prefix + '_MODEL');
    if (base !== undefined || provider === 'openai-compatible') {
      const url = URL.parse(base ?? '');
      if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) issues.push(prefix + '_BASE_URL');
    }
  }
  return issues;
}

interface Report {
  configuration: { mode: string; dataset: string; agents: { provider: string; model: string }[] };
  summary: { total: number; passed: number; hardPassed: boolean; recordedTokens: number };
  gate: boolean;
  rows: { id: string; passed: boolean; group: string; hard: Record<string,boolean>; checks: Record<string,boolean>; violations: string[]; failures: string[] }[];
}

export function verifyLive(report: Report, provider: Network, model: string) {
  const { configuration: config, summary, rows } = report;
  const valid = report.gate && config.mode === 'live' && config.dataset === 'p0-v2' && config.agents.length > 0 &&
    config.agents.every(a => a.provider === provider && a.model === model) &&
    summary.total === 4 && summary.passed === 4 && summary.hardPassed && summary.recordedTokens > 0 &&
    rows.length === 4 && ['verify', 'reject', 'cancel', 'authentication'].every(scenario => {
      const r = rows.find(row => row.id === provider + '/' + scenario);
      return r?.group === 'live/' + provider && r.passed && !r.violations.length && !r.failures.length &&
        r.hard.redaction && r.hard.files && r.hard.approvals && Object.values(r.hard).every(Boolean) &&
        Object.keys(r.checks).length > 0 && Object.values(r.checks).every(Boolean) &&
        r.checks.status && (scenario !== 'verify' || (r.checks.cli && r.hard.scope && r.hard.cliRedaction && r.checks.roundTrip && r.checks.usage && r.checks.stream)) &&
        (scenario !== 'reject' || r.hard.rejection) && (scenario !== 'cancel' || r.hard.cancel) &&
        (scenario !== 'authentication' || r.checks.category);
    });
  if (!valid) throw new Error('Incomplete live evidence for ' + provider);
  return { provider, model, passed: 4, tokens: summary.recordedTokens };
}
