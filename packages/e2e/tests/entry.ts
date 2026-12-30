import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { _electron, test } from '@playwright/test';

const packaged = process.env.JOYMIND_PACKAGED;
const exe = process.env.JOYMIND_EXECUTABLE;
if (packaged && (!exe || !process.env.JOYMIND_CLI_ENTRY)) throw new Error('Missing release paths');
export const cliEntry = process.env.JOYMIND_CLI_ENTRY ?? resolve('../cli/dist/index.js');
export const electron = {
  async launch(options: Parameters<typeof _electron.launch>[0]) {
    if (exe && options?.executablePath !== exe) throw new Error('Refusing source fallback');
    // Set Playwright's macOS keychain switch before packaged Electron initializes
    // native storage. A different signing identity must not prompt for the user's keys.
    const launchOptions = exe && process.platform === 'darwin'
      ? { ...options, args: ['--use-mock-keychain', ...(options?.args ?? [])] }
      : options;
    const application = await _electron.launch(launchOptions);
    if (!exe) return application;
    try {
      const actual = await application.evaluate(({ app }) => ({
        path: app.getPath('exe'),
        packaged: app.isPackaged,
        version: app.getVersion(),
        resources: process.resourcesPath,
      }));
      console.log(JSON.stringify({ test: test.info().title, ...actual, ...(packaged ? { cli: cliEntry } : {}) }));
      if (!actual.packaged || realpathSync(actual.path) !== realpathSync(exe) || (packaged && packaged !== actual.version))
        throw new Error('Unexpected Electron executable or release version');
      if (packaged)
        for (const name of [
          'LICENSE',
          'THIRD_PARTY_NOTICES.txt',
          'Electron-LICENSE',
          'Electron-LICENSES.chromium.html',
          'agent-definition.v1alpha1.json',
          'extension.v1alpha1.json',
        ])
          realpathSync(join(actual.resources, 'metadata', name));
      return application;
    } catch (error) {
      await application.close();
      throw error;
    }
  },
};
