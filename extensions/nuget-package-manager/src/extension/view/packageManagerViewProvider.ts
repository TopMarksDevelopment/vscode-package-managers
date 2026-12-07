import * as vscode from 'vscode';

import type {
  ExtensionToWebviewMessage,
  PackageTab,
  WebviewToExtensionMessage,
} from '../../shared/messages';
import { isWebviewToExtensionMessage } from '../../shared/messages';
import type {
  InstalledPackage,
  NugetSource,
  PackageManagerState,
  ProjectSummary,
  SearchResultItem,
} from '../../shared/model';
import { createCoalescedPoster } from '../../../../../src/family/extension/coalescedPoster';
import { readsAsOption } from '../../../../../src/family/extension/arguments';
import { knownProjects } from '../../../../../src/family/extension/knownProjects';
import {
  HoldStore,
  type ShareGroup,
  projectShareGroup,
} from '../../../../../src/family/extension/holds';
import { ManagerHolds } from '../../../../../src/family/extension/hostHolds';
import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import {
  NO_FILTERS_BUTTON,
  setFiltersButton,
} from '../../../../../src/family/extension/filtersButton';
import { ConcurrencyLimiter, isAbortError } from '../../../../../src/family/extension/concurrency';
import {
  mountWebviewView,
  receiveWebviewMessage,
} from '../../../../../src/family/extension/webviewView';
import { createFetchHttpClient, FeedRequestCache } from '../feeds/httpClient';
import { IconService } from '../feeds/iconService';
import type { IconSource } from '../feeds/packageFeed';
import type { AggregatedVersion } from '../feeds/packageFeedService';
import { createFeedFactory, PackageFeedService } from '../feeds/packageFeedService';
import type { PackageLookup } from '../packages/installedPackages';
import {
  buildInstalledPackages,
  highestVulnerabilitySeverity,
} from '../packages/installedPackages';
import type { LicenseRequest } from '../packages/licenseAcceptance';
import {
  ACCEPTED_LICENSES_KEY,
  checkLicenses,
  licensePrompt,
  readAcceptedLicenses,
  rememberLicenses,
} from '../packages/licenseAcceptance';
import type { NuGetVersion } from '../packages/nugetVersion';
import type { PackageUpdate } from '../packages/updateNotifications';
import { compareVersions, parseVersion, requestedBaselineVersion } from '../packages/nugetVersion';
import type { SecurityFindings } from '../packages/securityNotifications';
import { findUncheckedPackages, findVulnerablePackages } from '../packages/securityNotifications';
import { buildPackageDetails, selectDetailsVersion } from '../packages/packageDetails';
import type { OperationPlan, PackageOperation } from '../packages/packageOperations';
import { PackageOperationService } from '../packages/packageOperationService';
import {
  heldLeftNote,
  needsConfirmation,
  planUpdateOperations,
} from '../packages/updateOperations';
import { reportApplied } from '../packages/outcomeReport';
import type { FeedOwnership } from '../packages/publisher';
import { describePublisher } from '../packages/publisher';
import type { ProjectFileSystem } from '../projects/projectContext';
import { discoverProjects } from '../projects/projectService';
import type { ProjectDiscoveryResult } from '../projects/projectSummaries';
import { workspaceFileSystem } from '../projects/workspaceFileSystem';
import type { NugetSourceResult } from '../sources/nugetSourceService';
import { describeNugetSource } from '../sources/sourceCollection';
import {
  addNugetSource,
  discoverNugetSources,
  removeNugetSource,
  setNugetSourceEnabled,
} from '../sources/nugetSourceService';
import { offerCancel, showReport } from '../../../../../src/family/extension/steppedRun';
import type { UserInteraction } from '../../../../../src/family/extension/userInteraction';
import { vscodeUserInteraction } from '../../../../../src/family/extension/userInteraction';
import { localFolders } from '../../../../../src/family/extension/workspaceFolder';
import { namesInBrief } from '../../../../../src/family/text';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksNuGetPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksNuGetPackageManager.packages';

const INCLUDE_PRERELEASE_KEY = 'topMarksNuGetPackageManager.includePrerelease';
const SEARCH_PAGE_SIZE = 25;
const LOOKUP_CONCURRENCY = 6;
const TRUST_REQUIRED = 'Trust this workspace before changing NuGet packages or sources.';

/** `projects` rediscovers project files only; `all` also re-resolves NuGet sources. */
export type RefreshScope = 'all' | 'projects';

export interface SourceActions {
  add(folder: vscode.WorkspaceFolder, name: string, location: string): Promise<void>;
  remove(folder: vscode.WorkspaceFolder, name: string): Promise<void>;
  setEnabled(folder: vscode.WorkspaceFolder, name: string, enabled: boolean): Promise<void>;
}

export interface ProviderDependencies {
  readonly discoverProjects: () => Promise<ProjectDiscoveryResult>;
  readonly discoverSources: (output: vscode.OutputChannel) => Promise<NugetSourceResult>;
  readonly feeds: PackageFeedService;
  readonly fileSystem: ProjectFileSystem;
  readonly icons: IconService;
  /** Accepted licenses belong to the user rather than the workspace, so they outlive it. */
  readonly licenses: Pick<vscode.Memento, 'get' | 'update'>;
  /** Cleared on an explicit refresh so feed data is fetched again. */
  readonly requestCache?: { clear(): void };
  readonly sourceActions: SourceActions;
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  readonly ui: UserInteraction;
  readonly userAgent: string;
}

