import assert from 'node:assert/strict';

import * as vscode from 'vscode';

const EXTENSION_ID = 'TopMarksDevelopment.top-marks-dart-package-manager';
const VIEW_ID = 'topMarksDartPackageManager.packages';

suite('Top Marks Dart Package Manager extension', function () {
  this.timeout(60_000);

  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'The extension should be loaded.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);

    for (const command of ['focus', 'refresh', 'showFilters', 'hideFilters']) {
      assert.ok(
        commands.includes(`topMarksDartPackageManager.${command}`),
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

  test('contributes dartPath and flutterSdkPath as machine settings that start empty', () => {
    const configuration = vscode.workspace.getConfiguration('topMarksDartPackageManager');

    for (const name of ['dartPath', 'flutterSdkPath']) {
      const setting = configuration.inspect<string>(name);

      assert.equal(setting?.defaultValue, '', name);
      assert.equal(setting?.workspaceValue, undefined, name);
    }
  });

  test('focuses its view and refreshes without error', async () => {
    await vscode.commands.executeCommand('topMarksDartPackageManager.focus');
    await vscode.commands.executeCommand('topMarksDartPackageManager.refresh');
  });
});
