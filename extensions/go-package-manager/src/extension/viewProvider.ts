import * as vscode from 'vscode';

import { createCoalescedPoster } from '../../../../src/family/extension/coalescedPoster';
import type { CommandRunner } from '../../../../src/family/extension/commandRunner';
import { isAbortError, SerialQueue } from '../../../../src/family/extension/concurrency';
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
  InstalledPackage,
  PackageManagerState,
  ProjectSummary,
  SearchResultItem,
} from '../shared/model';
import { isValidLookupPath, isValidVersion } from '../shared/names';
import { formatCount } from '../../../../src/family/text';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from './changePlan';
import type { Plan } from './changePlan';
import { reportRun, runPlan } from './changeRun';
import type { GoLocator, GoStatus } from './goExecutable';
import { workspaceGoRunner } from './goRunner';
import type { GoMod } from './goMod';
import type { ModuleLookup } from './installedPackages';
import { buildInstalledPackages } from './installedPackages';
import { describeModule } from './moduleDetails';
import type { VersionFacts } from './moduleDetails';
import type { ProxyAccess } from './goSources';
import { buildSources } from './goSources';
import type { ModuleProxy } from './moduleProxy';
import { NotFoundError, SkippedError } from './moduleProxy';
import type { Osv } from './osv';
import {
  auditModules,
  checkModules,
  foundLookup,
  planAudits,
  pinnedModules,
  planLookups,
  pruneLookups,
} from './packageChecks';
import type { Discovery, WorkspaceFiles } from './projects';
import { discoverProjects } from './projects';
import { localPath, vscodeWorkspaceFiles } from './workspaceFiles';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksGoPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksGoPackageManager.packages';

const INCLUDE_PRERELEASE_KEY = 'includePrerelease';

export interface ProviderDependencies {
  readonly createOsv: () => Osv;
  /**
   * The proxy chain, the private patterns and the credentials as the user's own configuration says,
   * read again on every refresh so a change to it, or the workspace becoming trusted, is seen.
   * Nothing from the workspace takes part.
   */
  readonly openProxy: (trusted: boolean) => Promise<ProxyAccess>;
  readonly files: WorkspaceFiles;
  /** Finds Go and says whether changes can be made with it. */
  readonly go: GoLocator;
  readonly run: CommandRunner;
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  readonly ui: UserInteraction;
}

/**
 * The Go view: it reads `go.mod`, `go.sum` and `go.work`, asks the user's module proxy and OSV
 * about the modules, and, for a click in a trusted workspace, runs Go to change requirements.
 */
