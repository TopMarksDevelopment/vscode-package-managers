import * as vscode from 'vscode';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { createCoalescedPoster } from '../../../../src/family/extension/coalescedPoster';
import { isAbortError, SerialQueue } from '../../../../src/family/extension/concurrency';
import type { HttpClient } from '../../../../src/family/extension/http';
import {
  NO_FILTERS_BUTTON,
  setFiltersButton,
} from '../../../../src/family/extension/filtersButton';
import {
  HoldStore,
  type ShareGroup,
  applyHold,
  workspaceShareGroup,
  watchHeldVersions,
} from '../../../../src/family/extension/holds';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { offerCancel, showReport } from '../../../../src/family/extension/steppedRun';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import { vscodeUserInteraction } from '../../../../src/family/extension/userInteraction';
import {
  mountWebviewView,
  receiveWebviewMessage,
} from '../../../../src/family/extension/webviewView';
import type {
  ExtensionToWebviewMessage,
  PackageTab,
  WebviewToExtensionMessage,
} from '../shared/messages';
import { isWebviewToExtensionMessage } from '../shared/messages';
import type {
  DependencySection,
  InstalledPackage,
  PackageManagerState,
  ProjectSummary,
  SearchResultItem,
  Tool,
} from '../shared/model';
import { isValidPackageName, normalizeName } from '../shared/names';
import { formatCount } from '../../../../src/family/text';
import { withToolStatus } from './changeGuards';
import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from './changePlan';
import type { Plan } from './changePlan';
import { reportRun, runPlan } from './changeRun';
import type { IndexBook } from './indexes';
import { IndexLookups } from './indexes';
import type { PackageLookup } from './installedPackages';
import { buildInstalledPackages } from './installedPackages';
import type { Osv } from './osv';
import {
  auditPackages,
  checkPackages,
  planAudits,
  planLookups,
  pruneLookups,
} from './packageChecks';
import { describePackage, latestVersion } from './packageDetails';
import type { Discovery, WorkspaceFiles } from './projects';
import { discoverProjects, lookupKeyOf, packageId } from './projects';
import type { IndexListing, PyPi } from './pypi';
import { NotFoundError } from './pypi';
import type { CredentialSettings } from './ownSettings';
import {
  ignoredHostsWarning,
  keyringOf,
  NO_CREDENTIAL_SETTINGS,
  optionalReadsOf,
} from './ownSettings';
import { planEffects } from './toolEffects';
import type { ToolLocator, ToolStatus } from './toolExecutable';
import type { ToolRunner } from './toolRunner';
import type { KeyringChoice, OptionalReads, UserConfiguration } from './userConfig';
import { KEYRING_OFF } from './userConfig';
import { vscodeWorkspaceFiles } from './workspaceFiles';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksPythonPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksPythonPackageManager.packages';

const INCLUDE_PRERELEASE_KEY = 'includePrerelease';

const NOT_READY = 'The projects are still being read.';

/** Said of a name no project declares, where the user's own configuration replaces PyPI. */
export const UNDECLARED_ELSEWHERE =
  'Your own pip or uv configuration puts another index in PyPI’s place, so a name that no project declares is not sent to PyPI. Declare it in a project to have it looked up where that project’s tool would.';

export interface ProviderDependencies {
  readonly files: WorkspaceFiles;
  /** Asks the indexes other than PyPI; PyPI has its own client, which sends no credential. */
  readonly http: HttpClient;
  readonly osv: Osv;
  readonly pypi: PyPi;
  /**
   * The settings that decide where a password may go, from the user's own level only, read again
   * on every refresh. Absent, nothing is trusted and nothing extra is read.
   */
  readonly credentialSettings: () => CredentialSettings;
  readonly run: ToolRunner;
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  /** Finds uv and Poetry and says whether changes can be made with each. */
  readonly tools: ToolLocator;
  readonly ui: UserInteraction;
  /**
   * The indexes the user's own configuration names (the environment, `pip.conf`, `uv.toml`), read
   * again on every refresh. Nothing from the workspace takes part in it. `read` names the files
   * beyond those that are read only because a setting of the user's own asks for them.
   */
  readonly userConfiguration: (read: OptionalReads) => Promise<UserConfiguration>;
}

