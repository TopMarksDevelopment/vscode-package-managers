import * as vscode from 'vscode';

import { localFolderPaths } from '../../../src/family/extension/workspaceFolder';
import { createFetchHttpClient } from '../../../src/family/extension/http';
import { CARGO_PATH_SETTING, CargoLocator } from './extension/cargoExecutable';
import { workspaceCargoRunner } from './extension/cargoRunner';
import { CratesIo } from './extension/cratesIo';
import { Osv } from './extension/osv';
import { userAgent } from './extension/userAgent';
import { PACKAGE_MANAGER_VIEW_ID, PackageManagerViewProvider } from './extension/viewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;
/** What discovery reads in the workspace: a change to any of them starts it again. */
const WATCHED_FILES = '**/{Cargo.toml,Cargo.lock,.cargo/config.toml,.cargo/config}';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks Cargo Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const http = createFetchHttpClient(userAgent(version));
  const cargo = new CargoLocator({
    workspaceFolders: () => localFolderPaths(vscode.workspace.workspaceFolders),
    configuredPath: () => vscode.workspace.getConfiguration().get<string>(CARGO_PATH_SETTING),
    // Not run in a project: Cargo reads the configuration of the folder it is started in, and this
    // must not be a workspace.
    probe: async (executable) => {
      await vscode.workspace.fs.createDirectory(context.globalStorageUri);
      return workspaceCargoRunner(vscode.workspace)(
        { args: ['--version'], command: executable },
        context.globalStorageUri.fsPath,
      );
    },
  });
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      cargo,
      createCratesIo: () => new CratesIo(http),
      createOsv: () => new Osv(http),
      // A registry other than crates.io is asked at its own address, for its config.json and a
      // crate's file and nothing else. A token is sent only if its index says it needs one.
      createRegistryIndex: (base, label, token, tokenHint, withheld) =>
        new CratesIo(http, { api: base, index: base, label, token, tokenHint, withheld }),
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
    vscode.commands.registerCommand('topMarksCargoPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksCargoPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksCargoPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksCargoPackageManager.refresh', async () => {
      await provider.refresh({ clearCaches: true });
    }),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    // A grant brings the workspace's own .cargo/config.toml into force.
    vscode.workspace.onDidGrantWorkspaceTrust(scheduleRefresh),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(CARGO_PATH_SETTING)) {
        provider.cargoPathChanged();
      }
    }),
    { dispose: () => clearTimeout(timer) },
  );
}

export function deactivate(): void {
  // Disposables registered in `activate` clean up after themselves.
}
