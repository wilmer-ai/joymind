import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { z } from 'zod';
import { agentDefinitionSchema, defaultAgent } from '@joymind/core';
import {extensionSchema} from '@joymind/runtime';

const command = process.argv[2];
const root = resolve(import.meta.dirname, '../../..');
const release = join(root, 'packages/desktop/release');
const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
type Manifest = { name: string; license?: string; version: string; dependencies?: Record<string, string> };
const manifest = (dir: string) => JSON.parse(read(join(dir, 'package.json'))) as Manifest;
const { version, engines } = manifest(root) as Manifest & { engines: { node: string } };
const schemaFile = 'agent-definition.' + defaultAgent.apiVersion.split('/')[1] + '.json';
const schema = JSON.stringify(z.toJSONSchema(agentDefinitionSchema, { target: 'draft-7', io: 'input' }), null, 2) + '\n';
const checked = (path: string, text: string) => {
  const location = join(root, path);
  if (command === 'update') {
    mkdirSync(resolve(location, '..'), { recursive: true });
    writeFileSync(location, text);
  } else if (read(location) !== text) throw new Error('Stale release file ' + path);
};
checked('schemas/' + schemaFile, schema);
const extensionFile='extension.v1alpha1.json';
const extensionJson=JSON.stringify(z.toJSONSchema(extensionSchema,{target:'draft-7',io:'input'}),null,2)+'\n';
checked('schemas/'+extensionFile,extensionJson);
const deps = new Map<string, { dir: string; license: string; text: string }>();
function dependency(dir: string, name: string) {
  const paths = createRequire(join(dir, 'package.json')).resolve.paths(name) ?? [];
  const path = paths.map((p) => join(p, name)).find((p) => existsSync(join(p, 'package.json')));
  if (!path) throw new Error('Missing ' + name);
  return realpathSync(path);
}
const visited = new Set<string>();
function visit(dir: string) {
  if (visited.has(dir)) return;
  visited.add(dir);
  const pkg = manifest(dir);
  const id = pkg.name + '@' + pkg.version;
  if (pkg.name.startsWith('@joymind/')) {
    if (pkg.version !== version) throw new Error('Inconsistent version ' + id);
  } else {
    const licenses = readdirSync(dir)
      .filter((f) => /^(license|notice|copying)([.-]|$)/i.test(f))
      .sort();
    if (!licenses.length || !pkg.license) throw new Error('Missing notices for ' + id);
    deps.set(id, { dir, license: pkg.license, text: licenses.map((f) => read(join(dir, f))).join('\n') });
  }
  for (const name of Object.keys(pkg.dependencies ?? {})) visit(dependency(dir, name));
}
for (const entry of ['desktop', 'app', 'cli']) visit(realpathSync(join(root, 'packages', entry)));
const electron = dependency(join(root, 'packages/desktop'), 'electron');
const entries = [...deps].sort(([a], [b]) => (a < b ? -1 : 1));
const inventory = [
  '# Joymind ' + version + ' 第三方运行时依赖',
  '',
  '以下为桌面、渲染器及 CLI 的生产依赖并集。发布物的 THIRD_PARTY_NOTICES.txt 含许可证原文。',
  '桌面包另附 Electron LICENSE 和 LICENSES.chromium.html。构建与测试工具不随应用分发。',
  '',
  '| 包与版本 | 许可 |',
  '| --- | --- |',
  ...entries.map(([name, pkg]) => '| ' + name + ' | ' + pkg.license + ' |'),
  '| electron@' + manifest(electron).version + ' | MIT + Chromium notices |',
  '',
].join('\n');
checked('docs/third-party.md', inventory);
function metadata(dir: string) {
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(root, 'LICENSE'), join(dir, 'LICENSE'));
  writeFileSync(join(dir, schemaFile), schema);
  writeFileSync(join(dir,extensionFile),extensionJson);
  writeFileSync(
    join(dir, 'THIRD_PARTY_NOTICES.txt'),
    entries.map(([id, pkg]) => id + ' — ' + pkg.license + '\n' + pkg.text).join('\n\n'),
  );
}
if (command === 'desktop') {
  const dir = join(release, 'metadata');
  metadata(dir);
  for (const file of ['LICENSE', 'LICENSES.chromium.html'])
    copyFileSync(join(electron, 'dist', file), join(dir, 'Electron-' + file));
}
if (command === 'cli') {
  const stage = mkdtempSync(join(tmpdir(), 'joymind-cli-'));
  try {
    metadata(stage);
    const native = dependency(join(root, 'packages/desktop'), 'better-sqlite3');
    const addon = dependency(native, 'node-addon-api');
    // Bundle the locked N-API binaries for offline installation. Never copy a
    // local node-gyp build, pnpm links or the developer's node_modules tree.
    for (const path of [native, addon]) {
      cpSync(path, join(stage, 'node_modules', manifest(path).name), {
        recursive: true,
        filter: (f) => !['node_modules', 'build'].includes(basename(f)),
      });
    }
    writeFileSync(
      join(stage, 'package.json'),
      JSON.stringify(
        {
          name: '@joymind/cli',
          version,
          engines,
          license: 'MIT',
          type: 'module',
          bin: { joymind: 'index.js' },
          dependencies: { 'better-sqlite3': manifest(native).version },
          bundleDependencies: ['better-sqlite3'],
        },
        null,
        2,
      ),
    );
    await build({
      entryPoints: [join(root, 'packages/cli/dist/index.js')],
      platform: 'node',
      target: 'node22',
      bundle: true,
      format: 'esm',
      external: ['better-sqlite3'],
      outfile: join(stage, 'index.js'),
      banner: { js: "import {createRequire as makeRequire} from 'node:module'; const require=makeRequire(import.meta.url);" },
    });
    execFileSync('npm', ['pack', '--ignore-scripts', '--silent'], {
      cwd: stage,
      shell: process.platform === 'win32',
      stdio: 'inherit',
    });
    mkdirSync(release, { recursive: true });
    const archive = 'joymind-cli-' + version + '.tgz';
    copyFileSync(join(stage, archive), join(release, archive));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
