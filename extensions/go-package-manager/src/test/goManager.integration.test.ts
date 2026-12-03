import assert from 'node:assert/strict';

import * as vscode from 'vscode';

const EXTENSION_ID = 'TopMarksDevelopment.top-marks-go-package-manager';
const VIEW_ID = 'topMarksGoPackageManager.packages';

suite('Top Marks Go Package Manager extension', function () {
  this.timeout(60_000);

  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'The extension should be loaded.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);

    for (const command of ['focus', 'refresh', 'showFilters', 'hideFilters']) {
      assert.ok(
        commands.includes(`topMarksGoPackageManager.${command}`),
        `${command} should be registered.`,
      );
    }
  });

  test('contributes a webview to the shared container, and one machine-scoped setting', () => {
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
    assert.equal(
      contributes.contributes.configuration?.properties['topMarksGoPackageManager.goPath']?.scope,
      'machine',
    );
    assert.ok(vscode.extensions.getExtension('TopMarksDevelopment.top-marks-package-managers'));
  });

  test('focuses its view and refreshes without error', async () => {
    await vscode.commands.executeCommand('topMarksGoPackageManager.focus');
    await vscode.commands.executeCommand('topMarksGoPackageManager.refresh');
  });
});
