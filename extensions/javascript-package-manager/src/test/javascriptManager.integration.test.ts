import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import * as vscode from 'vscode';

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
});
