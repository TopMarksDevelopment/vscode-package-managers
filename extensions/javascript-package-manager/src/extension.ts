import * as vscode from 'vscode';

import { createFetchHttpClient } from '../../../src/family/extension/http';
import { packageManagerPathSetting, workspaceCommandRunner } from './extension/commands';
import { PACKAGE_MANAGER_VIEW_ID, PackageManagerViewProvider } from './extension/viewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;
const CONFIGURATION_SECTION = 'topMarksJavaScriptPackageManager';
const WATCHED_FILES =
  '**/{package.json,package-lock.json,npm-shrinkwrap.json,pnpm-lock.yaml,yarn.lock,bun.lock,bun.lockb,.npmrc}';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks JavaScript Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      defaultManager: () =>
        vscode.workspace
          .getConfiguration(CONFIGURATION_SECTION)
          // Whatever a workspace writes here, `chooseManager` takes only a known manager.
          .get<string>('defaultPackageManager', 'npm'),
      http: createFetchHttpClient(
        `TopMarksJavaScriptPackageManager/${version} (VS Code ${vscode.version}; +mailto:community+jspm@topmarksdevelopment.com)`,
      ),
      // Read at each run; machine-scoped, so only the user's own value applies.
      run: workspaceCommandRunner(vscode.workspace, {
        configuredPath: (manager) =>
          vscode.workspace.getConfiguration().get<string>(packageManagerPathSetting(manager)),
      }),
      state: context.workspaceState,
    },
  );
  const watcher = vscode.workspace.createFileSystemWatcher(WATCHED_FILES);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void provider.refresh(), WATCHER_REFRESH_DELAY_MS);
  };

  context.subscriptions.push(
    output,
    provider,
    vscode.window.registerWebviewViewProvider(PACKAGE_MANAGER_VIEW_ID, provider),
    vscode.commands.registerCommand('topMarksJavaScriptPackageManager.addSource', async () => {
      await provider.promptToAddSource();
    }),
    vscode.commands.registerCommand('topMarksJavaScriptPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksJavaScriptPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksJavaScriptPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksJavaScriptPackageManager.refresh', async () => {
      await provider.refresh({ clearCaches: true });
    }),
    vscode.commands.registerCommand('topMarksJavaScriptPackageManager.openSettings', async () => {
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        '@ext:TopMarksDevelopment.top-marks-javascript-package-manager',
      );
    }),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    vscode.workspace.onDidGrantWorkspaceTrust(scheduleRefresh),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.defaultPackageManager`)) {
        scheduleRefresh();
      }
    }),
    { dispose: () => clearTimeout(timer) },
  );
}

export function deactivate(): void {
  // Disposables registered in `activate` clean up after themselves.
}
