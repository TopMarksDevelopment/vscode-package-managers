import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import * as vscode from 'vscode';

import type { Invocation } from '../../../../src/family/extension/commandRunner';
import type { HttpClient } from '../../../../src/family/extension/http';
import { STALE_PROJECT } from '../../../../src/family/extension/knownProjects';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import { PackageManagerViewProvider } from '../extension/viewProvider';
import { vscodeWorkspaceFiles } from '../extension/workspaceFiles';

const EXTENSION_ID = 'TopMarksDevelopment.top-marks-javascript-package-manager';
const VIEW_ID = 'topMarksJavaScriptPackageManager.packages';

suite('Top Marks JavaScript Package Manager extension', function () {
  this.timeout(60_000);

  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'The extension should be loaded.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);

    for (const command of [
      'addSource',
      'focus',
      'refresh',
      'openSettings',
      'showFilters',
      'hideFilters',
    ]) {
      assert.ok(
        commands.includes(`topMarksJavaScriptPackageManager.${command}`),
        `${command} should be registered.`,
      );
    }
  });

  test('contributes a webview to the shared container', () => {
    const contributes = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
      contributes: { views: Record<string, { id: string; type: string }[]> };
    };
    const container = contributes.contributes.views.topMarksPackageManagers ?? [];

    assert.deepEqual(
      container.map((view) => [view.id, view.type]),
      [[VIEW_ID, 'webview']],
    );
    assert.ok(vscode.extensions.getExtension('TopMarksDevelopment.top-marks-package-managers'));
  });

  test('focuses its view without error', async () => {
    await vscode.commands.executeCommand('topMarksJavaScriptPackageManager.focus');
    await vscode.commands.executeCommand('topMarksJavaScriptPackageManager.refresh');
  });

  test('finds no manifest in a downloaded VS Code, or in a folder the user excludes', async () => {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    assert.ok(root, 'The tests run in a workspace folder.');

    // Made here rather than committed: git ignores every folder named .vscode-test.
    const made = {
      downloaded: '.vscode-test/vscode-linux-x64-1.0.0/resources/app/extensions/git/package.json',
      filesExcluded: 'js-hidden-by-files-exclude/package.json',
      searchExcluded: 'js-hidden-by-search-exclude/package.json',
      visible: 'js-visible/package.json',
    };
    const files = vscode.workspace.getConfiguration('files');
    const search = vscode.workspace.getConfiguration('search');

    try {
      for (const relative of Object.values(made)) {
        await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
        await fs.writeFile(path.join(root, relative), '{}');
      }

      await files.update(
        'exclude',
        { '**/js-hidden-by-files-exclude': true, '**/js-visible': false },
        vscode.ConfigurationTarget.Workspace,
      );
      await search.update(
        'exclude',
        { '**/js-hidden-by-search-exclude': true },
        vscode.ConfigurationTarget.Workspace,
      );

      const found = (await vscodeWorkspaceFiles.findManifests()).map((location) =>
        vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),
      );

      assert.ok(
        found.includes(made.visible),
        `${made.visible} should be found: ${found.join(' ')}`,
      );

      for (const hidden of [made.downloaded, made.filesExcluded, made.searchExcluded]) {
        assert.ok(!found.includes(hidden), `${hidden} should not be found.`);
      }
    } finally {
      await files.update('exclude', undefined, vscode.ConfigurationTarget.Workspace);
      await search.update('exclude', undefined, vscode.ConfigurationTarget.Workspace);

      for (const folder of [
        '.vscode-test',
        ...Object.values(made).map((relative) => relative.split('/')[0] ?? ''),
      ]) {
        await fs.rm(path.join(root, folder), { force: true, recursive: true });
      }
    }
  });

  /**
   * Bulk changes through the real view provider, with two projects that both declare left-pad 1.0.0
   * and a registry that offers 1.3.0. The package manager is a fake that records what it was asked
   * to run and where, so a change reaching a project it was not sent for shows as an extra run.
   */
  suite('bulk changes reach only the projects they name', () => {
    let root: string;
    let web: string;
    let api: string;

    suiteSetup(async () => {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      assert.ok(folder, 'The tests run in a workspace folder.');
      root = path.join(folder, 'js-bulk-scope');

      for (const name of ['web', 'api']) {
        await fs.mkdir(path.join(root, name), { recursive: true });
        await fs.writeFile(
          path.join(root, name, 'package.json'),
          JSON.stringify({ dependencies: { 'left-pad': '1.0.0' }, name }),
        );
      }

      web = vscode.Uri.file(path.join(root, 'web', 'package.json')).toString();
      api = vscode.Uri.file(path.join(root, 'api', 'package.json')).toString();
    });

    suiteTeardown(async () => {
      await fs.rm(root, { force: true, recursive: true });
    });

    function harness(
      manifests: readonly string[] = [],
      /** What the tool does besides being recorded: a resolution that moves another project. */
      onRun: (cwd: string) => Promise<void> = () => Promise.resolve(),
    ): {
      errors: string[];
      provider: PackageManagerViewProvider;
      runs: { readonly cwd: string; readonly invocation: Invocation }[];
      dispose: () => void;
    } {
      const extension = vscode.extensions.getExtension(EXTENSION_ID);
      assert.ok(extension);
      const errors: string[] = [];
      const runs: { readonly cwd: string; readonly invocation: Invocation }[] = [];
      const http: HttpClient = (url) =>
        Promise.resolve({
          json: () =>
            Promise.resolve({
              'dist-tags': { latest: '1.3.0' },
              name: 'left-pad',
              versions: { '1.0.0': {}, '1.3.0': {} },
            }),
          status: url === 'https://registry.npmjs.org/left-pad' ? 200 : 404,
          text: () => Promise.resolve(''),
        });
      const ui: UserInteraction = {
        confirm: () => Promise.resolve(true),
        openFile: () => Promise.resolve(),
        pickMany: () => Promise.resolve(undefined),
        showError: (message) => errors.push(message),
        showInformation: () => undefined,
        showWarning: (message) => errors.push(message),
        withProgress: (_title, task) => task(() => false),
      };
      const subscriptions: vscode.Disposable[] = [];
      const provider = new PackageManagerViewProvider(
        extension.extensionUri,
        vscode.window.createOutputChannel('JavaScript bulk scope test'),
        subscriptions,
        {
          environment: () => ({}),
          files: {
            ...vscodeWorkspaceFiles,
            findManifests: () => Promise.resolve([web, api, ...manifests]),
          },
          http,
          run: async (invocation, cwd) => {
            runs.push({ cwd, invocation });
            await onRun(cwd);
            return { code: 0, output: '' };
          },
          ui,
          userNpmrc: () => undefined,
        },
      );

      return {
        dispose: () => {
          provider.dispose();
          subscriptions.forEach((subscription) => subscription.dispose());
        },
        errors,
        provider,
        runs,
      };
    }

    test('updates only the one project it is sent for', async () => {
      const { dispose, errors, provider, runs } = harness();

      try {
        await provider.refresh();
        await provider.receive({ ids: ['left-pad'], projectUris: [api], type: 'updatePackages' });

        assert.deepEqual(errors, []);
        assert.deepEqual(
          runs.map((run) => [path.relative(root, run.cwd), run.invocation.args.at(-1)]),
          [['api', 'left-pad@1.3.0']],
        );
      } finally {
        dispose();
      }
    });

    test('leaves a held package alone, in the project it is held in only', async () => {
      const { dispose, errors, provider, runs } = harness();

      try {
        await provider.refresh();
        await provider.receive({ held: true, id: 'left-pad', projectUris: [api], type: 'setHold' });
        await provider.receive({
          ids: ['left-pad'],
          projectUris: [web, api],
          type: 'updatePackages',
        });

        assert.deepEqual(errors, []);
        assert.deepEqual(
          runs.map((run) => path.relative(root, run.cwd)),
          ['web'],
        );

        await provider.receive({
          held: false,
          id: 'left-pad',
          projectUris: [api],
          type: 'setHold',
        });
        await provider.receive({ ids: ['left-pad'], projectUris: [api], type: 'updatePackages' });
        assert.deepEqual(
          runs.map((run) => path.relative(root, run.cwd)),
          ['web', 'api'],
        );
      } finally {
        dispose();
      }
    });

    test('holds a package in every member that shares the lockfile, but not against an install', async () => {
      const mono = path.join(root, 'mono');
      const member = (name: string): string =>
        vscode.Uri.file(path.join(mono, name, 'package.json')).toString();

      await fs.mkdir(mono, { recursive: true });
      await fs.writeFile(
        path.join(mono, 'package.json'),
        JSON.stringify({ name: 'mono', private: true, workspaces: ['a', 'b'] }),
      );
      await fs.writeFile(
        path.join(mono, 'package-lock.json'),
        JSON.stringify({ lockfileVersion: 3, name: 'mono', packages: {} }),
      );

      for (const name of ['a', 'b']) {
        await fs.mkdir(path.join(mono, name), { recursive: true });
        await fs.writeFile(
          path.join(mono, name, 'package.json'),
          JSON.stringify({ dependencies: { 'left-pad': '1.0.0' }, name }),
        );
      }

      const { dispose, errors, provider, runs } = harness(
        [vscode.Uri.file(path.join(mono, 'package.json')).toString(), member('a'), member('b')],
        // The install really moves a's left-pad, as npm would: the explicit choice the hold allows.
        async (cwd) => {
          if (path.basename(cwd) === 'a') {
            await fs.writeFile(
              path.join(mono, 'a', 'package.json'),
              JSON.stringify({ dependencies: { 'left-pad': '1.3.0' }, name: 'a' }),
            );
          }
        },
      );

      try {
        await provider.refresh();
        await provider.receive({
          held: true,
          id: 'left-pad',
          projectUris: [member('a')],
          type: 'setHold',
        });
        await provider.receive({
          ids: ['left-pad'],
          projectUris: [member('b')],
          type: 'updatePackages',
        });
        await provider.receive({
          ids: ['left-pad'],
          projectUris: [member('b')],
          type: 'consolidatePackages',
        });

        assert.equal(runs.length, 0);

        // A version chosen in the details is an explicit choice, so a hold does not stop it, and
        // its moving the held package is not reported as the tool's doing.
        await provider.receive({
          id: 'left-pad',
          projectUris: [member('a')],
          type: 'installPackage',
          version: '1.3.0',
        });

        assert.deepEqual(errors, []);
        assert.deepEqual(
          runs.map((run) => path.relative(root, run.cwd)),
          [path.join('mono', 'a')],
        );
      } finally {
        dispose();
        await fs.rm(mono, { force: true, recursive: true });
      }
    });

    test('warns, naming it, when the tool moves a held package while making another change', async () => {
      const apiManifest = path.join(root, 'api', 'package.json');
      const original = await fs.readFile(apiManifest, 'utf8');
      const { dispose, errors, provider } = harness([], async (cwd) => {
        // As a workspace resolution might: the update in web also moves api's held left-pad.
        if (path.basename(cwd) === 'web') {
          await fs.writeFile(apiManifest, original.replace('1.0.0', '1.3.0'));
        }
      });

      try {
        await provider.refresh();
        await provider.receive({ held: true, id: 'left-pad', projectUris: [api], type: 'setHold' });
        await provider.receive({ ids: ['left-pad'], projectUris: [web], type: 'updatePackages' });

        assert.equal(errors.length, 1, errors.join('\n'));
        assert.match(errors[0] ?? '', /Held, but moved .*left-pad in api, 1\.0\.0 to 1\.3\.0/u);
      } finally {
        dispose();
        await fs.writeFile(apiManifest, original);
      }
    });

    test('runs nothing, and says so, when one of the projects is not known', async () => {
      const { dispose, errors, provider, runs } = harness();

      try {
        await provider.refresh();
        await provider.receive({
          ids: ['left-pad'],
          projectUris: [web, vscode.Uri.file(path.join(root, 'gone', 'package.json')).toString()],
          type: 'updatePackages',
        });

        assert.deepEqual(runs, []);
        assert.deepEqual(errors, [STALE_PROJECT]);
      } finally {
        dispose();
      }
    });
  });
});
