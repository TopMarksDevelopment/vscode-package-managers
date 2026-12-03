import * as vscode from 'vscode';

import { toErrorMessage } from '../../../src/family/extension/sourcePlace';
import type { SecurityNotificationChoice } from './extension/packages/securityNotifications';
import {
  announceNewVulnerabilities,
  remindAboutUncheckedPackages,
} from './extension/packages/securityNotifications';
import type { UpdateNotificationChoice } from './extension/packages/updateNotifications';
import { announceNewUpdates } from './extension/packages/updateNotifications';

import type { RefreshScope } from './extension/view/packageManagerViewProvider';
import {
  PACKAGE_MANAGER_VIEW_ID,
  PackageManagerViewProvider,
} from './extension/view/packageManagerViewProvider';

const WATCHER_REFRESH_DELAY_MS = 300;
const CHECK_ON_STARTUP_SETTING = 'checkForUpdatesOnStartup';
const CHECK_VULNERABILITIES_SETTING = 'checkForVulnerabilitiesOnStartup';
const LOCAL_FEED_REMINDER_SETTING = 'localFeedReminderDays';
const SHOW_UPDATES = 'Show Updates';
const STOP_CHECKING = "Don't Check on Startup";
const SHOW_VULNERABLE = 'Show Vulnerable Packages';
const STOP_VULNERABILITY_CHECKS = 'Stop Vulnerability Checks';
const SHOW_DETAILS = 'Show Details';
const STOP_REMINDING = 'Stop Reminding Me';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Top Marks NuGet Package Manager', {
    log: true,
  });
  const version = (context.extension.packageJSON as { version?: string }).version ?? 'dev';
  const provider = new PackageManagerViewProvider(
    context.extensionUri,
    output,
    context.subscriptions,
    {
      licenses: context.globalState,
      state: context.workspaceState,
      userAgent: `TopMarksNuGetManager/${version} (VS Code ${vscode.version}; +mailto:community+nugetpm@topmarksdevelopment.com)`,
    },
  );
  const projectWatcher = vscode.workspace.createFileSystemWatcher(
    '**/*.{csproj,fsproj,vbproj,props,targets}',
  );
  const nugetConfigWatcher = vscode.workspace.createFileSystemWatcher('**/[Nn]u[Gg]et.[Cc]onfig');
  const scheduleRefresh = createDebouncedRefresh(provider);
  const refreshProjects = (): void => scheduleRefresh('projects');
  const refreshAll = (): void => scheduleRefresh('all');

  context.subscriptions.push(
    output,
    provider,
    vscode.window.registerWebviewViewProvider(PACKAGE_MANAGER_VIEW_ID, provider),
    vscode.commands.registerCommand('topMarksNuGetPackageManager.addSource', async () => {
      await provider.promptToAddSource();
    }),
    vscode.commands.registerCommand('topMarksNuGetPackageManager.focus', async () => {
      await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand('topMarksNuGetPackageManager.showFilters', async () => {
      await provider.setFilters(true);
    }),
    vscode.commands.registerCommand('topMarksNuGetPackageManager.hideFilters', async () => {
      await provider.setFilters(false);
    }),
    vscode.commands.registerCommand('topMarksNuGetPackageManager.refresh', async () => {
      await provider.refresh('all', { clearCaches: true });
    }),
    vscode.commands.registerCommand('topMarksNuGetPackageManager.openSettings', async () => {
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        '@ext:TopMarksDevelopment.top-marks-nuget-package-manager',
      );
    }),
    projectWatcher,
    nugetConfigWatcher,
    projectWatcher.onDidCreate(refreshProjects),
    projectWatcher.onDidChange(refreshProjects),
    projectWatcher.onDidDelete(refreshProjects),
    nugetConfigWatcher.onDidCreate(refreshAll),
    nugetConfigWatcher.onDidChange(refreshAll),
    nugetConfigWatcher.onDidDelete(refreshAll),
    vscode.workspace.onDidGrantWorkspaceTrust(refreshAll),
    vscode.workspace.onDidChangeWorkspaceFolders(refreshAll),
  );

  if (vscode.workspace.isTrusted) {
    runStartupChecks(context, provider, output);
  }
}

