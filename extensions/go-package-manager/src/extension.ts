import { homedir } from 'node:os';

import * as vscode from 'vscode';

import { localFolderPaths } from '../../../src/family/extension/workspaceFolder';
import { createFetchHttpClient } from '../../../src/family/extension/http';
import { GO_PATH_SETTING, GoLocator } from './extension/goExecutable';
import { workspaceGoRunner } from './extension/goRunner';
import { readTextUpTo } from '../../../src/family/extension/fileText';
import { openProxyAccess } from './extension/goSources';
import { Osv } from './extension/osv';
import { userAgent } from './extension/userAgent';
import { PACKAGE_MANAGER_VIEW_ID, PackageManagerViewProvider } from './extension/viewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;
/** What discovery reads in the workspace: a change to any of them starts it again. */
const WATCHED_FILES = '**/{go.mod,go.sum,go.work,go.work.sum}';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks Go Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const http = createFetchHttpClient(userAgent(version));
  const go = new GoLocator({
    workspaceFolders: () => localFolderPaths(vscode.workspace.workspaceFolders),
    configuredPath: () => vscode.workspace.getConfiguration().get<string>(GO_PATH_SETTING),
    // Not run in a project: Go reads the go.mod of the folder it is started in (and, if that says a
    // newer Go, would try to switch), so this runs in the extension's own storage folder.
    probe: async (executable) => {
      await vscode.workspace.fs.createDirectory(context.globalStorageUri);
      return workspaceGoRunner(vscode.workspace)(
        { args: ['version'], command: executable },
        context.globalStorageUri.fsPath,
      );
    },
  });
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      createOsv: () => new Osv(http),
      go,
      // Read on every refresh. The environment, the user's own `go env` file and their `.netrc` are
      // the only sources: a go.mod cannot set a proxy, a private pattern or a credential.
      openProxy: (trusted) =>
        openProxyAccess({
          env: process.env,
          home: homedir(),
          http,
          platform: process.platform,
          readFile: readTextUpTo,
          trusted,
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
    vscode.commands.registerCommand('topMarksGoPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksGoPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksGoPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksGoPackageManager.refresh', async () => {
      await provider.refresh({ clearCaches: true });
    }),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    vscode.workspace.onDidGrantWorkspaceTrust(scheduleRefresh),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(GO_PATH_SETTING)) {
        provider.goPathChanged();
      }
    }),
    { dispose: () => clearTimeout(timer) },
  );
}

export function deactivate(): void {
  // Disposables registered in `activate` clean up after themselves.
}
