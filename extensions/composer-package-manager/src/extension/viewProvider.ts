import * as vscode from 'vscode';

import { HoldStore, applyHold, watchHeldVersions } from '../../../../src/family/extension/holds';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { createCoalescedPoster } from '../../../../src/family/extension/coalescedPoster';
import {
  NO_FILTERS_BUTTON,
  setFiltersButton,
} from '../../../../src/family/extension/filtersButton';
import type { CommandRunner } from '../../../../src/family/extension/commandRunner';
import { isAbortError, SerialQueue } from '../../../../src/family/extension/concurrency';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import { vscodeUserInteraction } from '../../../../src/family/extension/userInteraction';
import {
  mountWebviewView,
  receiveWebviewMessage,
} from '../../../../src/family/extension/webviewView';
import { formatCount } from '../../../../src/family/text';
import type {
  ExtensionToWebviewMessage,
  PackageTab,
  WebviewToExtensionMessage,
} from '../shared/messages';
import { isWebviewToExtensionMessage } from '../shared/messages';
import type { RepositoryType } from '../shared/names';
import type {
  InstalledPackage,
  PackageManagerState,
  ProjectSummary,
  SearchResultItem,
} from '../shared/model';
import { abandonedNotice } from './abandoned';
import { manifestOverrideReason } from './changeGuards';
import type { Plan } from './changePlan';
import {
  planAddSource,
  planConsolidate,
  planInstall,
  planPackagist,
  planRemoveSource,
  planUninstall,
  planUpdate,
} from './changePlan';
import { offerCancel, showReport } from '../../../../src/family/extension/steppedRun';
import { offerDependencyMoves, reportRun, runPlan } from './changeRun';
import type { StepOutcome } from './changeRun';
import { olderThanMinimumWarning } from './composerExecutable';
import type { ComposerLocator, ComposerStatus } from './composerExecutable';
import type { RepositoryClients } from './composerRepository';
import { workspaceComposerRunner } from './composerRunner';
import { buildInstalledPackages } from './installedPackages';
import { NOT_ON_PACKAGIST, planLookup, resolveRoute, routeWarnings } from './lookups';
import type { PackageLookup } from './lookups';
import { checkPackages, createAsk, planLookups, pruneLookups } from './packageChecks';
import type { PendingLookup } from './packageChecks';
import { NotFoundError } from './packagist';
import type { PackageRelease, Packagist } from './packagist';
import { discoverProjects } from './projects';
import { describeReleases } from './releaseDetails';
import type { WorkspaceFiles } from './projects';
import { composeSources } from './sources';
import type { ComposedSources } from './sources';
import { readUserConfiguration } from './userConfiguration';
import type { UserConfiguration } from './userConfiguration';
import { vscodeUserFiles } from './userFiles';
import { vscodeWorkspaceFiles } from './workspaceFiles';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksComposerPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksComposerPackageManager.packages';

const CONSOLIDATE_IN_ONE_COMMAND_SETTING = 'topMarksComposerPackageManager.consolidateInOneCommand';
const INCLUDE_PRERELEASE_KEY = 'includePrerelease';
const SEARCH_PAGE_SIZE = 20;

export interface ProviderDependencies {
  readonly composer: ComposerLocator;
  readonly createPackagist: () => Packagist;
  readonly createRepositories: () => RepositoryClients;
  readonly environment: () => NodeJS.ProcessEnv;
  readonly files: WorkspaceFiles;
  /** The user's own Composer files and environment: the global config and auth, and COMPOSER_AUTH. */
  readonly readUserConfiguration: () => Promise<UserConfiguration>;
  readonly run: CommandRunner;
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  readonly ui: UserInteraction;
}