/**
 * Security comes first and the update notice waits until it has been raised, so a vulnerability is
 * never buried beneath a routine update. The local-feed reminder follows once the alert is dealt
 * with, because the alert already carries the same warning.
 */
function runStartupChecks(
  context: vscode.ExtensionContext,
  provider: PackageManagerViewProvider,
  output: vscode.OutputChannel,
): void {
  const report =
    (check: string) =>
    (error: unknown): void => {
      output.appendLine(`The startup ${check} check failed: ${toErrorMessage(error)}`);
    };
  let securityRaised = (): void => undefined;
  const securityRaisedOrSkipped = new Promise<void>((resolve) => {
    securityRaised = resolve;
  });

  const security = settings().get<boolean>(CHECK_VULNERABILITIES_SETTING, true)
    ? announceNewVulnerabilities({
        disable: () =>
          settings().update(
            CHECK_VULNERABILITIES_SETTING,
            false,
            vscode.ConfigurationTarget.Global,
          ),
        findings: async () => {
          await provider.whenLoaded();
          return provider.securityFindings();
        },
        notify: async (message, level): Promise<SecurityNotificationChoice> => {
          const pending =
            level === 'error'
              ? vscode.window.showErrorMessage(message, SHOW_VULNERABLE, STOP_VULNERABILITY_CHECKS)
              : vscode.window.showWarningMessage(
                  message,
                  SHOW_VULNERABLE,
                  STOP_VULNERABILITY_CHECKS,
                );
          securityRaised();
          const choice = await pending;
          return choice === SHOW_VULNERABLE
            ? 'show'
            : choice === STOP_VULNERABILITY_CHECKS
              ? 'disable'
              : undefined;
        },
        now: () => Date.now(),
        showVulnerable: () => provider.showTab('vulnerable'),
        state: context.workspaceState,
      }).catch(report('vulnerability'))
    : Promise.resolve();
  void security.then(securityRaised);

  if (settings().get<boolean>(CHECK_ON_STARTUP_SETTING, true)) {
    void securityRaisedOrSkipped
      .then(() =>
        announceNewUpdates({
          disable: () =>
            settings().update(CHECK_ON_STARTUP_SETTING, false, vscode.ConfigurationTarget.Global),
          findUpdates: async () => {
            await provider.whenLoaded();
            return provider.availableUpdates();
          },
          notify: async (message): Promise<UpdateNotificationChoice> => {
            const choice = await vscode.window.showInformationMessage(
              message,
              SHOW_UPDATES,
              STOP_CHECKING,
            );
            return choice === SHOW_UPDATES
              ? 'show'
              : choice === STOP_CHECKING
                ? 'disable'
                : undefined;
          },
          showUpdates: () => provider.showTab('updates'),
          state: context.workspaceState,
        }),
      )
      .catch(report('update'));
  }

  void security
    .then(() =>
      remindAboutUncheckedPackages({
        days: settings().get<number>(LOCAL_FEED_REMINDER_SETTING, 0),
        disable: () =>
          settings().update(LOCAL_FEED_REMINDER_SETTING, 0, vscode.ConfigurationTarget.Global),
        findUnchecked: async () => {
          await provider.whenLoaded();
          return provider.securityFindings().unchecked;
        },
        notify: async (message): Promise<SecurityNotificationChoice> => {
          const choice = await vscode.window.showInformationMessage(
            message,
            SHOW_DETAILS,
            STOP_REMINDING,
          );
          return choice === SHOW_DETAILS
            ? 'show'
            : choice === STOP_REMINDING
              ? 'disable'
              : undefined;
        },
        now: () => Date.now(),
        showDetails: () => provider.showTab('vulnerable'),
        state: context.workspaceState,
      }),
    )
    .catch(report('local feed reminder'));
}

function settings(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('topMarksNuGetPackageManager');
}

export function deactivate(): void {}

/** Saving several files at once raises a burst of events; refresh once they settle. */
function createDebouncedRefresh(
  provider: PackageManagerViewProvider,
): (scope: RefreshScope) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingScope: RefreshScope = 'projects';

  return (scope) => {
    pendingScope = scope === 'all' ? 'all' : pendingScope;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const refreshScope = pendingScope;
      pendingScope = 'projects';
      void provider.refreshIfLoaded(refreshScope);
    }, WATCHER_REFRESH_DELAY_MS);
  };
}
