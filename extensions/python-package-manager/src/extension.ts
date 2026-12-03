import { homedir } from 'node:os';
import path from 'node:path';

import * as vscode from 'vscode';

import { createFetchHttpClient } from '../../../src/family/extension/http';
import { readTextUpTo } from '../../../src/family/extension/fileText';
import { localFolderPaths } from '../../../src/family/extension/workspaceFolder';
import { Osv } from './extension/osv';
import { CREDENTIAL_SETTINGS, readCredentialSettings } from './extension/ownSettings';
import { PyPi } from './extension/pypi';
import { ToolLocator, TOOLS } from './extension/toolExecutable';
import { clearPoetryRuns, versionProbe, workspaceToolRunner } from './extension/toolRunner';
import { readUserConfiguration } from './extension/userConfig';
import { userAgent } from './extension/userAgent';
import { PACKAGE_MANAGER_VIEW_ID, PackageManagerViewProvider } from './extension/viewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;
/** What discovery reads in the workspace: a change to any of them starts it again. */
const WATCHED_FILES =
  '**/{pyproject.toml,uv.lock,poetry.lock,uv.toml,requirements*.txt,*requirements.txt,pyvenv.cfg}';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks Python Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const http = createFetchHttpClient(userAgent(version));
  // The extension's own storage folder, which no repository writes.
  const storage = async (): Promise<string> => {
    await vscode.workspace.fs.createDirectory(context.globalStorageUri);
    return context.globalStorageUri.fsPath;
  };
  // Never made: uv's project environment and Poetry's Pythons and environments are named under it,
  // so neither uses one a project's files name.
  const poetryRuns = async (): Promise<string> => path.join(await storage(), 'poetry-runs');
  const runTool = workspaceToolRunner(vscode.workspace, {
    neverMade: async () => path.join(await storage(), 'never-made'),
    poetryRuns,
  });

  // A Poetry run's own folder is removed when the run ends; one a host stopped during a run left
  // is removed here. Another window's run in progress is kept.
  void poetryRuns().then((runs) => clearPoetryRuns(runs));
  const tools = new ToolLocator({
    workspaceFolders: () => localFolderPaths(vscode.workspace.workspaceFolders),
    configuredPath: (tool) => vscode.workspace.getConfiguration().get<string>(TOOLS[tool].setting),
    // Not run in a project: either tool reads the configuration of the folder it is started in, so
    // its version is asked for in the extension's own storage folder, which no repository writes.
    probe: versionProbe(runTool, storage),
  });
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      // Read through `inspect`, and only the user's own value of each: what a workspace or a folder
      // sets for them is never looked at, whatever VS Code would make of it.
      credentialSettings: () =>
        readCredentialSettings((key) => vscode.workspace.getConfiguration().inspect(key)),
      http,
      osv: new Osv(http),
      run: runTool,
      pypi: new PyPi(http),
      state: context.workspaceState,
      tools,
      // Read on every refresh. The environment and the user's own files are the only sources
      // (pip.conf and uv.toml always; .netrc and Poetry's own files only when `read` says a setting
      // of the user's asks for them): nothing in a workspace takes part, and no program is run.
      userConfiguration: (read) =>
        readUserConfiguration({
          env: process.env,
          home: homedir(),
          platform: process.platform,
          optional: read,
          readFile: readTextUpTo,
        }),
    },
  );
  const watcher = vscode.workspace.createFileSystemWatcher(WATCHED_FILES);
  const requirementsFolders = vscode.workspace.createFileSystemWatcher('**/requirements/*.txt');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void provider.refresh(), WATCHER_REFRESH_DELAY_MS);
  };

  context.subscriptions.push(
    output,
    provider,
    vscode.window.registerWebviewViewProvider(PACKAGE_MANAGER_VIEW_ID, provider),
    vscode.commands.registerCommand('topMarksPythonPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksPythonPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksPythonPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksPythonPackageManager.refresh', async () => {
      await provider.refresh({ clearCaches: true });
    }),
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    requirementsFolders,
    requirementsFolders.onDidCreate(scheduleRefresh),
    requirementsFolders.onDidChange(scheduleRefresh),
    requirementsFolders.onDidDelete(scheduleRefresh),
    vscode.workspace.onDidGrantWorkspaceTrust(scheduleRefresh),
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (Object.values(TOOLS).some((tool) => event.affectsConfiguration(tool.setting))) {
        provider.toolPathChanged();
      }

      if (Object.values(CREDENTIAL_SETTINGS).some((key) => event.affectsConfiguration(key))) {
        void provider.credentialSettingsChanged();
      }
    }),
    { dispose: () => clearTimeout(timer) },
  );
}

export function deactivate(): void {
  // Disposables registered in `activate` clean up after themselves.
}
