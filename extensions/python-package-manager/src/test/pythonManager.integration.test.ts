import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as vscode from 'vscode';

import { CREDENTIAL_SETTINGS, readCredentialSettings } from '../extension/ownSettings';
import { vscodeWorkspaceFiles } from '../extension/workspaceFiles';

const EXTENSION_ID = 'TopMarksDevelopment.top-marks-python-package-manager';
const VIEW_ID = 'topMarksPythonPackageManager.packages';

suite('Top Marks Python Package Manager extension', function () {
  this.timeout(60_000);

  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'The extension should be loaded.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);

    for (const command of ['focus', 'refresh', 'showFilters', 'hideFilters']) {
      assert.ok(
        commands.includes(`topMarksPythonPackageManager.${command}`),
        `${command} should be registered.`,
      );
    }
  });

  test('contributes a webview to the shared container, and settings no workspace can set', () => {
    const contributes = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
      contributes: {
        configuration?: { properties: Record<string, { scope?: string }> };
        views: Record<string, { id: string; type: string }[]>;
      };
    };
    const container = contributes.contributes.views.topMarksPackageManagers ?? [];

    assert.deepEqual(
      container.map((view) => [view.id, view.type]),
      [[VIEW_ID, 'webview']],
    );
    assert.deepEqual(
      Object.entries(contributes.contributes.configuration?.properties ?? {}).map(
        ([name, setting]) => [name, setting.scope],
      ),
      [
        ['topMarksPythonPackageManager.poetryPath', 'machine'],
        ['topMarksPythonPackageManager.trustedIndexHosts', 'application'],
        ['topMarksPythonPackageManager.useKeyring', 'application'],
        ['topMarksPythonPackageManager.useNetrc', 'application'],
        ['topMarksPythonPackageManager.uvPath', 'machine'],
      ],
    );
    assert.ok(vscode.extensions.getExtension('TopMarksDevelopment.top-marks-package-managers'));
  });

  test('gives a workspace’s value for the settings that decide where a password goes no effect', async () => {
    // The workspace this suite runs in sets all three in its own `.vscode/settings.json`
    // (`.vscode-test.mjs`): a host to trust, and both switches on.
    const configuration = vscode.workspace.getConfiguration();
    const settings = readCredentialSettings((key) => configuration.inspect(key));

    assert.equal(settings.trustedHosts.size, 0);
    assert.equal(
      settings.trustedHosts.has(new URL('https://workspace-chosen.example.test/simple/')),
      false,
    );
    assert.equal(settings.keyring, false);
    assert.equal(settings.netrc, false);

    // VS Code itself does not apply them either: the scope is `application`.
    assert.deepEqual(configuration.get(CREDENTIAL_SETTINGS.trustedHosts), []);
    assert.equal(configuration.get(CREDENTIAL_SETTINGS.keyring), false);
    assert.equal(configuration.get(CREDENTIAL_SETTINGS.netrc), false);

    // And it refuses to write one for a workspace or a folder.
    for (const target of [
      vscode.ConfigurationTarget.Workspace,
      vscode.ConfigurationTarget.WorkspaceFolder,
    ]) {
      await assert.rejects(
        Promise.resolve(configuration.update(CREDENTIAL_SETTINGS.netrc, true, target)),
      );
    }

    // The user's own value is the one that counts.
    await configuration.update(
      CREDENTIAL_SETTINGS.trustedHosts,
      ['mine.example.test'],
      vscode.ConfigurationTarget.Global,
    );

    try {
      const own = readCredentialSettings((key) => vscode.workspace.getConfiguration().inspect(key));

      assert.equal(own.trustedHosts.size, 1);
      assert.ok(own.trustedHosts.has(new URL('https://mine.example.test/simple/')));
      assert.equal(
        own.trustedHosts.has(new URL('https://workspace-chosen.example.test/simple/')),
        false,
      );
    } finally {
      await configuration.update(
        CREDENTIAL_SETTINGS.trustedHosts,
        undefined,
        vscode.ConfigurationTarget.Global,
      );
    }
  });

  test('walks up a folder by the disk’s own rules, and ends at its root', () => {
    const folder = vscode.Uri.file(path.join(os.tmpdir(), 'python-walk', 'ws'));
    const above = vscodeWorkspaceFiles.parent(folder.toString());

    assert.equal(above, vscode.Uri.file(path.dirname(folder.fsPath)).toString());

    let current: string | undefined = folder.toString();
    let steps = 0;

    while (current !== undefined && steps < 64) {
      current = vscodeWorkspaceFiles.parent(current);
      steps += 1;
    }

    assert.equal(current, undefined, 'the walk ends');
    assert.equal(vscodeWorkspaceFiles.parent('untitled:Untitled-1'), undefined);
  });

  test('reads folders and real paths on the disk, links followed', async () => {
    const top = await fs.mkdtemp(path.join(os.tmpdir(), 'python-adapter-'));

    try {
      await fs.mkdir(path.join(top, 'real', 'inner'), { recursive: true });
      await fs.writeFile(path.join(top, 'real', 'file.txt'), '');

      let linked = true;

      try {
        await fs.symlink(path.join(top, 'real'), path.join(top, 'link'), 'dir');
      } catch {
        linked = false; // Windows without the right to make links.
      }

      const at = (...names: string[]): string =>
        vscode.Uri.file(path.join(top, ...names)).toString();
      const real = vscode.Uri.file(await fs.realpath(path.join(top, 'real'))).toString();

      assert.equal(await vscodeWorkspaceFiles.isFolder(at('real')), true);
      assert.equal(await vscodeWorkspaceFiles.isFolder(at('real', 'file.txt')), false);
      assert.equal(await vscodeWorkspaceFiles.isFolder(at('missing')), false);
      assert.deepEqual(
        [...(await vscodeWorkspaceFiles.listFolder(at('real')))].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
        [
          { folder: false, name: 'file.txt' },
          { folder: true, name: 'inner' },
        ],
      );
      await assert.rejects(vscodeWorkspaceFiles.listFolder(at('missing')));
      assert.equal(await vscodeWorkspaceFiles.realPath(at('real')), real);
      assert.equal(await vscodeWorkspaceFiles.realPath(at('missing')), undefined);

      if (linked) {
        assert.equal(await vscodeWorkspaceFiles.isFolder(at('link')), true);
        assert.equal(await vscodeWorkspaceFiles.realPath(at('link')), real);
        assert.ok(
          (await vscodeWorkspaceFiles.listFolder(at())).some(
            (entry) => entry.name === 'link' && entry.folder,
          ),
        );
      }
    } finally {
      await fs.rm(top, { force: true, recursive: true });
    }
  });

  test('focuses its view and refreshes without error', async () => {
    await vscode.commands.executeCommand('topMarksPythonPackageManager.focus');
    await vscode.commands.executeCommand('topMarksPythonPackageManager.refresh');
  });
});
