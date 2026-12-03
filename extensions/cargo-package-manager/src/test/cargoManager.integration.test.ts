import assert from 'node:assert/strict';

import * as vscode from 'vscode';

const EXTENSION_ID = 'TopMarksDevelopment.top-marks-cargo-package-manager';
const VIEW_ID = 'topMarksCargoPackageManager.packages';

suite('Top Marks Cargo Package Manager extension', function () {
  this.timeout(60_000);

  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'The extension should be loaded.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);

    for (const command of ['focus', 'refresh', 'showFilters', 'hideFilters']) {
      assert.ok(
        commands.includes(`topMarksCargoPackageManager.${command}`),
        `${command} should be registered.`,
      );
    }
  });

  test('contributes a webview to the shared container', () => {
    const contributes = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
      contributes: {
        views: Record<string, { id: string; type: string }[]>;
      };
    };
    const container = contributes.contributes.views.topMarksPackageManagers ?? [];

    assert.deepEqual(
      container.map((view) => [view.id, view.type]),
      [[VIEW_ID, 'webview']],
    );
    assert.ok(vscode.extensions.getExtension('TopMarksDevelopment.top-marks-package-managers'));
  });

  test('contributes the Cargo path as a machine setting that starts empty', () => {
    const setting = vscode.workspace
      .getConfiguration('topMarksCargoPackageManager')
      .inspect<string>('cargoPath');

    assert.equal(setting?.defaultValue, '');
    assert.equal(setting?.workspaceValue, undefined);
  });

  test('focuses its view and refreshes without error', async () => {
    await vscode.commands.executeCommand('topMarksCargoPackageManager.focus');
    await vscode.commands.executeCommand('topMarksCargoPackageManager.refresh');
  });
});