export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly audits = new Map<string, AuditResult>();
  private checking = false;
  private checksController: AbortController | undefined;
  private detailsController: AbortController | undefined;
  private readonly dependencies: ProviderDependencies;
  private readonly holds: HoldStore;
  private goProbe = 0;
  private goStatus: GoStatus | undefined;
  private latestRefresh: Promise<void> | undefined;
  private readonly lookups = new Map<string, ModuleLookup>();
  private operationTitles: string[] = [];
  private readonly osv: Osv;
  private pendingTab: PackageTab | undefined;
  private projects: readonly ProjectSummary[] = [];
  private access: ProxyAccess | undefined;
  private proxy: ModuleProxy | undefined;
  private readonly queue = new SerialQueue();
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
    dependencies: Partial<ProviderDependencies> & {
      readonly createOsv: () => Osv;
      readonly go: GoLocator;
      readonly openProxy: (trusted: boolean) => Promise<ProxyAccess>;
      readonly state: Pick<vscode.Memento, 'get' | 'update'>;
    },
  ) {
    this.dependencies = {
      files: vscodeWorkspaceFiles,
      run: workspaceGoRunner(vscode.workspace),
      ui: vscodeUserInteraction,
      ...dependencies,
    };
    this.holds = new HoldStore(this.dependencies.state, (name) => name);
    this.osv = this.dependencies.createOsv();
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
      title: 'Top Marks Go Package Manager',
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
   * Rediscovers projects and reads the user's Go configuration again. A newer refresh supersedes an
   * older one, whose result is discarded. A manual refresh (`clearCaches`) forgets what the proxy
   * said, so the next lookup asks again.
   */
  public refresh(options: { clearCaches?: boolean } = {}): Promise<void> {
    const run = this.load(options);
    this.latestRefresh = run;
    return run;
  }

  /** The `goPath` setting changed: forget the Go that was found and look again. */
  public goPathChanged(): void {
    this.dependencies.go.clear();
    this.goStatus = undefined;
    this.goProbe += 1;
    this.findGo();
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
      this.proxy?.expire();
      this.osv.expire();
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
          const [access, discovery] = await Promise.all([
            this.dependencies.openProxy(vscode.workspace.isTrusted),
            this.discover(),
          ]);
          const { proxy } = access;

          if (generation !== this.refreshGeneration) {
            return;
          }

          this.access = access;
          this.proxy = proxy;
          this.projects = discovery.projects;
          this.warnings = discovery.warnings;
          this.status = 'ready';
          this.findGo();
          await this.postState();
          void this.runChecks(generation, proxy);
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
      case 'consolidatePackages':
        return this.consolidate(message.ids, message.projectUris);
      case 'createLockfile':
        return this.createLockfile(message.projectUris);
      case 'installPackage':
        return this.install(message.id, message.version, message.projectUris);
      case 'uninstallPackage':
        return this.uninstall(message.id, message.projectUris);
      case 'updatePackages':
        return this.update(message.ids, message.projectUris, message.all === true);
      case 'openUserConfig':
        return this.openUserConfig();
      case 'filtersState':
        return setFiltersButton(FILTERS_CONTEXT, message);
      case 'loadPackageDetails':
        return this.loadDetails(message.requestId, message.id, message.version);
      case 'openFile':
        return this.openKnownFile(message.uri, message.module);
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
    }
  }

  /**
   * Holds or releases a module in projects the host knows. Only the workspace's own storage changes,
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

  /** Modules of a go.work share one build list, so a hold on one covers the workspace. */
  private get shareGroup(): ShareGroup {
    return workspaceShareGroup(this.projects);
  }

  /**
   * The packages a change plans from, with held installs marked (see `holds.ts`): the plan leaves
   * each one and says it is held.
   */
  private changeablePackages(): InstalledPackage[] {
    return this.holds.mark(this.installedPackages(), this.shareGroup);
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
    return buildInstalledPackages(
      this.projects,
      this.lookups,
      this.audits,
      this.includePrerelease,
      vscode.workspace.isTrusted,
      this.goStatus?.available ? this.goStatus.version : undefined,
    );
  }

  /** Reads the workspace as it is on disk now, the way a refresh and the read-back of a change do. */
  private discover(): Promise<Discovery> {
    return discoverProjects(this.dependencies.files);
  }

  /**
   * Asks the user's proxy about every module a project records, and OSV about each release version,
   * in the background. A newer refresh supersedes it. Only a trusted workspace's module paths go to
   * OSV, and a private module's never do.
   */
  private async runChecks(generation: number, proxy: ModuleProxy): Promise<void> {
    this.checksController?.abort();
    const controller = new AbortController();
    this.checksController = controller;
    const { signal } = controller;
    const isCurrent = (): boolean => generation === this.refreshGeneration && !signal.aborted;

    pruneLookups(this.projects, this.lookups);
    const paths = planLookups(this.projects, this.lookups);
    const pinned = pinnedModules(this.projects);
    const queries = vscode.workspace.isTrusted
      ? planAudits(this.projects, this.audits, (path) => proxy.isPrivate(path))
      : [];

    this.checking = paths.length > 0 || queries.length > 0;
    this.statePoster.schedule();

    try {
      await Promise.all([
        checkModules(
          {
            isCurrent,
            lookups: this.lookups,
            moduleFile: (path, version, abort) => proxy.moduleFile(path, version, abort),
            onProgress: () => this.statePoster.schedule(),
            pinned,
            releaseTime: (path, version, abort) => proxy.versionTime(path, version, abort),
            signal,
            versions: (path, abort) => proxy.versions(path, abort),
          },
          paths,
        ),
        auditModules(
          {
            advisory: (id, abort) => this.osv.advisory(id, abort),
            audits: this.audits,
            isCurrent,
            onProgress: () => this.statePoster.schedule(),
            query: (batch, abort) => this.osv.query(batch, abort),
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
    const blocked = this.changesBlockedReason();

    return {
      includePrerelease: this.includePrerelease,
      lookupInProgress:
        this.checking || [...this.lookups.values()].some((lookup) => lookup.status === 'pending'),
      packages: this.holds.mark(this.installedPackages(), this.shareGroup),
      projects: this.projects,
      sources: this.access ? buildSources(this.access.facts, this.projects) : [],
      status: this.status,
      trusted: vscode.workspace.isTrusted,
      warnings:
        this.status === 'error'
          ? ['Package information could not be loaded. See the output channel for details.']
          : this.warnings,
      ...(blocked ? { changesBlockedReason: blocked } : {}),
      ...(operation ? { operation } : {}),
    };
  }

  /**
   * Why no change can be made at all, other than the workspace being untrusted, which is said
   * separately. While Go is still being looked for nothing is blocked: a change waits for it.
   */
  private changesBlockedReason(): string | undefined {
    return vscode.workspace.isTrusted && this.goStatus?.available === false
      ? this.goStatus.reason
      : undefined;
  }

  /** Go is not run, even for `go version`, until the workspace is trusted. */
  private findGo(): void {
    if (!vscode.workspace.isTrusted || this.goStatus) {
      return;
    }

    const probe = this.goProbe;

    void this.dependencies.go.status().then((status) => {
      if (probe === this.goProbe) {
        this.goStatus = status;
        this.statePoster.schedule();
      }
    });
  }

  private async install(
    id: string,
    version: string,
    projectUris: readonly string[],
  ): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const plan = planInstall({ id, projectUris, projects: this.projects, version });

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Set ${id} to ${version} in ${formatCount(plan.steps.length, 'project')}?`,
        `Go resolves the version, so it can also change other requirements, and the go and toolchain lines of go.mod, and it can add or remove entries in go.sum. Every change is listed afterwards. A module that no package of the project imports is recorded as // indirect, which this view does not list.`,
        'Install',
      ))
    ) {
      return;
    }

    await this.apply(`Installing ${id} ${version}`, plan, executable);
  }

  private async consolidate(ids: readonly string[], projectUris: readonly string[]): Promise<void> {
    const executable = await this.changeGate();

    if (executable) {
      await this.apply(
        ids.length === 1
          ? `Consolidating ${ids[0] ?? ''}`
          : `Consolidating ${formatCount(ids.length, 'module')}`,
        planConsolidate({
          ids,
          packages: this.changeablePackages(),
          projectUris,
          projects: this.projects,
        }),
        executable,
      );
    }
  }

  /**
   * Creates the hashes where a project with requirements has no go.sum. It plans from a fresh read
   * of the workspace, not from what was last shown, and the step looks again just before it runs.
   */
  private async createLockfile(projectUris: readonly string[]): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const projects = (await this.discover()).projects;
    const plan = planCreateLock({ projects, projectUris });
    const names = plan.steps.map((step) => step.project.name).join(', ');

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Create go.sum in ${names}?`,
        'This runs go mod download all, which downloads every module in the build graph into your module cache from the proxies your Go configuration names (and, where your configuration allows it, from the hosts the module paths name), and records their hashes. It does not run any module code and does not change go.mod.',
        'Create go.sum',
      ))
    ) {
      return;
    }

    await this.apply(`Creating go.sum${names ? ` in ${names}` : ''}`, plan, executable);
  }

  private async uninstall(id: string, projectUris: readonly string[]): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const plan = planUninstall({ id, projectUris, projects: this.projects });
    const where = plan.steps.map((step) => step.project.name).join(', ');

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Remove ${id} from ${formatCount(plan.steps.length, 'project')}?`,
        `This removes its require line from ${where} with go mod edit -droprequire, and nothing else: go.sum keeps its hashes, and the module can stay in the build graph through another requirement until go mod tidy is run.`,
        'Remove',
      ))
    ) {
      return;
    }

    await this.apply(`Removing ${id}`, plan, executable);
  }

  private async update(
    ids: readonly string[],
    projectUris: readonly string[],
    all: boolean,
  ): Promise<void> {
    const executable = await this.changeGate();

    if (executable) {
      await this.apply(
        ids.length === 1
          ? `Updating ${ids[0] ?? ''}`
          : `Updating ${formatCount(ids.length, 'module')}`,
        planUpdate({
          ids,
          leavePinned: all,
          packages: this.changeablePackages(),
          projectUris,
          projects: this.projects,
        }),
        executable,
      );
    }
  }

  /**
   * The Go to run, or undefined after telling the user why no change can be made: an untrusted
   * workspace, a change already running, or no Go that reads GOTOOLCHAIN.
   */
  private async changeGate(): Promise<string | undefined> {
    const { ui } = this.dependencies;

    if (!vscode.workspace.isTrusted) {
      ui.showWarning('Trust this workspace to change requirements.');
      return undefined;
    }

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current change to finish.');
      return undefined;
    }

    const status = await this.dependencies.go.status();
    this.goStatus = status;

    if (!status.available) {
      ui.showWarning(status.reason);
      this.statePoster.schedule();
      return undefined;
    }

    return status.executable;
  }

  /**
   * Runs the plan one step at a time, so two commands never rewrite the same file, checks each
   * result against what was chosen, tells the user, and then refreshes from what Go left on disk.
   */
  private async apply(title: string, plan: Plan, executable: string): Promise<void> {
    const { ui } = this.dependencies;

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current change to finish.');
      return;
    }

    const runs = plan.steps.length > 0;
    const heldMoved = this.watchHolds();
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
                directoryOf: (project) => {
                  // Go runs only in a folder on this disk.
                  const folder = localPath(
                    vscode.Uri.joinPath(vscode.Uri.parse(project.uri), '..').toString(),
                  );

                  if (folder === undefined) {
                    throw new Error(`${project.relativePath} is not in a folder on this disk.`);
                  }

                  return folder;
                },
                executable,
                log: (text) => this.output.appendLine(text),
                read: () => this.discover(),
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
   * Browse looks one module path up: the module proxy protocol has no search, and a site's search
   * has no public interface this view uses. Text that is not a path gets no request at all.
   */
  private async search(requestId: number, query: string): Promise<void> {
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
    const path = query.trim();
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

    if (!path || !isValidLookupPath(path) || !this.proxy) {
      await reply([], []);
      return;
    }

    try {
      const listing = await this.proxy.versions(path, controller.signal);
      const known = this.installedPackages().find((item) => item.id === path);
      const latest = listing.latest ?? listing.versions[0];

      await reply(
        [
          {
            id: path,
            installedProjects: [...new Set(known?.installs.map((install) => install.projectName))],
            installedVersions: [...new Set(known?.installs.map((install) => install.baseline))],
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
   * A module's details, asked of the proxy when it is opened. What was found is kept for the
   * Installed list too: whether the module is deprecated. A module that no proxy may be asked about
   * (private, or no proxy this view can ask) is not asked about, and says so.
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
    const installed = this.installedPackages().find((entry) => entry.id === id);
    const proxy = this.proxy;

    if (!proxy) {
      await this.post({
        error: 'The module proxy is not ready yet.',
        requestId,
        type: 'packageDetails',
      });
      return;
    }

    if (installed && !this.lookups.has(id)) {
      this.lookups.set(id, { status: 'pending' });
      this.statePoster.schedule();
    }

    try {
      const inUse = [...new Set(installed?.installs.map((install) => install.baseline))];
      const listing = await proxy.versions(id, signal);
      const newest = listing.versions[0];
      const chosen =
        version ?? inUse.find((candidate) => isValidVersion(candidate)) ?? listing.latest ?? newest;
      // What the panel adds is a bonus: without it the versions still show.
      const soft = <Value>(run: () => Promise<Value>): Promise<Value | undefined> =>
        run().catch((error: unknown) => {
          if (isAbortError(error)) {
            throw error;
          }

          this.output.appendLine(
            `Part of the details of ${id} could not be read: ${toErrorMessage(error)}`,
          );
          return undefined;
        });
      const [newestMod, info, chosenMod] = await Promise.all([
        newest ? soft(() => proxy.moduleFile(id, newest, signal)) : undefined,
        chosen ? soft(() => proxy.versionInfo(id, chosen, signal)) : undefined,
        chosen && chosen !== newest ? soft(() => proxy.moduleFile(id, chosen, signal)) : undefined,
      ]);
      const chosenFile: GoMod | undefined = chosen === newest ? newestMod : chosenMod;
      const facts: VersionFacts = {
        ...(chosenFile?.goVersion === undefined ? {} : { goVersion: chosenFile.goVersion }),
        ...(info?.published === undefined ? {} : { published: info.published }),
      };

      this.lookups.set(
        id,
        await foundLookup(
          listing,
          (candidate) => proxy.moduleFile(id, candidate, signal),
          signal,
          pinnedModules(this.projects).has(id)
            ? (candidate) => proxy.versionTime(id, candidate, signal)
            : undefined,
        ),
      );
      await this.post({
        details: describeModule(id, listing, {
          facts,
          includePrerelease: this.includePrerelease,
          inUse,
          ...(newestMod ? { newestMod } : {}),
          ...(chosen ? { version: chosen } : {}),
        }),
        requestId,
        type: 'packageDetails',
      });
    } catch (error) {
      if (isAbortError(error)) {
        if (this.lookups.get(id)?.status === 'pending') {
          this.lookups.delete(id);
        }

        return;
      }

      const message = toErrorMessage(error);

      this.lookups.set(
        id,
        error instanceof NotFoundError
          ? { status: 'notFound' }
          : error instanceof SkippedError
            ? { message, status: 'skipped' }
            : { message, status: 'failed' },
      );
      await this.post({ error: message, requestId, type: 'packageDetails' });
    } finally {
      this.statePoster.schedule();
    }
  }

  /**
   * Opens the user's own `go env` file, which is the file the Sources list said holds a setting. The
   * message names nothing: a file is never chosen by the webview.
   */
  private async openUserConfig(): Promise<void> {
    if (this.access?.userEnvFile !== undefined) {
      await this.dependencies.ui.openFile(vscode.Uri.file(this.access.userEnvFile));
    }
  }

  /**
   * Only a go.mod the host listed, at a line the host read: a message never names a file or a line
   * to open by itself.
   */
  private async openKnownFile(uri: string, module: string | undefined): Promise<void> {
    const project = this.projects.find((candidate) => candidate.uri === uri);

    if (project) {
      const line = module ? project.packages.find((item) => item.path === module)?.line : undefined;

      await this.dependencies.ui.openFile(
        vscode.Uri.parse(uri),
        line === undefined ? undefined : line - 1,
      );
    }
  }
}