export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly dependencies: ProviderDependencies;
  private readonly holds: ManagerHolds<InstalledPackage>;
  private readonly downloads = new Map<string, number>();
  private readonly iconSources = new Map<string, IconSource>();
  private readonly operations: PackageOperationService;
  private readonly operationTitles: string[] = [];
  private detailsController: AbortController | undefined;
  private inFlightScope: RefreshScope | undefined;
  private latestRefresh: Promise<void> | undefined;
  private lookupController: AbortController | undefined;
  private lookupInProgress = false;
  private lookups = new Map<string, PackageLookup>();
  /** A tab to open once the webview exists, for a request made while the view was closed. */
  private pendingTab: PackageTab | undefined;
  private projects: readonly ProjectSummary[] = [];
  private projectWarnings: readonly string[] = [];
  private refreshGeneration = 0;
  private searchController: AbortController | undefined;
  private sentIcons = new Set<string>();
  private sources: readonly NugetSource[] = [];
  private sourcesLoaded = false;
  private sourceWarnings: readonly string[] = [];
  private readonly statePoster = createCoalescedPoster(() =>
    this.post({ state: this.currentState(), type: 'state' }),
  );
  private status: PackageManagerState['status'] = 'loading';
  private view: vscode.WebviewView | undefined;
  private webviewReady = false;

  public constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly output: vscode.OutputChannel,
    private readonly subscriptions: vscode.Disposable[],
    dependencies: Partial<ProviderDependencies> = {},
  ) {
    const userAgent = dependencies.userAgent ?? 'TopMarksNuGetManager';
    let { feeds, requestCache } = dependencies;

    if (!feeds) {
      const cache = new FeedRequestCache(createFetchHttpClient(userAgent));
      feeds = new PackageFeedService(createFeedFactory(cache));
      requestCache = cache;
    }

    this.dependencies = {
      discoverProjects: dependencies.discoverProjects ?? (() => discoverProjects()),
      discoverSources: dependencies.discoverSources ?? discoverNugetSources,
      feeds,
      fileSystem: dependencies.fileSystem ?? workspaceFileSystem,
      icons: dependencies.icons ?? new IconService(),
      sourceActions: dependencies.sourceActions ?? {
        add: addNugetSource,
        remove: removeNugetSource,
        setEnabled: setNugetSourceEnabled,
      },
      licenses: dependencies.licenses ?? createMemoryState(),
      state: dependencies.state ?? createMemoryState(),
      ui: dependencies.ui ?? vscodeUserInteraction,
      userAgent,
      ...(requestCache ? { requestCache } : {}),
    };
    // NuGet package IDs are case-insensitive. NuGet runs no resolution that moves other declared
    // versions (each change edits the files planned), so nothing is watched after a run.
    this.holds = new ManagerHolds(
      new HoldStore(this.dependencies.state, (name) => name.toLowerCase()),
      {
        log: (message) => this.output.appendLine(message),
        packages: () => this.installedPackages(),
        projects: () => this.projects,
        shareGroup: () => this.shareGroup,
        showError: (message) => this.dependencies.ui.showError(message),
        showWarning: (message) => this.dependencies.ui.showWarning(message),
      },
    );
    this.operations = new PackageOperationService(this.dependencies.fileSystem);
  }

  private get includePrerelease(): boolean {
    return this.dependencies.state.get<boolean>(INCLUDE_PRERELEASE_KEY, false);
  }

  public resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.webviewReady = false;
    this.sentIcons = new Set();
    mountWebviewView(view, {
      extensionUri: this.extensionUri,
      extraResourceFolders: ['images'],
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
      title: 'Top Marks NuGet Package Manager',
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

  /** Resolves once the latest refresh, including any that supersede it, has finished. */
  public async whenLoaded(): Promise<void> {
    let current = this.latestRefresh ?? this.refresh();

    for (;;) {
      await current;

      if (!this.latestRefresh || this.latestRefresh === current) {
        return;
      }

      current = this.latestRefresh;
    }
  }

  /**
   * File watchers call this: until the view is opened or a startup check runs, nothing has been
   * loaded, and a background refresh would spend `dotnet` and network calls nobody asked for.
   */
  public refreshIfLoaded(scope: RefreshScope): Promise<void> {
    return this.latestRefresh ? this.refresh(scope) : Promise.resolve();
  }

  /** Every package with a newer version, across all projects. */
  public availableUpdates(): PackageUpdate[] {
    return buildInstalledPackages(this.projects, this.lookups, this.includePrerelease).flatMap(
      (installedPackage) =>
        installedPackage.updateVersion
          ? [{ id: installedPackage.id, version: installedPackage.updateVersion }]
          : [],
    );
  }

  /** Vulnerable installed versions and the packages whose feed could not be checked for them. */
  public securityFindings(): SecurityFindings {
    const packages = buildInstalledPackages(this.projects, this.lookups, this.includePrerelease);
    return {
      unchecked: findUncheckedPackages(packages),
      vulnerable: findVulnerablePackages(packages),
    };
  }

  /** Validates and handles a message from the webview; resolves once it has been handled. */
  public receive(message: unknown): Promise<void> {
    return receiveWebviewMessage(message, {
      handle: (valid) => this.handleMessage(valid),
      isValid: isWebviewToExtensionMessage,
      output: this.output,
      showError: (text) => this.dependencies.ui.showError(text),
    });
  }

  /**
   * Rediscovers projects (and sources for the `all` scope), then checks package sources for every
   * installed package. A newer refresh supersedes an older one, whose results are discarded.
   */
  public refresh(
    scope: RefreshScope = 'all',
    options: { clearCaches?: boolean } = {},
  ): Promise<void> {
    const run = this.load(scope, options);
    this.latestRefresh = run;
    return run;
  }

  private async load(scope: RefreshScope, options: { clearCaches?: boolean }): Promise<void> {
    const effectiveScope: RefreshScope =
      scope === 'all' || this.inFlightScope === 'all' || !this.sourcesLoaded ? 'all' : 'projects';
    const generation = ++this.refreshGeneration;
    this.inFlightScope = effectiveScope;
    this.lookupController?.abort();

    if (options.clearCaches) {
      this.dependencies.requestCache?.clear();
      this.lookups.clear();
    }

    // VS Code draws its own progress bar across the view while projects, sources and packages load.
    await vscode.window.withProgress(
      { location: { viewId: PACKAGE_MANAGER_VIEW_ID } },
      async () => {
        if (options.clearCaches || this.status !== 'ready') {
          this.status = 'loading';
          await this.postState();
        }

        try {
          const [projectResult, sourceResult] = await Promise.all([
            this.dependencies.discoverProjects(),
            effectiveScope === 'all' ? this.dependencies.discoverSources(this.output) : undefined,
          ]);

          if (generation !== this.refreshGeneration) {
            return;
          }

          this.inFlightScope = undefined;
          this.projects = projectResult.projects;
          this.projectWarnings = projectResult.warnings;

          if (sourceResult) {
            this.sources = sourceResult.sources;
            this.sourceWarnings = sourceResult.warnings;
            this.sourcesLoaded = true;
            this.dependencies.feeds.configure(this.sources);
          }

          this.status = 'ready';
          this.pruneLookups();
          await this.postState();
          await this.lookUpInstalledPackages(generation);
        } catch (error) {
          this.output.appendLine(`Refresh failed: ${toErrorMessage(error, 'Unknown error.')}`);

          if (generation === this.refreshGeneration) {
            this.inFlightScope = undefined;
            this.status = 'error';
            await this.postState();
          }
        }
      },
    );
  }

  public async promptToAddSource(): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      this.dependencies.ui.showWarning(TRUST_REQUIRED);
      return;
    }

    const workspaceFolder = await this.pickWorkspaceFolder();

    if (!workspaceFolder) {
      return;
    }

    const name = await vscode.window.showInputBox({
      ignoreFocusOut: true,
      prompt: 'Name for the NuGet source',
      title: 'Add NuGet Source',
      validateInput: validateRequiredInput,
    });

    if (!name) {
      return;
    }

    const location = await vscode.window.showInputBox({
      ignoreFocusOut: true,
      prompt: 'HTTPS service index URL or local package folder',
      title: 'Add NuGet Source',
      validateInput: validateSourceLocation,
    });

    if (!location) {
      return;
    }

    await this.runSourceAction(
      `Adding ${name.trim()}`,
      () => this.dependencies.sourceActions.add(workspaceFolder, name.trim(), location.trim()),
      `Added ${name.trim()} to ${workspaceFolder.name}/NuGet.Config.`,
    );
  }

  public dispose(): void {
    this.statePoster.dispose();
    this.lookupController?.abort();
    this.searchController?.abort();
    this.detailsController?.abort();
  }

  private async handleMessage(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.type) {
      case 'addSource':
        return this.promptToAddSource();
      case 'installPackage':
        return this.install(message.id, message.version, message.projectUris, message.origin);
      case 'loadPackageDetails':
        return this.loadDetails(message.requestId, message.id, message.version);
      case 'openFile':
        return this.openKnownFile(message.uri);
      case 'openSettings':
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          '@ext:TopMarksDevelopment.top-marks-nuget-package-manager',
        );
        return;
      case 'openSourceConfig':
        return this.openSourceConfig(message.workspaceFolderUri, message.name);
      case 'filtersState':
        return setFiltersButton(FILTERS_CONTEXT, message);
      case 'ready':
        this.webviewReady = true;
        this.sentIcons = new Set();
        await this.postState();
        await this.pushIcons([...this.iconSources.keys()]);
        return this.postPendingTab();
      case 'removeSource':
        return this.confirmAndRemoveSource(message.workspaceFolderUri, message.name);
      case 'search':
        return this.search(message.requestId, message.query, message.skip, message.feedKey);
      case 'setHold':
        return this.setHold(message.id, message.projectUris, message.held);
      case 'setIncludePrerelease':
        await this.dependencies.state.update(INCLUDE_PRERELEASE_KEY, message.includePrerelease);
        return this.postState();
      case 'setSourceEnabled':
        return this.changeSourceState(message.workspaceFolderUri, message.name, message.enabled);
      case 'uninstallPackage':
        return this.uninstall(message.id, message.projectUris);
      case 'updatePackages':
        return this.updatePackages(message.ids, message.projectUris);
    }
  }

  private currentState(): PackageManagerState {
    const operation = this.operationTitles.at(-1);
    return {
      feeds: this.dependencies.feeds.summaries,
      includePrerelease: this.includePrerelease,
      lookupInProgress: this.lookupInProgress,
      packages: this.holds.marked(),
      projects: this.projects,
      sources: this.sources.map(describeNugetSource),
      status: this.status,
      trusted: vscode.workspace.isTrusted,
      warnings:
        this.status === 'error'
          ? ['Package information could not be loaded. See the output channel for details.']
          : [...this.projectWarnings, ...this.sourceWarnings],
      ...(operation ? { operation } : {}),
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

  private async lookUpInstalledPackages(generation: number): Promise<void> {
    const controller = new AbortController();
    this.lookupController = controller;
    const installed = this.installedPackageBaselines();
    // A superseded refresh may have left this set; every path below must settle it.
    this.lookupInProgress = false;

    if (installed.size === 0) {
      await this.postState();
      return;
    }

    const skippedReason = !vscode.workspace.isTrusted
      ? 'Trust this workspace to check package sources for updates.'
      : this.dependencies.feeds.summaries.every((feed) => feed.unsupportedReason)
        ? 'No enabled package source can be queried.'
        : undefined;

    if (skippedReason) {
      for (const key of installed.keys()) {
        this.lookups.set(key, { message: skippedReason, status: 'skipped', versions: [] });
      }

      await this.postState();
      return;
    }

    this.lookupInProgress = true;
    await this.postState();
    const limiter = new ConcurrencyLimiter(LOOKUP_CONCURRENCY);

    await Promise.all(
      [...installed].map(([key, entry]) =>
        limiter.run(async () => {
          if (controller.signal.aborted) {
            return;
          }

          const lookup = await this.lookUpPackage(entry.id, entry.minVersion, controller.signal);

          if (lookup && generation === this.refreshGeneration) {
            this.lookups.set(key, lookup);
            this.statePoster.schedule();
          }
        }),
      ),
    );

    if (generation === this.refreshGeneration) {
      this.lookupInProgress = false;
      await this.postState();
      await this.pushIcons(
        [...this.lookups.values()].flatMap(
          (lookup) => lookup.versions[0]?.metadata?.iconSource?.key ?? [],
        ),
      );
    }
  }

  private async lookUpPackage(
    id: string,
    minVersion: NuGetVersion | undefined,
    signal: AbortSignal,
  ): Promise<PackageLookup | undefined> {
    try {
      const result = await this.dependencies.feeds.getPackage(
        id,
        minVersion ? { minVersion } : {},
        signal,
      );
      this.registerIcons(result.versions.map((version) => version.metadata?.iconSource));

      if (result.found) {
        const supplier = result.versions.find((version) => version.listed) ?? result.versions[0];
        const ownership = supplier ? await this.lookUpOwnership(id, supplier, signal) : undefined;
        return {
          status: 'found',
          versions: result.versions,
          ...(result.errors.length > 0 ? { message: result.errors.join(' ') } : {}),
          ...(ownership ? { ownership } : {}),
        };
      }

      return result.errors.length > 0
        ? { message: result.errors.join(' '), status: 'failed', versions: [] }
        : {
            message: `${id} was not found on any enabled package source.`,
            status: 'notFound',
            versions: [],
          };
    } catch (error) {
      return isAbortError(error)
        ? undefined
        : { message: toErrorMessage(error, 'Unknown error.'), status: 'failed', versions: [] };
    }
  }

  /** Owners are supplementary: when they cannot be read, the package is shown with its authors. */
  private async lookUpOwnership(
    id: string,
    supplier: Pick<AggregatedVersion, 'feedKey' | 'feedName'>,
    signal: AbortSignal,
  ): Promise<FeedOwnership | undefined> {
    try {
      const ownership = await this.dependencies.feeds.getOwnership(id, supplier.feedKey, signal);
      return ownership ? { ...ownership, feedName: supplier.feedName } : undefined;
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }

      this.output.appendLine(
        `Could not read the owners of ${id} from ${supplier.feedName}: ${toErrorMessage(error, 'Unknown error.')}`,
      );
      return undefined;
    }
  }

  /**
   * The lowest version installed for each package lets remote feeds skip registration pages that
   * cannot contain an update or the installed version's advisories.
   */
  private installedPackageBaselines(): Map<string, { id: string; minVersion?: NuGetVersion }> {
    const baselines = new Map<
      string,
      { id: string; minVersion?: NuGetVersion; unbounded: boolean }
    >();

    for (const reference of this.projects.flatMap((project) => project.packages)) {
      const key = reference.id.toLowerCase();
      const baseline = reference.version ? requestedBaselineVersion(reference.version) : undefined;
      const current = baselines.get(key) ?? { id: reference.id, unbounded: false };
      const unbounded = current.unbounded || !baseline;
      const minVersion =
        baseline && (!current.minVersion || compareVersions(baseline, current.minVersion) < 0)
          ? baseline
          : current.minVersion;

      baselines.set(key, { id: current.id, unbounded, ...(minVersion ? { minVersion } : {}) });
    }

    return new Map(
      [...baselines].map(([key, value]) => [
        key,
        {
          id: value.id,
          ...(value.minVersion && !value.unbounded ? { minVersion: value.minVersion } : {}),
        },
      ]),
    );
  }

  private pruneLookups(): void {
    const installed = new Set(
      this.projects.flatMap((project) =>
        project.packages.map((reference) => reference.id.toLowerCase()),
      ),
    );

    for (const key of [...this.lookups.keys()]) {
      if (!installed.has(key)) {
        this.lookups.delete(key);
      }
    }
  }

  private async search(
    requestId: number,
    query: string,
    skip: number,
    feedKey?: string,
  ): Promise<void> {
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
    const reply = (payload: {
      errors: string[];
      hasMore: boolean;
      results: SearchResultItem[];
    }): Promise<void> =>
      this.post({ append: skip > 0, requestId, type: 'searchResults', ...payload });

    if (!vscode.workspace.isTrusted) {
      return reply({
        errors: ['Trust this workspace to search package sources.'],
        hasMore: false,
        results: [],
      });
    }

    try {
      const result = await this.dependencies.feeds.search(
        query.trim(),
        {
          includePrerelease: this.includePrerelease,
          skip,
          take: SEARCH_PAGE_SIZE,
          ...(feedKey ? { feedKey } : {}),
        },
        controller.signal,
      );
      const installed = this.installedVersionsById();
      const results = await Promise.all(
        result.results.map(async (entry): Promise<SearchResultItem> => {
          this.registerIcons([entry.iconSource]);

          if (entry.totalDownloads !== undefined) {
            this.downloads.set(entry.id.toLowerCase(), entry.totalDownloads);
          }

          const ownership = entry.owners
            ? { feedName: entry.feedName, owners: entry.owners, verified: entry.verified === true }
            : await this.lookUpOwnership(entry.id, entry, controller.signal);
          const publisher = describePublisher(ownership, entry.authors);

          const highestSeverity = highestVulnerabilitySeverity(entry.vulnerabilities ?? []);

          return {
            feedName: entry.feedName,
            id: entry.id,
            installedVersions: installed.get(entry.id.toLowerCase()) ?? [],
            version: entry.version,
            ...(entry.deprecation ? { deprecation: entry.deprecation } : {}),
            ...(entry.description ? { description: entry.description } : {}),
            ...(entry.iconSource ? { iconKey: entry.iconSource.key } : {}),
            ...(publisher ? { publisher } : {}),
            ...(entry.totalDownloads === undefined ? {} : { totalDownloads: entry.totalDownloads }),
            ...(highestSeverity ? { highestSeverity } : {}),
          };
        }),
      );
      const errors = [
        ...result.errors,
        ...(this.dependencies.feeds.summaries.some((feed) => !feed.unsupportedReason)
          ? []
          : ['No enabled package source can be searched.']),
      ];

      await reply({ errors, hasMore: result.hasMore, results });
      await this.pushIcons(results.flatMap((entry) => entry.iconKey ?? []));
    } catch (error) {
      if (!isAbortError(error)) {
        await reply({
          errors: [toErrorMessage(error, 'Unknown error.')],
          hasMore: false,
          results: [],
        });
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

    if (!vscode.workspace.isTrusted) {
      return this.post({
        error: 'Trust this workspace to load package details.',
        requestId,
        type: 'packageDetails',
      });
    }

    try {
      const aggregated = await this.dependencies.feeds.getPackage(id, {}, controller.signal);
      this.registerIcons(aggregated.versions.map((entry) => entry.metadata?.iconSource));

      if (!aggregated.found) {
        return this.post({
          error:
            aggregated.errors.join(' ') || `${id} was not found on any enabled package source.`,
          requestId,
          type: 'packageDetails',
        });
      }

      const downloads = this.downloads.get(id.toLowerCase());
      const request = {
        id,
        includePrerelease: this.includePrerelease,
        ...(version ? { version } : {}),
        ...(downloads === undefined ? {} : { totalDownloads: downloads }),
      };
      const selected = selectDetailsVersion(request, aggregated);
      const ownership = selected
        ? await this.lookUpOwnership(id, selected, controller.signal)
        : undefined;
      const details = buildPackageDetails(request, aggregated, ownership);

      await this.post({ details, requestId, type: 'packageDetails' });
      await this.pushIcons(details.selected?.iconKey ? [details.selected.iconKey] : []);
    } catch (error) {
      if (!isAbortError(error)) {
        await this.post({
          error: toErrorMessage(error, 'Unknown error.'),
          requestId,
          type: 'packageDetails',
        });
      }
    }
  }

  /**
   * Installs a version in the chosen projects. From the details of an Updates or Consolidate row
   * (`origin`), that is the row's update or consolidation, which a hold blocks, so held projects
   * are left out; from Browse or a version the user picked elsewhere, it is an explicit choice.
   */
  private async install(
    id: string,
    version: string,
    projectUris: readonly string[],
    origin: 'consolidate' | 'updates' | undefined,
  ): Promise<void> {
    if (!this.assertCanWrite()) {
      return;
    }

    const known = this.knownProjectLocations(projectUris);

    if (!known) {
      return;
    }

    const held = origin ? this.heldProjectUris(id) : new Set<string>();
    const projectLocations = known.filter((uri) => !held.has(uri));

    if (projectLocations.length === 0) {
      this.dependencies.ui.showInformation(
        `${id} is held in the chosen projects, so it is left as it is.`,
      );
      return;
    }

    const note = heldLeftNote(
      id,
      this.projects
        .filter((project) => known.includes(project.uri) && held.has(project.uri))
        .map((project) => project.name),
    );

    if (note) {
      this.dependencies.ui.showInformation(note);
    }

    if (!parseVersion(version)) {
      this.dependencies.ui.showError(`${version} is not a valid NuGet version.`);
      return;
    }

    if (!(await this.acceptLicenses([{ id, version }]))) {
      return;
    }

    await this.runOperation(
      `Installing ${id} ${version}`,
      [{ id, kind: 'install', projectLocations, version }],
      'Apply',
      false,
    );
  }

  private async uninstall(id: string, projectUris: readonly string[]): Promise<void> {
    if (!this.assertCanWrite()) {
      return;
    }

    const projectLocations = this.knownProjectLocations(projectUris);

    if (!projectLocations) {
      return;
    }

    await this.runOperation(
      `Uninstall ${id} from ${pluralize(projectLocations.length, 'project')}`,
      [{ id, kind: 'uninstall', projectLocations }],
      'Uninstall',
      true,
    );
  }

  /**
   * Holds or releases a package in projects the host knows. Only the workspace's own storage
   * changes, so no trust is needed: a hold only ever narrows what a change may touch.
   */
  private async setHold(id: string, projectUris: readonly string[], held: boolean): Promise<void> {
    await this.holds.set({ held, id, projectUris });
    await this.postState();
  }

  /** The projects a package is held in, here or through a shared Directory.Packages.props. */
  private heldProjectUris(id: string): Set<string> {
    const entry = this.holds
      .marked()
      .find((candidate) => candidate.id.toLowerCase() === id.toLowerCase());

    return new Set(
      entry?.installs.filter((install) => install.held).map((install) => install.projectUri),
    );
  }

  private installedPackages(): InstalledPackage[] {
    return buildInstalledPackages(this.projects, this.lookups, this.includePrerelease);
  }

  /**
   * Projects whose versions come from one Directory.Packages.props change together when it is
   * edited, so a hold in one covers them all.
   */
  private get shareGroup(): ShareGroup {
    return projectShareGroup(this.projects, (project) => project.centralPackagesFile?.uri);
  }

  private async updatePackages(
    ids: readonly string[],
    projectUris: readonly string[],
  ): Promise<void> {
    if (!this.assertCanWrite()) {
      return;
    }

    const projectLocations = this.knownProjectLocations(projectUris);

    if (!projectLocations) {
      return;
    }

    const operations = planUpdateOperations({
      ids,
      packages: this.holds.changeable(),
      projectLocations,
    });

    if (operations.length === 0) {
      this.dependencies.ui.showInformation('No updates are available for the selected packages.');
      return;
    }

    if (
      !(await this.acceptLicenses(
        operations.flatMap((operation) => (operation.kind === 'install' ? [operation] : [])),
      ))
    ) {
      return;
    }

    const [first] = operations;
    const title =
      operations.length === 1 && first?.kind === 'install'
        ? `Updating ${first.id} to ${first.version}`
        : `Updating ${pluralize(new Set(operations.map((operation) => operation.id.toLowerCase())).size, 'package')}`;
    await this.runOperation(title, operations, 'Update', false);
  }

  /**
   * Mirrors Visual Studio: packages that require license acceptance are confirmed first. Accepted
   * terms are remembered, so the user is asked again only when a package's license changes.
   */
  private async acceptLicenses(requests: readonly LicenseRequest[]): Promise<boolean> {
    const checks = await checkLicenses(requests, (id) =>
      this.dependencies.feeds.getPackage(id, {}),
    );

    for (const check of checks) {
      if (check.kind === 'unknown') {
        this.output.appendLine(
          `Could not check the license for ${check.request.id} ${check.request.version}: ${check.reason}`,
        );
      }
    }

    const accepted = readAcceptedLicenses(this.dependencies.licenses.get(ACCEPTED_LICENSES_KEY));
    const prompt = licensePrompt(checks, accepted);

    if (!prompt) {
      return true;
    }

    if (!(await this.dependencies.ui.confirm(prompt.message, prompt.detail, prompt.confirmLabel))) {
      return false;
    }

    await this.dependencies.licenses.update(
      ACCEPTED_LICENSES_KEY,
      rememberLicenses(accepted, checks),
    );
    return true;
  }

  private async runOperation(
    title: string,
    operations: readonly PackageOperation[],
    confirmLabel: string,
    alwaysConfirm: boolean,
  ): Promise<void> {
    this.operationTitles.push(title);
    await this.postState();

    try {
      const outcome = await this.operations.execute({
        confirm: (plan) => this.confirmPlan(title, operations, plan, confirmLabel, alwaysConfirm),
        knownProjects: this.projects,
        operations,
        whileWriting: (steps, write) =>
          this.dependencies.ui.withProgress(title, write, offerCancel(steps)),
      });

      for (const skipped of outcome.plan.skipped) {
        this.output.appendLine(`${title}: skipped ${skipped}`);
      }

      if (outcome.status === 'applied') {
        this.output.appendLine(
          outcome.notRun === 0
            ? `${title}: ${outcome.plan.descriptions.join('; ')}`
            : `${title}: stopped. Written: ${outcome.written.map((change) => change.displayPath).join(', ')}.`,
        );
        showReport(
          this.dependencies.ui,
          reportApplied(title, outcome.plan, outcome.written, outcome.notRun),
        );
        await this.refresh('projects');
      } else if (outcome.status === 'nothingToDo') {
        this.dependencies.ui.showInformation(
          outcome.plan.skipped.length > 0
            ? `Nothing was changed. ${outcome.plan.skipped.join(' ')}`
            : 'The selected projects already use that version.',
        );
      }
    } catch (error) {
      this.output.appendLine(`${title} failed: ${toErrorMessage(error, 'Unknown error.')}`);
      this.dependencies.ui.showError(`${title} failed: ${toErrorMessage(error, 'Unknown error.')}`);
    } finally {
      this.operationTitles.splice(this.operationTitles.indexOf(title), 1);
      await this.postState();
    }
  }

  private confirmPlan(
    title: string,
    operations: readonly PackageOperation[],
    plan: OperationPlan,
    confirmLabel: string,
    alwaysConfirm: boolean,
  ): Promise<boolean> {
    if (
      !alwaysConfirm &&
      !needsConfirmation(operations, plan) &&
      plan.indirectlyAffectedProjects.length === 0 &&
      plan.skipped.length === 0
    ) {
      return Promise.resolve(true);
    }

    const detail = [
      ...plan.descriptions,
      ...(plan.indirectlyAffectedProjects.length > 0
        ? [
            '',
            `Shared version files also change these projects: ${namesInBrief(plan.indirectlyAffectedProjects)}.`,
          ]
        : []),
      ...(plan.skipped.length > 0 ? ['', 'Skipped:', ...plan.skipped] : []),
    ].join('\n');

    return this.dependencies.ui.confirm(`${title}?`, detail, confirmLabel);
  }

  private assertCanWrite(): boolean {
    if (!vscode.workspace.isTrusted) {
      this.dependencies.ui.showWarning(TRUST_REQUIRED);
      return false;
    }

    return true;
  }

  /** Accepts only projects from the latest discovery, never paths chosen by the webview. */
  private knownProjectLocations(projectUris: readonly string[]): string[] | undefined {
    return knownProjects(this.projects, projectUris, (message) =>
      this.dependencies.ui.showError(message),
    )?.map((project) => project.uri);
  }

  private installedVersionsById(): Map<string, string[]> {
    const versions = new Map<string, string[]>();

    for (const reference of this.projects.flatMap((project) => project.packages)) {
      const key = reference.id.toLowerCase();
      const existing = versions.get(key) ?? [];

      if (reference.version && !existing.includes(reference.version)) {
        existing.push(reference.version);
      }

      versions.set(key, existing);
    }

    return versions;
  }

  private registerIcons(sources: readonly (IconSource | undefined)[]): void {
    for (const source of sources) {
      if (source) {
        this.iconSources.set(source.key, source);
      }
    }
  }

  private async pushIcons(keys: readonly string[]): Promise<void> {
    const pending = [...new Set(keys)]
      .filter((key) => !this.sentIcons.has(key))
      .flatMap((key) => this.iconSources.get(key) ?? []);

    if (pending.length === 0 || !this.view || !this.webviewReady) {
      return;
    }

    pending.forEach((source) => this.sentIcons.add(source.key));
    const icons = await this.dependencies.icons.resolveMany(pending);

    if (Object.keys(icons).length > 0) {
      await this.post({ icons, type: 'icons' });
    }
  }

  private async openKnownFile(uri: string): Promise<void> {
    const known = new Set(
      this.projects.flatMap((project) => [
        project.uri,
        ...(project.centralPackagesFile ? [project.centralPackagesFile.uri] : []),
        ...project.packages.flatMap((reference) =>
          reference.versionFile ? [reference.versionFile.uri] : [],
        ),
      ]),
    );

    if (!known.has(uri)) {
      this.output.appendLine(
        'Ignored a request to open a file the package manager did not report.',
      );
      return;
    }

    await this.dependencies.ui.openFile(vscode.Uri.parse(uri));
  }

  private async openSourceConfig(workspaceFolderUri: string, name: string): Promise<void> {
    const declaredIn = this.findSource(workspaceFolderUri, name)?.declaredIn;

    if (!declaredIn) {
      this.dependencies.ui.showWarning(`The configuration file that declares ${name} is unknown.`);
      return;
    }

    await this.dependencies.ui.openFile(vscode.Uri.file(declaredIn));
  }

  private findSource(workspaceFolderUri: string, name: string): NugetSource | undefined {
    return this.sources.find(
      (source) => source.workspaceFolderUri === workspaceFolderUri && source.name === name,
    );
  }

  private async changeSourceState(
    workspaceFolderUri: string,
    name: string,
    enabled: boolean,
  ): Promise<void> {
    const workspaceFolder = this.getWorkspaceFolder(workspaceFolderUri);
    const source = this.findSource(workspaceFolderUri, name);

    if (!workspaceFolder || !source) {
      this.dependencies.ui.showError('The source is no longer available. Refresh and try again.');
      return;
    }

    if (!source.canToggle) {
      this.dependencies.ui.showWarning(
        source.actionBlockedReason ?? `${name} cannot be changed here.`,
      );
      return;
    }

    await this.runSourceAction(
      `${enabled ? 'Enabling' : 'Disabling'} ${name}`,
      () => this.dependencies.sourceActions.setEnabled(workspaceFolder, name, enabled),
      `${enabled ? 'Enabled' : 'Disabled'} ${name}.`,
    );
  }

  private async confirmAndRemoveSource(workspaceFolderUri: string, name: string): Promise<void> {
    const workspaceFolder = this.getWorkspaceFolder(workspaceFolderUri);
    const source = this.findSource(workspaceFolderUri, name);

    if (!workspaceFolder || !source) {
      this.dependencies.ui.showError('The source is no longer available. Refresh and try again.');
      return;
    }

    if (!source.canRemove) {
      this.dependencies.ui.showWarning(
        source.actionBlockedReason ?? `${name} cannot be removed here.`,
      );
      return;
    }

    const confirmed = await this.dependencies.ui.confirm(
      `Remove the NuGet source "${name}" from ${workspaceFolder.name}/NuGet.Config?`,
      source.shadowedDeclaration
        ? `${source.shadowedDeclaration} also declares "${name}", so that declaration will take effect instead.`
        : undefined,
      'Remove Source',
    );

    if (!confirmed) {
      return;
    }

    await this.runSourceAction(
      `Removing ${name}`,
      () => this.dependencies.sourceActions.remove(workspaceFolder, name),
      `Removed ${name} from ${workspaceFolder.name}/NuGet.Config.`,
    );
  }

  private getWorkspaceFolder(workspaceFolderUri: string): vscode.WorkspaceFolder | undefined {
    return localFolders(vscode.workspace.workspaceFolders).find(
      (folder) => folder.uri.toString() === workspaceFolderUri,
    );
  }

  private async pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
    // Only a folder on this disk: `NuGet.Config` is created at a folder's path.
    const folders = localFolders(vscode.workspace.workspaceFolders);

    if (folders.length === 1) {
      return folders[0];
    }

    if (folders.length === 0) {
      this.dependencies.ui.showError(
        'Open a filesystem-backed workspace folder before adding a source.',
      );
      return undefined;
    }

    const selection = await vscode.window.showQuickPick(
      folders.map((folder) => ({ description: folder.uri.fsPath, folder, label: folder.name })),
      { placeHolder: 'Choose the workspace NuGet.Config to update', title: 'Add NuGet Source' },
    );

    return selection?.folder;
  }

  private async runSourceAction(
    title: string,
    action: () => Promise<void>,
    successMessage: string,
  ): Promise<void> {
    if (!this.assertCanWrite()) {
      return;
    }

    this.operationTitles.push(title);
    await this.postState();

    try {
      await this.dependencies.ui.withProgress(title, action);
      this.dependencies.ui.showInformation(successMessage);
      await this.refresh('all');
    } catch (error) {
      this.output.appendLine(`${title} failed: ${toErrorMessage(error, 'Unknown error.')}`);
      this.dependencies.ui.showError(`${title} failed. See the output channel for details.`);
    } finally {
      this.operationTitles.splice(this.operationTitles.indexOf(title), 1);
      await this.postState();
    }
  }
}

function pluralize(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`;
}

function createMemoryState(): Pick<vscode.Memento, 'get' | 'update'> {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string, defaultValue?: T): T =>
      (values.has(key) ? values.get(key) : defaultValue) as T,
    update: (key: string, value: unknown) => {
      values.set(key, value);
      return Promise.resolve();
    },
  } as Pick<vscode.Memento, 'get' | 'update'>;
}

function validateRequiredInput(value: string): string | undefined {
  if (value.trim().length === 0) {
    return 'A value is required.';
  }

  if (/\r|\n/u.test(value)) {
    return 'Line breaks are not allowed.';
  }

  if (readsAsOption(value)) {
    return 'A hyphen at the start would be read as an option by dotnet.';
  }

  return undefined;
}

function validateSourceLocation(value: string): string | undefined {
  const requiredError = validateRequiredInput(value);

  if (requiredError) {
    return requiredError;
  }

  if (/^http:\/\//iu.test(value.trim())) {
    return 'Use HTTPS for remote package sources.';
  }

  if (/^https:\/\//iu.test(value.trim())) {
    let url: URL;

    try {
      url = new URL(value.trim());
    } catch {
      return 'Enter a valid HTTPS package source URL.';
    }

    if (url.username || url.password) {
      return 'Do not include credentials in the source URL; use a NuGet credential provider.';
    }
  }

  return undefined;
}