/**
 * The Python view: it reads `pyproject.toml`, requirements files, `uv.lock` and `poetry.lock`, asks
 * PyPI about the packages it may ask about, and OSV about the versions in use, and, for a click in
 * a trusted workspace, runs the project's own tool (uv or Poetry) to change a declaration or a lock.
 */
export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly audits = new Map<string, AuditResult>();
  private checking = false;
  private checksController: AbortController | undefined;
  private readonly dependencies: ProviderDependencies;
  private readonly holds: HoldStore;
  private detailsController: AbortController | undefined;
  private discovered: readonly ProjectSummary[] = [];
  private indexes: IndexBook | undefined;
  /** The keyring uv and Poetry are run with: off, unless the user's own setting says otherwise. */
  private keyring: KeyringChoice = KEYRING_OFF;
  /** The user's own files that named an index, as last read: the only ones Open shows. */
  private userFiles: { readonly pip?: string; readonly uv?: string } = {};
  private latestRefresh: Promise<void> | undefined;
  private readonly lookUp: IndexLookups;
  private readonly lookups = new Map<string, PackageLookup>();
  private operationTitles: string[] = [];
  private pendingTab: PackageTab | undefined;
  private projects: readonly ProjectSummary[] = [];
  private readonly queue = new SerialQueue();
  private toolProbe = 0;
  private readonly toolStatuses = new Map<Tool, ToolStatus>();
  private refreshGeneration = 0;
  private searchController: AbortController | undefined;
  private readonly statePoster = createCoalescedPoster(() =>
    this.post({ state: this.currentState(), type: 'state' }),
  );
  private status: PackageManagerState['status'] = 'loading';
  private view: vscode.WebviewView | undefined;
  private warnings: readonly string[] = [];
  private webviewReady = false;

  public constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly output: vscode.OutputChannel,
    private readonly subscriptions: vscode.Disposable[],
    dependencies: Partial<ProviderDependencies> &
      Pick<
        ProviderDependencies,
        'http' | 'osv' | 'pypi' | 'run' | 'state' | 'tools' | 'userConfiguration'
      >,
  ) {
    this.dependencies = {
      credentialSettings: () => NO_CREDENTIAL_SETTINGS,
      files: vscodeWorkspaceFiles,
      ui: vscodeUserInteraction,
      ...dependencies,
    };
    this.holds = new HoldStore(this.dependencies.state, normalizeName);
    this.lookUp = new IndexLookups(this.dependencies.http, this.dependencies.pypi);
  }

  private get includePrerelease(): boolean {
    return this.dependencies.state.get<boolean>(INCLUDE_PRERELEASE_KEY, false);
  }

  public resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.webviewReady = false;
    mountWebviewView(view, {
      extensionUri: this.extensionUri,
      onDispose: () => {
        if (this.view === view) {
          this.view = undefined;
          this.webviewReady = false;
          void setFiltersButton(FILTERS_CONTEXT, NO_FILTERS_BUTTON);
        }
      },
      onMessage: (message) => {
        void this.receive(message);
      },
      subscriptions: this.subscriptions,
      title: 'Top Marks Python Package Manager',
    });

    if (!this.latestRefresh) {
      void this.refresh();
    }
  }

  /** Shows or hides the filters, as the title bar's buttons ask; the webview says what it did. */
  public setFilters(shown: boolean): Promise<void> {
    return this.post({ shown, type: 'setFilters' });
  }

  /** Reveals the view on the given tab, opening the view first if it is closed. */
  public async showTab(tab: PackageTab): Promise<void> {
    this.pendingTab = tab;
    await vscode.commands.executeCommand(`${PACKAGE_MANAGER_VIEW_ID}.focus`);
    await this.postPendingTab();
  }

  public receive(message: unknown): Promise<void> {
    return receiveWebviewMessage(message, {
      handle: (valid) => this.handleMessage(valid),
      isValid: isWebviewToExtensionMessage,
      output: this.output,
      showError: (text) => this.dependencies.ui.showError(text),
    });
  }

  /**
   * Rediscovers projects and reads the user's own index configuration again. A newer refresh
   * supersedes an older one, whose result is discarded. A manual refresh (`clearCaches`) forgets
   * what the index said, so the next lookup asks again.
   */
  public refresh(options: { clearCaches?: boolean } = {}): Promise<void> {
    const run = this.load(options);
    this.latestRefresh = run;
    return run;
  }

  /** A setting that decides where a password may go changed: read everything again with it. */
  public credentialSettingsChanged(): Promise<void> {
    return this.refresh();
  }

  /** A tool's path setting changed: forget what was found and look again. */
  public toolPathChanged(): void {
    this.dependencies.tools.clear();
    this.toolStatuses.clear();
    this.toolProbe += 1;
    this.applyToolStatuses();
    this.findTools();
    this.statePoster.schedule();
  }

  public whenLoaded(): Promise<void> {
    return this.latestRefresh ?? Promise.resolve();
  }

  public dispose(): void {
    this.statePoster.dispose();
    this.searchController?.abort();
    this.detailsController?.abort();
    this.checksController?.abort();
  }

  private async load(options: { clearCaches?: boolean }): Promise<void> {
    const generation = ++this.refreshGeneration;

    if (options.clearCaches) {
      this.dependencies.pypi.expire();
      this.dependencies.osv.expire();
      this.lookUp.expire();
      this.lookups.clear();
      this.audits.clear();
    }

    await vscode.window.withProgress(
      { location: { viewId: PACKAGE_MANAGER_VIEW_ID } },
      async () => {
        if (options.clearCaches || this.status !== 'ready') {
          this.status = 'loading';
          await this.postState();
        }

        try {
          const discovery = await this.discover();

          if (generation !== this.refreshGeneration) {
            return;
          }

          this.discovered = discovery.projects;
          this.indexes = discovery.indexes;
          this.applyToolStatuses();
          this.warnings = discovery.warnings;
          this.status = 'ready';
          this.findTools();
          await this.postState();
          void this.runChecks(generation);
        } catch (error) {
          this.output.appendLine(`Refresh failed: ${toErrorMessage(error)}`);

          if (generation === this.refreshGeneration) {
            this.status = 'error';
            await this.postState();
          }
        }
      },
    );
  }

  private async handleMessage(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.type) {
      case 'filtersState':
        return setFiltersButton(FILTERS_CONTEXT, message);
      case 'loadPackageDetails':
        return this.loadDetails(message.requestId, message.id, message.version);
      case 'openFile':
        return this.openKnownFile(message.uri, message.find);
      case 'ready':
        this.webviewReady = true;
        await this.postState();
        return this.postPendingTab();
      case 'search':
        return this.search(message.requestId, message.query);
      case 'setHold':
        return this.setHold(message.id, message.projectUris, message.held);
      case 'setIncludePrerelease':
        await this.dependencies.state.update(INCLUDE_PRERELEASE_KEY, message.includePrerelease);
        return this.postState();
      case 'consolidatePackages':
        return this.consolidate(message.ids, message.projectUris);
      case 'createLockfile':
        return this.createLockfile(message.projectUris);
      case 'installPackage':
        return this.install(message.id, message.version, message.projectUris, message.section);
      case 'uninstallPackage':
        return this.uninstall(message.id, message.projectUris);
      case 'updatePackages':
        return this.update(message.ids, message.projectUris, message.lockOnly);
      case 'openUserConfig':
        return this.openUserConfig(message.tool);
    }
  }

  /**
   * Opens the user's own pip or uv configuration file: the one the host read an index from, and no
   * other. The message names a tool and nothing else, so it cannot name a file.
   */
  private async openUserConfig(tool: 'pip' | 'uv'): Promise<void> {
    const file = this.userFiles[tool];

    if (file !== undefined && this.indexes?.hasUserFile(tool)) {
      await this.dependencies.ui.openFile(vscode.Uri.file(file));
    }
  }

  /** Every version the indexes of a lookup list for its package. */
  private versionsFor(key: string, signal: AbortSignal): Promise<IndexListing> {
    return this.lookUp.versions(this.indexes, key, signal);
  }

  /**
   * What a package the projects declare is looked up by: the first declaration that is asked about.
   * A package no project declares is a name the user typed or opened, and PyPI is asked.
   */
  private lookupKeyFor(id: string): string {
    for (const project of this.projects) {
      for (const reference of project.packages) {
        if (
          reference.source === 'index' &&
          reference.skippedReason === undefined &&
          packageId(reference.name) === id
        ) {
          return lookupKeyOf(reference);
        }
      }
    }

    return id;
  }

  /** What blocks a change in each project, with a tool that was looked for and cannot be run. */
  private withTools(projects: readonly ProjectSummary[]): ProjectSummary[] {
    const unavailable: Partial<Record<Tool, string>> = {};

    for (const [tool, status] of this.toolStatuses) {
      if (!status.available) {
        unavailable[tool] = status.reason;
      }
    }

    return withToolStatus(projects, unavailable);
  }

  private applyToolStatuses(): void {
    this.projects = this.withTools(this.discovered);
  }

  private toolsInUse(): Tool[] {
    return [...new Set(this.discovered.flatMap((project) => (project.tool ? [project.tool] : [])))];
  }

  /**
   * Neither tool is run, even for its version, until the workspace is trusted, and only a tool some
   * project uses is looked for at all.
   */
  private findTools(): void {
    if (!vscode.workspace.isTrusted) {
      return;
    }

    const probe = this.toolProbe;

    for (const tool of this.toolsInUse()) {
      if (!this.toolStatuses.has(tool)) {
        void this.dependencies.tools.status(tool).then((status) => {
          if (probe === this.toolProbe) {
            this.toolStatuses.set(tool, status);
            this.applyToolStatuses();
            this.statePoster.schedule();
          }
        });
      }
    }
  }

  /**
   * Whether a change may start, after telling the user why not: an untrusted workspace, or a change
   * already running. Then every tool a project uses has been asked for its version, so a plan is
   * made knowing which projects can be changed.
   */
  private async changeGate(): Promise<boolean> {
    const { ui } = this.dependencies;

    if (!vscode.workspace.isTrusted) {
      ui.showWarning('Trust this workspace to change dependencies.');
      return false;
    }

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current change to finish.');
      return false;
    }

    if (this.status !== 'ready') {
      ui.showWarning(NOT_READY);
      return false;
    }

    for (const tool of this.toolsInUse()) {
      this.toolStatuses.set(tool, await this.dependencies.tools.status(tool));
    }

    this.applyToolStatuses();
    this.statePoster.schedule();
    return true;
  }

  /** What the tools of a plan do when they run, for the question asked before they do. */
  private effectsOf(plan: Plan): string {
    return planEffects(plan.steps, this.projects, this.keyring);
  }

  private async install(
    id: string,
    version: string,
    projectUris: readonly string[],
    section: DependencySection | undefined,
  ): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const key = normalizeName(id);
    const packages = this.installedPackages();
    const plan = planInstall({
      id: key,
      name: packages.find((entry) => entry.id === key)?.name ?? id,
      packages,
      projectUris,
      projects: this.projects,
      version,
      ...(section ? { section } : {}),
    });

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Set ${key} to ${version} in ${formatCount(new Set(plan.steps.flatMap((step) => step.expectations.map((entry) => entry.projectUri))).size, 'project')}?`,
        `Where a project does not declare it, it is added as the exact pin ==${version}; a pin is replaced by that pin; a range is kept, and only the lock moves within it. ${this.effectsOf(plan)}`,
        'Install',
      ))
    ) {
      return;
    }

    await this.apply(`Installing ${key} ${version}`, plan);
  }

  private async uninstall(id: string, projectUris: readonly string[]): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const key = normalizeName(id);
    const plan = planUninstall({
      id: key,
      packages: this.installedPackages(),
      projectUris,
      projects: this.projects,
    });
    const where = [...new Set(plan.steps.map((step) => step.project.name))].join(', ');

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Remove ${key} from ${where}?`,
        `Its declaration is removed from pyproject.toml, and the lock is resolved again without it. ${this.effectsOf(plan)}`,
        'Remove',
      ))
    ) {
      return;
    }

    await this.apply(`Removing ${key}`, plan);
  }

  private async update(
    ids: readonly string[],
    projectUris: readonly string[],
    lockOnly: boolean,
  ): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const keys = ids.map(normalizeName);
    const plan = planUpdate({
      ids: keys,
      lockOnly,
      packages: this.changeablePackages(),
      projectUris,
      projects: this.projects,
    });
    const title =
      keys.length === 1
        ? `Updating ${keys[0] ?? ''}`
        : `Updating ${formatCount(keys.length, 'package')}`;

    if (await this.confirmed(plan, `${title.replace('Updating', 'Update')}?`, 'Update')) {
      await this.apply(title, plan);
    }
  }

  private async consolidate(ids: readonly string[], projectUris: readonly string[]): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const keys = ids.map(normalizeName);
    const plan = planConsolidate({
      ids: keys,
      packages: this.changeablePackages(),
      projectUris,
      projects: this.projects,
    });
    const title =
      keys.length === 1
        ? `Consolidating ${keys[0] ?? ''}`
        : `Consolidating ${formatCount(keys.length, 'package')}`;

    if (
      await this.confirmed(plan, `${title.replace('Consolidating', 'Consolidate')}?`, 'Consolidate')
    ) {
      await this.apply(title, plan);
    }
  }

  /** Asks before a plan that would run a tool; a plan with nothing to run needs no answer. */
  private async confirmed(plan: Plan, question: string, action: string): Promise<boolean> {
    return (
      plan.steps.length === 0 ||
      this.dependencies.ui.confirm(
        question,
        `${formatCount(plan.steps.length, 'command')} will run. A pin is replaced by a pin of the new version; a range is kept, and only the lock moves within it. ${this.effectsOf(plan)}`,
        action,
      )
    );
  }

  /**
   * Creates the lock where a project's tool keeps one and there is none. It plans from a fresh read
   * of the workspace, not from what was last shown, and the step looks again just before it runs.
   */
  private async createLockfile(projectUris: readonly string[]): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const projects = this.withTools((await this.discover()).projects);
    const plan = planCreateLock({ projects, projectUris });
    const names = plan.steps.map((step) => step.project.name).join(', ');

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Create a lock in ${names}?`,
        `This resolves every dependency against the indexes the project and your own configuration name, and records the versions chosen now. No lock that exists is replaced. ${this.effectsOf(plan)}`,
        'Create lock',
      ))
    ) {
      return;
    }

    await this.apply(`Creating a lock${names ? ` in ${names}` : ''}`, plan);
  }

  /**
   * Runs the plan one step at a time, so two commands never rewrite the same lock, checks each
   * result against what was chosen, tells the user, and then refreshes from what was left on disk.
   */
  private async apply(title: string, plan: Plan): Promise<void> {
    const { ui } = this.dependencies;

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current change to finish.');
      return;
    }

    const runs = plan.steps.length > 0;
    const heldMoved = this.watchHolds();
    const executables: Partial<Record<Tool, string>> = {};

    for (const [tool, status] of this.toolStatuses) {
      if (status.available) {
        executables[tool] = status.executable;
      }
    }

    let outcome: Awaited<ReturnType<typeof runPlan>> = { notRun: 0, results: [] };

    if (runs) {
      this.operationTitles.push(title);
      await this.postState();
    }

    try {
      if (runs) {
        outcome = await ui.withProgress(
          title,
          (cancelled) =>
            this.queue.run(() =>
              runPlan(plan, {
                cancelled,
                directoryOf: (project) =>
                  vscode.Uri.joinPath(vscode.Uri.parse(project.uri), '..').fsPath,
                executables,
                keyring: this.keyring,
                log: (text) => this.output.appendLine(text),
                readProjects: async () => this.withTools((await this.discover()).projects),
                run: this.dependencies.run,
              }),
            ),
          offerCancel(plan.steps.length),
        );
      }
    } finally {
      if (runs) {
        this.operationTitles.pop();
      }
    }

    const report = reportRun(title, outcome.results, plan.skipped, outcome.notRun);

    showReport(
      ui,
      report,
      report.showOutput ? { label: 'Show Output', run: () => this.output.show(true) } : undefined,
    );

    if (runs) {
      await this.refresh();
      this.warnIfMoved(heldMoved);
    }
  }

  /**
   * Holds or releases a package in projects the host knows. Only the workspace's own storage changes,
   * so no trust is needed: a hold only ever narrows what a change may touch.
   */
  private async setHold(id: string, projectUris: readonly string[], held: boolean): Promise<void> {
    await applyHold({
      packages: this.installedPackages(),
      projects: this.projects,
      request: { held, id, projectUris },
      showError: (message) => this.dependencies.ui.showError(message),
      store: this.holds,
    });
    await this.postState();
  }

  /** Members of a uv workspace share its uv.lock, so a hold covers them all. */
  private get shareGroup(): ShareGroup {
    return workspaceShareGroup(this.projects);
  }

  /** The packages a change may plan from: held installs are left out (see `holds.ts`). */
  private changeablePackages(): InstalledPackage[] {
    return this.holds.without(this.installedPackages(), this.shareGroup);
  }

  /** Held versions before a run, to say afterwards if the tool moved one (see `holds.ts`). */
  private watchHolds(): (after: readonly InstalledPackage[]) => string | undefined {
    return watchHeldVersions(
      this.holds.mark(this.installedPackages(), this.shareGroup),
      (install) => install.baseline,
    );
  }

  private warnIfMoved(heldMoved: (after: readonly InstalledPackage[]) => string | undefined): void {
    const moved = heldMoved(this.installedPackages());

    if (moved) {
      this.output.appendLine(moved);
      this.dependencies.ui.showWarning(moved);
    }
  }

  private installedPackages(): InstalledPackage[] {
    return buildInstalledPackages(this.projects, this.lookups, {
      audits: this.audits,
      includePrerelease: this.includePrerelease,
      trusted: vscode.workspace.isTrusted,
    });
  }

  /** Reads the workspace as it is on disk now, with the user's own index configuration as it is now. */
  private async discover(): Promise<Discovery> {
    const settings = this.dependencies.credentialSettings();
    // Each of these files is the user's own, and is opened only because the user's own setting
    // asks: `.netrc` for lookups, Poetry's `auth.toml` once a host is trusted, and the keyring
    // choice when the tools are to keep it.
    const user = await this.dependencies.userConfiguration(optionalReadsOf(settings));

    this.keyring = keyringOf(settings, user);
    this.userFiles = {
      ...(user.pip.file === undefined ? {} : { pip: user.pip.file }),
      ...(user.uv.file === undefined ? {} : { uv: user.uv.file }),
    };

    const discovery = await discoverProjects(this.dependencies.files, {
      trusted: vscode.workspace.isTrusted,
      trustedHosts: settings.trustedHosts,
      user,
    });

    return settings.ignoredHosts > 0
      ? {
          ...discovery,
          warnings: [...discovery.warnings, ignoredHostsWarning(settings.ignoredHosts)],
        }
      : discovery;
  }

  /**
   * Asks the index about every package it may be asked about, and OSV about each of their versions
   * in use, in the background. A newer refresh supersedes it. Only the packages of a trusted
   * workspace go to OSV, and one that is routed to another index goes to neither.
   */
  private async runChecks(generation: number): Promise<void> {
    this.checksController?.abort();
    const controller = new AbortController();
    this.checksController = controller;
    const { signal } = controller;
    const { osv } = this.dependencies;
    const isCurrent = (): boolean => generation === this.refreshGeneration && !signal.aborted;

    pruneLookups(this.projects, this.lookups);
    const ids = planLookups(this.projects, this.lookups);
    const queries = vscode.workspace.isTrusted ? planAudits(this.projects, this.audits) : [];

    this.checking = ids.length > 0 || queries.length > 0;
    this.statePoster.schedule();

    try {
      await Promise.all([
        checkPackages(
          {
            isCurrent,
            lookups: this.lookups,
            onProgress: () => this.statePoster.schedule(),
            signal,
            versions: (key, abort) => this.versionsFor(key, abort),
          },
          ids,
        ),
        auditPackages(
          {
            advisory: (id, abort) => osv.advisory(id, abort),
            audits: this.audits,
            isCurrent,
            onProgress: () => this.statePoster.schedule(),
            query: (batch, abort) => osv.query(batch, abort),
            signal,
          },
          queries,
        ),
      ]);
    } catch (error) {
      if (!isAbortError(error)) {
        this.output.appendLine(`The background checks failed: ${toErrorMessage(error)}`);
      }
    } finally {
      if (this.checksController === controller) {
        this.checking = false;
        this.statePoster.schedule();
      }
    }
  }

  private currentState(): PackageManagerState {
    const operation = this.operationTitles.at(-1);

    return {
      ...(operation ? { operation } : {}),
      includePrerelease: this.includePrerelease,
      lookupInProgress:
        this.checking || [...this.lookups.values()].some((lookup) => lookup.status === 'pending'),
      packages: this.holds.mark(this.installedPackages(), this.shareGroup),
      projects: this.projects,
      sources: this.indexes?.sources(this.projects) ?? [],
      status: this.status,
      trusted: vscode.workspace.isTrusted,
      warnings:
        this.status === 'error'
          ? ['Package information could not be loaded. See the output channel for details.']
          : this.warnings,
    };
  }

  private async postPendingTab(): Promise<void> {
    const tab = this.pendingTab;

    if (this.view && this.webviewReady && tab) {
      this.pendingTab = undefined;
      await this.post({ tab, type: 'showTab' });
    }
  }

  private async post(message: ExtensionToWebviewMessage): Promise<void> {
    await this.view?.webview.postMessage(message);
  }

  private postState(): Promise<void> {
    return this.statePoster.now();
  }

  /**
   * Why a package is not asked about: every declaration of it that could be asked is skipped, or no
   * project declares it and the user's own configuration has put another index in PyPI's place. A
   * name the user typed is otherwise asked of PyPI, which is what Browse says it looks up.
   */
  private skippedReason(id: string): string | undefined {
    const declared = this.installedPackages().find((entry) => entry.id === id);

    if (!declared) {
      // A name the user typed has no project to say which indexes it is asked of.
      return this.indexes?.replacesPyPi ? UNDECLARED_ELSEWHERE : undefined;
    }

    return declared.lookup === 'skipped' ? declared.lookupMessage : undefined;
  }

  /**
   * Browse looks one exact name up: no index has a search this view can use. Text that is not a
   * package name gets no request at all, and neither does a name whose every declaration is routed
   * elsewhere, since asking PyPI for it would send PyPI a name that may be private.
   */
  private async search(requestId: number, query: string): Promise<void> {
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
    const name = query.trim();
    const reply = (
      results: readonly SearchResultItem[],
      errors: readonly string[],
    ): Promise<void> =>
      this.post({
        append: false,
        errors,
        hasMore: false,
        requestId,
        results,
        type: 'searchResults',
      });

    if (!name || !isValidPackageName(name)) {
      await reply([], []);
      return;
    }

    if (this.status !== 'ready') {
      await reply([], [NOT_READY]);
      return;
    }

    const id = normalizeName(name);
    const skipped = this.skippedReason(id);

    if (skipped !== undefined) {
      await reply([], [skipped]);
      return;
    }

    try {
      const { pypi } = this.dependencies;
      const lookupKey = this.lookupKeyFor(id);
      const listing = await this.versionsFor(lookupKey, controller.signal);
      // The summary is a bonus, and PyPI's alone: a package asked of another index is not named
      // to PyPI for it.
      const info =
        lookupKey === id
          ? await pypi.info(id, controller.signal).catch((error: unknown) => {
              if (isAbortError(error)) {
                throw error;
              }

              return undefined;
            })
          : undefined;
      const known = this.installedPackages().find((item) => item.id === id);
      const latest = latestVersion(listing.versions);

      await reply(
        [
          {
            id,
            installedProjects: [...new Set(known?.installs.map((install) => install.projectName))],
            installedVersions: [
              ...new Set(
                known?.installs.flatMap((install) => (install.baseline ? [install.baseline] : [])),
              ),
            ],
            ...(info?.summary ? { description: info.summary } : {}),
            ...(latest ? { latest } : {}),
          },
        ],
        [],
      );
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }

      await reply([], error instanceof NotFoundError ? [] : [toErrorMessage(error)]);
    }
  }

  /**
   * A package's details, asked of PyPI when it is opened. What was found is kept for the Installed
   * list too: its summary and which versions are yanked. A package that is routed elsewhere is not
   * asked about, and says so.
   */
  private async loadDetails(
    requestId: number,
    id: string,
    version: string | undefined,
  ): Promise<void> {
    this.detailsController?.abort();
    const controller = new AbortController();
    this.detailsController = controller;
    const { signal } = controller;
    const key = normalizeName(id);
    const fail = (error: string): Promise<void> =>
      this.post({ error, requestId, type: 'packageDetails' });

    if (this.status !== 'ready') {
      return fail(NOT_READY);
    }

    const installed = this.installedPackages().find((entry) => entry.id === key);
    const skipped = this.skippedReason(key);

    if (skipped !== undefined) {
      return fail(skipped);
    }

    const lookupKey = this.lookupKeyFor(key);

    if (installed && !this.lookups.has(lookupKey)) {
      this.lookups.set(lookupKey, { status: 'pending' });
      this.statePoster.schedule();
    }

    try {
      const { pypi } = this.dependencies;
      const listing = await this.versionsFor(lookupKey, signal);
      // PyPI's summary, licence and links are asked only for a package that is asked of PyPI alone.
      const info =
        lookupKey === key
          ? await pypi.info(key, signal).catch((error: unknown) => {
              if (isAbortError(error)) {
                throw error;
              }

              this.output.appendLine(
                `The summary of ${key} could not be read: ${toErrorMessage(error)}`,
              );
              return undefined;
            })
          : undefined;

      if (installed) {
        this.lookups.set(lookupKey, {
          status: 'found',
          truncated: listing.truncated,
          versions: listing.versions,
          ...(info?.summary ? { description: info.summary } : {}),
        });
      }

      await this.post({
        details: describePackage(
          key,
          installed?.name ?? id,
          listing.versions,
          info,
          version,
          this.includePrerelease,
        ),
        requestId,
        type: 'packageDetails',
      });
    } catch (error) {
      if (isAbortError(error)) {
        if (this.lookups.get(lookupKey)?.status === 'pending') {
          this.lookups.delete(lookupKey);
        }

        return;
      }

      const message = toErrorMessage(error);

      if (installed) {
        this.lookups.set(
          lookupKey,
          error instanceof NotFoundError ? { status: 'notFound' } : { message, status: 'failed' },
        );
      }

      await fail(message);
    } finally {
      this.statePoster.schedule();
    }
  }

  /**
   * Only a file the host listed as a project, at a line the host read for a package it listed, or a
   * workspace file the host listed as declaring an index: a message never names a file or a line to
   * open by itself.
   */
  private async openKnownFile(uri: string, find: string | undefined): Promise<void> {
    const project = this.projects.find((candidate) => candidate.uri === uri);

    if (
      !project &&
      this.indexes?.sources(this.projects).some((source) => source.file?.uri === uri)
    ) {
      await this.dependencies.ui.openFile(vscode.Uri.parse(uri));
      return;
    }

    if (project) {
      const wanted = find === undefined ? undefined : normalizeName(find);
      const line =
        wanted === undefined
          ? undefined
          : project.packages.find(
              (item) => isValidPackageName(item.name) && normalizeName(item.name) === wanted,
            )?.line;

      await this.dependencies.ui.openFile(
        vscode.Uri.parse(uri),
        line === undefined ? undefined : line - 1,
      );
    }
  }
}
