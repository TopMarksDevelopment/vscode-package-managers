import assert from 'node:assert/strict';

import * as vscode from 'vscode';

const EXTENSION_ID = 'TopMarksDevelopment.top-marks-composer-package-manager';
const VIEW_ID = 'topMarksComposerPackageManager.packages';

suite('Top Marks Composer Package Manager extension', function () {
  this.timeout(60_000);

  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'The extension should be loaded.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);

    for (const command of ['focus', 'refresh', 'showFilters', 'hideFilters']) {
      assert.ok(
        commands.includes(`topMarksComposerPackageManager.${command}`),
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

  test('contributes the Composer path as a machine setting that starts empty', () => {
    const setting = vscode.workspace
      .getConfiguration('topMarksComposerPackageManager')
      .inspect<string>('composerPath');

    assert.equal(setting?.defaultValue, '');
    assert.equal(setting?.workspaceValue, undefined);
  });

  test('contributes the one-command Consolidate setting, off until the user turns it on', () => {
    const setting = vscode.workspace
      .getConfiguration('topMarksComposerPackageManager')
      .inspect<boolean>('consolidateInOneCommand');

    assert.equal(setting?.defaultValue, false);
  });

  test('focuses its view and refreshes without error', async () => {
    await vscode.commands.executeCommand('topMarksComposerPackageManager.focus');
    await vscode.commands.executeCommand('topMarksComposerPackageManager.refresh');
  });
});
