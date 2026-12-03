import assert from 'node:assert/strict';

import * as vscode from 'vscode';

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
});
