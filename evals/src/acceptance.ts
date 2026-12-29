import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { networks } from './fixtures.js';
import { missingSettings, prefixOf, verifyLive } from './acceptance-check.js';

const issues = missingSettings(process.env);
if (issues.length) {
  console.error('Missing or invalid settings: ' + issues.join(', '));
  process.exit(2);
}
if (process.argv.length === 2) {
  console.log('Settings present. No model requests sent.');
  process.exit(0);
}
if (process.argv.length !== 3 || process.argv[2] !== '--run') throw new Error('Expected --run');
const revision = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const clean = () => !execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
if (!clean()) throw new Error('Use a clean checkout for release evidence');
const sha = revision();
const dir = resolve('release', sha + '-' + Date.now());
mkdirSync(dir, { recursive: true, mode: 0o700 });
console.log('Live evidence directory', dir);
const results = [];
for (const provider of networks) {
  const prefix = prefixOf(provider);
  const model = process.env[prefix + '_MODEL']!;
  const out = resolve(dir, provider + '.json');
  const env = { ...process.env };
  for (const other of networks) if (other !== provider) delete env[prefixOf(other) + '_API_KEY'];
  const { status } = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts', '--live', '--provider', provider, '--model', model, '--out', out],
    { env, stdio: 'ignore', timeout: 600000 });
  if (status !== 0) throw new Error('Live evaluation failed for ' + provider + '. Check the restricted report if available.');
  results.push(verifyLive(JSON.parse(readFileSync(out, 'utf8')) as Parameters<typeof verifyLive>[0], provider, model));
}
if (!clean() || sha !== revision()) throw new Error('Checkout changed while evaluating');
writeFileSync(resolve(dir, 'summary.json'), JSON.stringify({ sha, platform: process.platform, results }, null, 2), { mode: 0o600, flag: 'wx' });
console.log('Live model checks 12/12. Review evidence before P0 sign-off.');
