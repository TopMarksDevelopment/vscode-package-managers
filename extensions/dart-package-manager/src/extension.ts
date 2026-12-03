import * as vscode from 'vscode';

import { localFolderPaths } from '../../../src/family/extension/workspaceFolder';
import { readTextUpTo } from '../../../src/family/extension/fileText';
import { createFetchHttpClient } from '../../../src/family/extension/http';
import {
  DART_PATH_SETTING,
  DartLocator,
  FLUTTER_SDK_PATH_SETTING,
} from './extension/dartExecutable';
import { Osv } from './extension/osv';
import { dartVersionProbe } from './extension/pubRunner';
import { readPubCredentials } from './extension/pubTokens';
import { PubRepositories } from './extension/repository';
import { userAgent } from './extension/userAgent';
import { PACKAGE_MANAGER_VIEW_ID, PackageManagerViewProvider } from './extension/viewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;
/** What discovery reads in the workspace: a change to any of them starts it again. */
const WATCHED_FILES = '**/{pubspec.yaml,pubspec_overrides.yaml,pubspec.lock}';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks Dart Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const http = createFetchHttpClient(userAgent(version));
  // Both settings are machine-scoped: a workspace's own settings never choose the program.
  const dart = new DartLocator({
    workspaceFolders: () => localFolderPaths(vscode.workspace.workspaceFolders),
    configuredDartPath: () => vscode.workspace.getConfiguration().get<string>(DART_PATH_SETTING),
    configuredFlutterSdkPath: () =>
      vscode.workspace.getConfiguration().get<string>(FLUTTER_SDK_PATH_SETTING),
    // Not run in a project: `dart --version` is asked from the extension's own folder.
    probe: dartVersionProbe({
      folder: async () => {
        await vscode.workspace.fs.createDirectory(context.globalStorageUri);
        return context.globalStorageUri.fsPath;
      },
      workspaceFolders: () => localFolderPaths(vscode.workspace.workspaceFolders),
    }),
  });
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      dart,
      // `PUB_HOSTED_URL` is the user's: nothing in a workspace takes part.
      environment: () => process.env,
      osv: new Osv(http),
      // The user's own token file, at pub's place for this platform, and the variables it names.
      readCredentials: (trusted) =>
        readPubCredentials({
          env: process.env,
          platform: process.platform,
          readFile: readTextUpTo,
          trusted,
        }),
      repositories: new PubRepositories(http),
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
    vscode.commands.registerCommand('topMarksDartPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksDartPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksDartPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksDartPackageManager.refresh', async () => {
      await provider.refresh({ clearCaches: true });
    }),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    vscode.workspace.onDidGrantWorkspaceTrust(scheduleRefresh),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration(DART_PATH_SETTING) ||
        event.affectsConfiguration(FLUTTER_SDK_PATH_SETTING)
      ) {
        provider.dartPathChanged();
      }
    }),
    { dispose: () => clearTimeout(timer) },
  );
}

export function deactivate(): void {
  // Disposables registered in `activate` clean up after themselves.
}