export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly dependencies: ProviderDependencies;
  private readonly holds: HoldStore;
  private composerProbe = 0;
  private composerStatus: ComposerStatus | undefined;
  private detailsController: AbortController | undefined;
  private latestRefresh: Promise<void> | undefined;
  private lookupController: AbortController | undefined;
  private lookupInProgress = false;
  private lookups = new Map<string, PackageLookup>();
  private operationTitles: string[] = [];
  private packagist: Packagist;
  private repositories: RepositoryClients;
  private sources: ComposedSources | undefined;
  private pendingTab: PackageTab | undefined;
  private projects: readonly ProjectSummary[] = [];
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
  private userHome: string | undefined;

  public constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly output: vscode.OutputChannel,
    private readonly subscriptions: vscode.Disposable[],
    dependencies: Partial<ProviderDependencies> & {
      readonly composer: ComposerLocator;
      readonly createPackagist: () => Packagist;
      readonly createRepositories?: () => RepositoryClients;
      readonly state: Pick<vscode.Memento, 'get' | 'update'>;
    },
  ) {
    this.dependencies = {
      createRepositories: () => {
        throw new Error('No repository client was given.');
      },
      environment: () => process.env,
      files: dependencies.files ?? vscodeWorkspaceFiles,
      readUserConfiguration: () =>
        readUserConfiguration(this.dependencies.environment(), process.platform, vscodeUserFiles),
      run: workspaceComposerRunner(vscode.workspace),
      ui: dependencies.ui ?? vscodeUserInteraction,
      ...dependencies,
    };
    this.holds = new HoldStore(this.dependencies.state, (name) => name.toLowerCase());
    this.packagist = this.dependencies.createPackagist();
    this.repositories = this.dependencies.createRepositories();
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
      title: 'Top Marks Composer Package Manager',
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
   * Rediscovers projects, then asks Packagist about every package and its advisories. A newer
   * refresh supersedes an older one, whose results are discarded. A manual refresh starts fresh
   * repository clients so a release published since is seen, and so does a change to `auth.json` or
   * the global `config.json`, which every answer depends on (`clearResponses`).
   */
  public refresh(options: { clearCaches?: boolean; clearResponses?: boolean } = {}): Promise<void> {
    const run = this.load(options);
    this.latestRefresh = run;
    return run;
  }

  public whenLoaded(): Promise<void> {
    return this.latestRefresh ?? Promise.resolve();
  }

  /** The setting that names Composer changed, so what was found is no longer known to be right. */
  public composerPathChanged(): void {
    this.composerStatus = undefined;
    this.composerProbe += 1;
  }

  public dispose(): void {
    this.statePoster.dispose();
    this.lookupController?.abort();
    this.searchController?.abort();
    this.detailsController?.abort();
  }

  private async load(options: { clearCaches?: boolean; clearResponses?: boolean }): Promise<void> {
    const generation = ++this.refreshGeneration;
    this.lookupController?.abort();

    if (options.clearCaches || options.clearResponses) {
      this.packagist = this.dependencies.createPackagist();
      this.repositories = this.dependencies.createRepositories();
      this.lookups.clear();
    }

    if (options.clearCaches) {
      this.dependencies.composer.clear();
      this.composerPathChanged();
    }

    await vscode.window.withProgress(
      { location: { viewId: PACKAGE_MANAGER_VIEW_ID } },
      async () => {
        if (options.clearCaches || this.status !== 'ready') {
          this.status = 'loading';
          await this.postState();
        }

        try {
          const discovery = await discoverProjects(this.dependencies.files);

          if (generation !== this.refreshGeneration) {
            return;
          }

          const user = await this.dependencies.readUserConfiguration();
          const composed = await composeSources({
            declarations: discovery.declarations,
            files: this.dependencies.files,
            projects: discovery.projects,
            trusted: vscode.workspace.isTrusted,
            user,
          });

          if (generation !== this.refreshGeneration) {
            return;
          }

          this.userHome = user.home;
          this.sources = composed;
          this.projects = composed.projects;
          this.warnings = [
            ...discovery.warnings,
            ...composed.warnings,
            ...routeWarnings(this.projects, composed.byProject),
          ];
          this.status = 'ready';
          pruneLookups(this.projects, this.lookups);
          const pending = planLookups(this.projects, this.lookups, composed.byProject);
          // Set before the post, so no list says "up to date" about packages not yet asked about.
          this.lookupInProgress = this.projects.some((project) => project.packages.length > 0);
          this.findComposer();
          await this.postState();
          await this.lookUpPackages(generation, pending);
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
      case 'addSource':
        return this.addSource(
          message.projectUri,
          message.id,
          message.address,
          message.repositoryType,
        );
      case 'loadPackageDetails':
        return this.loadDetails(message.requestId, message.id, message.version);
      case 'openFile':
        return this.openKnownFile(message.uri);
      case 'choosePackagist':
        return this.choosePackagist();
      case 'openUserFile':
        return this.openUserFile(message.file);
      case 'consolidatePackages':
        return this.consolidate(message.ids, message.projectUris);
      case 'installPackage':
        return this.install(message.id, message.version, message.projectUris, message.kind);
      case 'filtersState':
        return setFiltersButton(FILTERS_CONTEXT, message);
      case 'ready':
        this.webviewReady = true;
        await this.postState();
        return this.postPendingTab();
      case 'removeSource':
        return this.removeSource(message.projectUri, message.id);
      case 'search':
        return this.search(message.requestId, message.query, message.skip);
      case 'setHold':
        return this.setHold(message.id, message.projectUris, message.held);
      case 'setIncludePrerelease':
        await this.dependencies.state.update(INCLUDE_PRERELEASE_KEY, message.includePrerelease);
        return this.postState();
      case 'uninstallPackage':
        return this.uninstall(message.id, message.projectUris);
      case 'updatePackages':
        return this.update(message.ids, message.projectUris, message.lockOnly);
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

  /** Each composer.json has its own lock, so a hold covers only its own project. */
  private readonly shareGroup = (projectUri: string): string => projectUri;

  /** The packages a change may plan from: held installs are left out (see `holds.ts`). */
  private changeablePackages(): InstalledPackage[] {
    return this.holds.without(this.installedPackages(), this.shareGroup);
  }

  /** Held versions before a run, to say afterwards if the tool moved one (see `holds.ts`). */
  private watchHolds(): (after: readonly InstalledPackage[]) => string | undefined {
    return watchHeldVersions(
      this.holds.mark(this.installedPackages(), this.shareGroup),
      (install) => install.locked ?? install.baseline,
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
    return buildInstalledPackages(this.projects, this.lookups, this.includePrerelease);
  }

  private currentState(): PackageManagerState {
    const operation = this.operationTitles.at(-1);
    const blocked = this.changesBlockedReason();

    return {
      includePrerelease: this.includePrerelease,
      lookupInProgress: this.lookupInProgress,
      packages: this.holds.mark(this.installedPackages(), this.shareGroup),
      projects: this.projects,
      sources: this.sources?.rows ?? [],
      status: this.status,
      trusted: vscode.workspace.isTrusted,
      warnings: [
        ...(this.status === 'error'
          ? ['Package information could not be loaded. See the output channel for details.']
          : this.warnings),
        ...this.composerWarnings(),
      ],
      ...(blocked ? { changesBlockedReason: blocked } : {}),
      ...(operation ? { operation } : {}),
    };
  }

  /** What to say of the Composer that was found, once it is known: nothing for a current one. */
  private composerWarnings(): string[] {
    const warning = this.composerStatus?.available
      ? olderThanMinimumWarning(this.composerStatus.version)
      : undefined;

    return warning ? [warning] : [];
  }

  /** Why no change can be made at all, other than the workspace being untrusted, which is said separately. */
  private changesBlockedReason(): string | undefined {
    if (!vscode.workspace.isTrusted) {
      return undefined;
    }

    // While Composer is still being looked for nothing is blocked: a change waits for the answer.
    return (
      manifestOverrideReason(this.dependencies.environment()) ??
      (this.composerStatus?.available === false ? this.composerStatus.reason : undefined)
    );
  }

  /** Composer is not run, even for `--version`, until the workspace is trusted. */
  private findComposer(): void {
    if (!vscode.workspace.isTrusted || this.composerStatus) {
      return;
    }

    const probe = this.composerProbe;

    void this.dependencies.composer.status().then((status) => {
      if (probe === this.composerProbe) {
        this.composerStatus = status;
        this.statePoster.schedule();
      }
    });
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

  private async lookUpPackages(
    generation: number,
    pending: readonly PendingLookup[],
  ): Promise<void> {
    const controller = new AbortController();
    this.lookupController = controller;

    try {
      await checkPackages(
        {
          ask: this.ask,
          isCurrent: () => generation === this.refreshGeneration,
          lookups: this.lookups,
          onProgress: () => this.statePoster.schedule(),
          packagist: this.packagist,
          projects: this.projects,
          signal: controller.signal,
        },
        pending,
      );
    } catch (error) {
      if (!isAbortError(error)) {
        this.output.appendLine(`Packagist lookups failed: ${toErrorMessage(error)}`);
      }
    } finally {
      if (generation === this.refreshGeneration) {
        this.lookupInProgress = false;
        await this.postState();
      }
    }
  }

  private async search(requestId: number, query: string, skip: number): Promise<void> {
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
    const text = query.trim();
    const reply = (
      results: readonly SearchResultItem[],
      errors: readonly string[],
      hasMore: boolean,
    ): Promise<void> =>
      this.post({ append: skip > 0, errors, hasMore, requestId, results, type: 'searchResults' });

    if (!text) {
      await reply([], [], false);
      return;
    }

    try {
      const page = await this.packagist.search(text, skip, SEARCH_PAGE_SIZE, controller.signal);
      const installed = new Map(this.installedPackages().map((item) => [item.id, item]));
      const results = page.hits.map((hit): SearchResultItem => {
        const known = installed.get(hit.id);

        return {
          id: hit.id,
          installedProjects: [...new Set(known?.installs.map((install) => install.projectName))],
          installedVersions: [
            ...new Set(known?.installs.map((install) => install.locked ?? install.constraint)),
          ],
          ...(hit.abandoned ? { abandoned: abandonedNotice(hit.abandoned) } : {}),
          ...(hit.description ? { description: hit.description } : {}),
          ...(hit.downloads === undefined ? {} : { downloads: hit.downloads }),
        };
      });

      await reply(results, [], skip + page.hits.length < page.total);
    } catch (error) {
      if (!isAbortError(error)) {
        await reply([], [toErrorMessage(error)], false);
      }
    }
  }

  private async loadDetails(
    requestId: number,
    id: string,
    version: string | undefined,
  ): Promise<void> {
    this.detailsController?.abort();
    const controller = new AbortController();
    this.detailsController = controller;

    try {
      const releases = await this.releasesOf(id, controller.signal);
      await this.post({
        details: describeReleases(id, releases, version),
        requestId,
        type: 'packageDetails',
      });
    } catch (error) {
      if (!isAbortError(error)) {
        await this.post({
          error: error instanceof NotFoundError ? NOT_ON_PACKAGIST : toErrorMessage(error),
          requestId,
          type: 'packageDetails',
        });
      }
    }
  }

  /** One repository asked about one package, with the credentials of the project it is asked for. */
  private readonly ask = createAsk({
    credentials: (projectUri) => this.sources?.byProject.get(projectUri)?.credentials,
    packagist: () => this.packagist,
    repositories: () => this.repositories,
  });

  /**
   * The releases to describe: what the lookup already found, else the same route asked again, so a
   * package from a private repository is described from it and not from Packagist. A package no
   * project declares is a search result, which is Packagist's.
   */
  private async releasesOf(id: string, signal: AbortSignal): Promise<readonly PackageRelease[]> {
    const known = this.lookups.get(id);

    if (known?.status === 'found') {
      return known.releases;
    }

    if (!this.projects.some((project) => project.packages.some((entry) => entry.name === id))) {
      return this.packagist.packageReleases(id, signal);
    }

    const plan = planLookup(id, this.projects, this.sources?.byProject ?? new Map());
    const lookup =
      plan.kind === 'ask'
        ? await resolveRoute(plan.route, (step) => this.ask(plan.project.uri, step, id, signal))
        : plan.lookup;

    if (lookup.status === 'found') {
      return lookup.releases;
    }

    throw new Error(lookup.message ?? NOT_ON_PACKAGIST);
  }

  private async install(
    id: string,
    version: string,
    projectUris: readonly string[],
    kind?: 'development',
  ): Promise<void> {
    const executable = await this.changeGate();

    if (executable) {
      await this.apply(
        `Installing ${id} ${version}`,
        planInstall({
          id,
          packages: this.installedPackages(),
          ...(kind ? { kind } : {}),
          projects: this.projects,
          projectUris,
          version,
        }),
        executable,
      );
    }
  }

  private async uninstall(id: string, projectUris: readonly string[]): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const plan = planUninstall({ id, projects: this.projects, projectUris });
    const where = plan.steps.map((step) => step.project.name).join(', ');

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Remove ${id} from ${formatCount(plan.steps.length, 'project')}?`,
        `Composer will remove it from ${where}.`,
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
    lockOnly: boolean,
  ): Promise<void> {
    const executable = await this.changeGate();

    if (executable) {
      await this.apply(
        ids.length === 1
          ? `Updating ${ids[0] ?? ''}`
          : `Updating ${formatCount(ids.length, 'package')}`,
        planUpdate({
          ids,
          lockOnly,
          packages: this.changeablePackages(),
          projects: this.projects,
          projectUris,
        }),
        executable,
      );
    }
  }

  private async consolidate(ids: readonly string[], projectUris: readonly string[]): Promise<void> {
    const executable = await this.changeGate();

    if (executable) {
      await this.apply(
        ids.length === 1
          ? `Consolidating ${ids[0] ?? ''}`
          : `Consolidating ${formatCount(ids.length, 'package')}`,
        planConsolidate({
          ids,
          inOneCommand: vscode.workspace
            .getConfiguration()
            .get<boolean>(CONSOLIDATE_IN_ONE_COMMAND_SETTING, false),
          packages: this.changeablePackages(),
          projects: this.projects,
          projectUris,
        }),
        executable,
      );
    }
  }

  /** The address is passed on and never kept, logged or said: see `planAddSource`. */
  private async addSource(
    projectUri: string,
    id: string,
    address: string,
    repositoryType?: RepositoryType,
  ): Promise<void> {
    const executable = await this.changeGate();

    if (executable) {
      await this.apply(
        `Adding repository ${id}`,
        planAddSource({
          address,
          id,
          projects: this.projects,
          projectUri,
          ...(repositoryType ? { repositoryType } : {}),
          sources: this.sources?.rows ?? [],
        }),
        executable,
      );
    }
  }

  private async removeSource(projectUri: string, id: string): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const plan = planRemoveSource({
      id,
      projects: this.projects,
      projectUri,
      sources: this.sources?.rows ?? [],
    });
    const [step] = plan.steps;

    if (
      step &&
      !(await this.dependencies.ui.confirm(
        `Remove the repository ${id} from ${step.project.name}?`,
        'Composer will remove it from composer.json. Packages that come from it will no longer be found there.',
        'Remove',
      ))
    ) {
      return;
    }

    await this.apply(`Removing repository ${id}`, plan, executable);
  }

  /**
   * The Composer to run, or undefined after telling the user why no change can be made: an
   * untrusted workspace, a change already running, a `COMPOSER` that names another manifest, or no
   * Composer 2.
   */
  private async changeGate(): Promise<string | undefined> {
    const { ui } = this.dependencies;

    if (!vscode.workspace.isTrusted) {
      ui.showWarning('Trust this workspace to change packages.');
      return undefined;
    }

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current package change to finish.');
      return undefined;
    }

    const overridden = manifestOverrideReason(this.dependencies.environment());

    if (overridden) {
      ui.showWarning(overridden);
      return undefined;
    }

    const status = await this.dependencies.composer.status();
    this.composerStatus = status;

    if (!status.available) {
      ui.showWarning(status.reason);
      this.statePoster.schedule();
      return undefined;
    }

    return status.executable;
  }

  /**
   * Runs the plan one step at a time, so two commands never rewrite the same lock, checks each result
   * against what was chosen, tells the user, and then refreshes from what Composer left on disk.
   */
  private async apply(title: string, plan: Plan, executable: string): Promise<void> {
    const { ui } = this.dependencies;

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current package change to finish.');
      return;
    }

    const runs = plan.steps.length > 0;
    const heldMoved = this.watchHolds();
    let outcomes: StepOutcome[] = [];
    let notRun = 0;

    if (runs) {
      this.operationTitles.push(title);
      await this.postState();
    }

    try {
      if (runs) {
        ({ notRun, results: outcomes } = await ui.withProgress(
          title,
          (cancelled) =>
            this.queue.run(() =>
              runPlan(plan, {
                cancelled,
                directoryOf: (project) =>
                  vscode.Uri.joinPath(vscode.Uri.parse(project.uri), '..').fsPath,
                executable,
                log: (text) => this.output.appendLine(text),
                readProjects: async () =>
                  (await discoverProjects(this.dependencies.files)).projects,
                readRepositories: async () =>
                  (await discoverProjects(this.dependencies.files)).declarations,
                run: this.dependencies.run,
              }),
            ),
          offerCancel(plan.steps.length),
        ));
      }
    } finally {
      if (runs) {
        this.operationTitles.pop();
      }
    }

    const report = reportRun(title, outcomes, plan.skipped, notRun);
    showReport(
      ui,
      report,
      report.showOutput ? { label: 'Show Output', run: () => this.output.show(true) } : undefined,
    );

    const offer = offerDependencyMoves(outcomes);

    if (notRun === 0 && offer && (await ui.confirm(offer.message, offer.detail, 'Run Again'))) {
      await this.apply(`${title} with its dependencies`, offer.plan, executable);
      return;
    }

    if (runs) {
      await this.refresh();
      this.warnIfMoved(heldMoved);
    }
  }

  /** The user's own Composer files, which no message can name by path: only which of the two. */
  private async openUserFile(file: 'auth' | 'config'): Promise<void> {
    const { ui } = this.dependencies;
    const name = `${file}.json`;
    const home = this.userHome;

    if (home === undefined) {
      ui.showWarning(
        `Composer's home folder could not be worked out, so the global ${name} cannot be opened.`,
      );
      return;
    }

    const uri = vscode.Uri.file(`${home}/${name}`);

    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      ui.showInformation(`There is no global ${name} yet. Composer reads it from ${home}.`);
      return;
    }

    await ui.openFile(uri);
  }

  /** Which projects use Packagist, chosen from a list, and the difference made as a change. */
  private async choosePackagist(): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const chosen = await this.dependencies.ui.pickMany(
      'Projects that use Packagist',
      this.projects.map((project) => ({
        description: project.relativePath,
        id: project.uri,
        label: project.name,
        picked: !project.packagistDisabled,
      })),
    );

    if (chosen === undefined) {
      return;
    }

    await this.apply(
      'Choosing where Packagist is used',
      planPackagist({
        off: this.projects.map((project) => project.uri).filter((uri) => !chosen.includes(uri)),
        projects: this.projects,
      }),
      executable,
    );
  }

  private async openKnownFile(uri: string): Promise<void> {
    if (this.projects.some((project) => project.uri === uri)) {
      await this.dependencies.ui.openFile(vscode.Uri.parse(uri));
    }
  }
}
