import * as vscode from 'vscode';

import { localFolderPaths } from '../../../src/family/extension/workspaceFolder';
import { createFetchHttpClient } from '../../../src/family/extension/http';
import { COMPOSER_PATH_SETTING, ComposerLocator } from './extension/composerExecutable';
import { RepositoryClients } from './extension/composerRepository';
import { workspaceComposerRunner } from './extension/composerRunner';
import { Packagist } from './extension/packagist';
import { createRefreshSchedule } from './extension/refreshSchedule';
import { userAgent } from './extension/userAgent';
import { composerHome } from './extension/userConfiguration';
import { vscodeUserFiles } from './extension/userFiles';
import { PACKAGE_MANAGER_VIEW_ID, PackageManagerViewProvider } from './extension/viewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;
const WATCHED_FILES = '**/{composer.json,composer.lock}';
/** What every answer depends on: a change to either starts the lookups again. */
const CREDENTIAL_FILES = '**/auth.json';
const USER_FILES = '{auth,config}.json';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks Composer Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const http = createFetchHttpClient(userAgent(version));
  const composer = new ComposerLocator({
    workspaceFolders: () => localFolderPaths(vscode.workspace.workspaceFolders),
    configuredPath: () => vscode.workspace.getConfiguration().get<string>(COMPOSER_PATH_SETTING),
    // Not run in a project: Composer reads the one it is started in, and this must not be a workspace.
    probe: async (executable) => {
      await vscode.workspace.fs.createDirectory(context.globalStorageUri);
      return workspaceComposerRunner(vscode.workspace)(
        { args: ['--version', '--no-ansi', '--no-interaction'], command: executable },
        context.globalStorageUri.fsPath,
      );
    },
  });
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      composer,
      createPackagist: () => new Packagist(http),
      createRepositories: () => new RepositoryClients(http),
      state: context.workspaceState,
    },
  );
  const watcher = vscode.workspace.createFileSystemWatcher(WATCHED_FILES);
  const refreshes = createRefreshSchedule(
    (options) => void provider.refresh(options),
    WATCHER_REFRESH_DELAY_MS,
  );
  const scheduleRefresh = (): void => refreshes.schedule();
  const forgetResponses = (): void => refreshes.schedule({ clearResponses: true });
  const credentials = vscode.workspace.createFileSystemWatcher(CREDENTIAL_FILES);
  const home = composerHome(process.env, process.platform, (path) =>
    vscodeUserFiles.isDirectory(path),
  );
  // Composer's own files sit outside the workspace, where only a watcher on the folder sees them.
  const userFiles = home
    ? vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(home), USER_FILES),
      )
    : undefined;

  context.subscriptions.push(
    output,
    provider,
    vscode.window.registerWebviewViewProvider(PACKAGE_MANAGER_VIEW_ID, provider),
    vscode.commands.registerCommand('topMarksComposerPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksComposerPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksComposerPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksComposerPackageManager.refresh', async () => {
      await provider.refresh({ clearCaches: true });
    }),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    credentials,
    credentials.onDidCreate(forgetResponses),
    credentials.onDidChange(forgetResponses),
    credentials.onDidDelete(forgetResponses),
    ...(userFiles
      ? [
          userFiles,
          userFiles.onDidCreate(forgetResponses),
          userFiles.onDidChange(forgetResponses),
          userFiles.onDidDelete(forgetResponses),
        ]
      : []),
    // A grant brings the project's own auth.json into force, which every answer depends on.
    vscode.workspace.onDidGrantWorkspaceTrust(forgetResponses),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(COMPOSER_PATH_SETTING)) {
        provider.composerPathChanged();
        scheduleRefresh();
      }
    }),
    { dispose: () => refreshes.dispose() },
  );
}

export function deactivate(): void {
  // Disposables registered in `activate` clean up after themselves.
}
