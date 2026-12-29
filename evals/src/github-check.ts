import { spawnSync } from 'node:child_process';

function read(cmd: string, ...args: string[]) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000 });
  return r.status === 0 ? r.stdout.trim() : undefined;
}
const repo = 'wilmer-ai/joymind';
const remote = read('git', 'remote', 'get-url', '--push', 'origin');
const matches = remote === 'git@github.com:' + repo + '.git' || remote === 'https://github.com/' + repo + '.git';
const push = matches && read('git', 'push', '--dry-run', 'origin', 'HEAD:refs/heads/main') !== undefined;
const login = read('gh', 'api', 'user', '--jq', '.login');
const apiPush = read('gh', 'api', 'repos/' + repo, '--jq', '.permissions.push') === 'true';
const aligned = login?.toLowerCase() === 'wilmer-ai' && apiPush && push;
console.log({ repo, pushDryRun: push, githubLogin: login ?? 'unavailable', apiPush, aligned });
console.log('Actions write permission must be verified separately by an authorized dispatch or rerun.');
if (!aligned) process.exitCode = 2;
