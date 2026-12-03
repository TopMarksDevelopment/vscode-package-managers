import { homedir } from 'node:os';

import * as vscode from 'vscode';

import { readTextUpTo } from '../../../src/family/extension/fileText';
import { createFetchHttpClient } from '../../../src/family/extension/http';
import { CentralSearch } from './extension/centralSearch';
import { RepositoryMetadata } from './extension/repositoryMetadata';
import { RepositoryFiles, RepositoryPoms } from './extension/repositoryPoms';
import { Osv } from './extension/osv';
import { userAgent } from './extension/userAgent';
import { readUserSettings } from './extension/userSettings';
import { PACKAGE_MANAGER_VIEW_ID, PackageManagerViewProvider } from './extension/viewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks Maven Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const http = createFetchHttpClient(userAgent(version));
  // One set of repositories and answers for POMs and version lists alike.
  const repositories = new RepositoryFiles(http);
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      central: new RepositoryPoms(repositories),
      metadata: new RepositoryMetadata(repositories),
      osv: new Osv(http),
      search: new CentralSearch(http),
      state: context.workspaceState,
      // Read on every refresh: the user's own settings.xml files (offline, mirrors, servers and
      // settings repositories). Nothing in a workspace takes part, no program is run to read
      // them, and a credential is read only in a trusted workspace.
      settings: (trusted) =>
        readUserSettings({ env: process.env, home: homedir(), readFile: readTextUpTo, trusted }),
    },
  );
  const watcher = vscode.workspace.createFileSystemWatcher('**/pom.xml');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void provider.refresh(), WATCHER_REFRESH_DELAY_MS);
  };

  context.subscriptions.push(
    output,
    provider,
    vscode.window.registerWebviewViewProvider(PACKAGE_MANAGER_VIEW_ID, provider),
    vscode.commands.registerCommand('topMarksMavenPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksMavenPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksMavenPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksMavenPackageManager.refresh', async () => {
      await provider.refresh({ clearCaches: true });
    }),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    // Trust changes which credentials are sent: forget every answer, and every refusal marked.
    vscode.workspace.onDidGrantWorkspaceTrust(() => void provider.refresh({ clearCaches: true })),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    { dispose: () => clearTimeout(timer) },
  );
}

export function deactivate(): void {
  // Disposables registered in `activate` clean up after themselves.
}
