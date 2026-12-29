import { extractFile, listPackage } from '@electron/asar';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path';

const exe = process.env.JOYMIND_EXECUTABLE;
if (!exe || !isAbsolute(exe) || !statSync(exe).isFile())
  throw new Error('Set JOYMIND_EXECUTABLE to the absolute path of the packaged application');
const { version } = JSON.parse(readFileSync(resolve('../desktop/package.json'), 'utf8')) as { version: string };
// A pnpm workspace link can resolve imports in dev even when the packaged
// application is missing a dependency. Fail before Electron opens a modal.
const resources = process.platform === 'darwin' ? join(dirname(exe), '..', 'Resources') : join(dirname(exe), 'resources');
const archive = join(resources, 'app.asar');
const paths = new Set(listPackage(archive, { isPack: false }).map((p) => p.replaceAll('\\', '/').replace(/^\//, '')));
for (const entry of paths) {
  if (entry !== 'package.json' && !/^node_modules\/@joymind\/[^/]+\/package\.json$/.test(entry)) continue;
  const manifest = JSON.parse(extractFile(archive, normalize(entry)).toString()) as { dependencies?: Record<string, string> };
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    const target = 'node_modules/' + name + '/package.json';
    if (!paths.has(target) && !paths.has(dirname(entry).replaceAll('\\', '/') + '/' + target))
      throw new Error('Missing dependency in app.asar: ' + name + ' required by ' + entry);
  }
}
const packageDir = mkdtempSync(join(tmpdir(), 'joymind-install-'));
try {
  writeFileSync(join(packageDir, 'package.json'), '{"private":true}');
  copyFileSync(resolve('../desktop/release/joymind-cli-' + version + '.tgz'), join(packageDir, 'cli.tgz'));
  execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', './cli.tgz'], {
    cwd: packageDir,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  });
  const cli = realpathSync(join(packageDir, 'node_modules/@joymind/cli/index.js'));
  if (execFileSync(process.execPath, [cli, '--version'], { cwd: packageDir, encoding: 'utf8' }).trim() !== version)
    throw new Error('CLI version mismatch');
  console.log(JSON.stringify({ cli, version, executable: realpathSync(exe) }));
  const runner = createRequire(import.meta.url).resolve('@playwright/test/cli');
  execFileSync(process.execPath, [runner, 'test'], {
    stdio: 'inherit',
    env: { ...process.env, JOYMIND_CLI_ENTRY: cli, JOYMIND_PACKAGED: version, JOYMIND_DEV_SERVER_URL: '' },
  });
} finally {
  rmSync(packageDir, { recursive: true, force: true, maxRetries: 5 });
}
