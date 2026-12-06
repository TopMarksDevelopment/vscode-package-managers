import { homedir } from 'node:os';
import path from 'node:path';

import * as vscode from 'vscode';

import { createCoalescedPoster } from '../../../../src/family/extension/coalescedPoster';
import {
  NO_FILTERS_BUTTON,
  setFiltersButton,
} from '../../../../src/family/extension/filtersButton';
import { isAbortError, SerialQueue } from '../../../../src/family/extension/concurrency';
import type { HttpClient } from '../../../../src/family/extension/http';
import { offerCancel, showReport } from '../../../../src/family/extension/steppedRun';
import type { SteppedRun } from '../../../../src/family/extension/steppedRun';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import { vscodeUserInteraction } from '../../../../src/family/extension/userInteraction';
import {
  mountWebviewView,
  receiveWebviewMessage,
} from '../../../../src/family/extension/webviewView';
import { knownProjects } from '../../../../src/family/extension/knownProjects';
import {
  HoldStore,
  type ShareGroup,
  applyHold,
  projectShareGroup,
  watchHeldVersions,
} from '../../../../src/family/extension/holds';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { formatCount } from '../../../../src/family/text';
import type {
  ExtensionToWebviewMessage,
  InstallSection,
  PackageTab,
  WebviewToExtensionMessage,
} from '../shared/messages';
import { isWebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  PackageDetails,
  PackageManagerState,
  PackageVulnerability,
  ProjectSummary,
  RegistrySource,
  SearchResultItem,
} from '../shared/model';
import { folderOnDisk } from './localFiles';
import type { CommandRunner } from './commands';
import { workspaceCommandRunner } from './commands';
import { reportChanges, runChanges } from './changeRun';
import type { ChangeOutcome } from './changeRun';
import type { PackageLookup } from './installedPackages';
import type { PlannedChange } from './installPlan';
import { changeTitle, planConsolidation, planInstall, planUpdates } from './installPlan';
import { buildInstalledPackages } from './installedPackages';
import type { Environment } from './npmrc';
import { RegistryConfig } from './npmrc';
import { discoverProjects } from './projects';
import type { WorkspaceFiles } from './projects';
import { NotFoundError, notFoundMessage, NpmRegistry } from './registry';
import { loadRegistryConfig } from './registryConfig';
import {
  deleteRegistry,
  describeRegistrySources,
  registryIsDeclared,
  registryKey,
  saveRegistry,
  validateRegistryUrl,
  validateScope,
} from './registrySources';
import { baselineOf, compareVersionsDescending, isPrerelease, isRegistryRange } from './versions';
import { vscodeWorkspaceFiles } from './workspaceFiles';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksJavaScriptPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksJavaScriptPackageManager.packages';

const INCLUDE_PRERELEASE_KEY = 'includePrerelease';
const SEARCH_PAGE_SIZE = 20;
const AUDIT_BATCH_SIZE = 100;

const TRUST_REQUIRED_FOR_PACKAGES = 'Trust this workspace to change packages.';
const TRUST_REQUIRED_FOR_SOURCES = 'Trust this workspace to change its registries.';

export interface ProviderDependencies {
  readonly createRegistry: (config: RegistryConfig) => NpmRegistry;
  readonly defaultManager: () => string;
  readonly environment: () => Environment;
  readonly files: WorkspaceFiles;
  readonly run: CommandRunner;
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  readonly ui: UserInteraction;
  /** The location of the user-level `.npmrc`, if the platform has one. */
  readonly userNpmrc: () => string | undefined;
}

export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly dependencies: ProviderDependencies;
  private readonly holds: HoldStore;
  private readonly queue = new SerialQueue();
  private detailsController: AbortController | undefined;
  private latestRefresh: Promise<void> | undefined;
  private lookupController: AbortController | undefined;
  private lookupInProgress = false;
  private lookups = new Map<string, PackageLookup>();
  private operationTitles: string[] = [];
  private pendingTab: PackageTab | undefined;
  private projects: readonly ProjectSummary[] = [];
  private refreshGeneration = 0;
  private registry: NpmRegistry;
  private registrySignature = RegistryConfig.DEFAULT.signature;
  private registryTarget: string | undefined;
  private sources: readonly RegistrySource[] = [];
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
    dependencies: Partial<ProviderDependencies> & { readonly http: HttpClient },
  ) {
    this.dependencies = {
      createRegistry:
        dependencies.createRegistry ?? ((config) => new NpmRegistry(dependencies.http, config)),
      defaultManager: dependencies.defaultManager ?? (() => 'npm'),
      environment: dependencies.environment ?? (() => process.env),
      files: dependencies.files ?? vscodeWorkspaceFiles,
      run: dependencies.run ?? workspaceCommandRunner(vscode.workspace),
      state: dependencies.state ?? createMemoryState(),
      ui: dependencies.ui ?? vscodeUserInteraction,
      userNpmrc: dependencies.userNpmrc ?? defaultUserNpmrc,
    };
    this.holds = new HoldStore(this.dependencies.state, (name) => name);
    this.registry = this.dependencies.createRegistry(RegistryConfig.DEFAULT);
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
      title: 'Top Marks JavaScript Package Manager',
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

  /** Adds or replaces a registry in the workspace `.npmrc`, after asking what and where to. */
  public async promptToAddSource(): Promise<void> {
    const target = this.registryTarget;

    if (!vscode.workspace.isTrusted) {
      this.dependencies.ui.showWarning(TRUST_REQUIRED_FOR_SOURCES);
      return;
    }

    if (!target) {
      this.dependencies.ui.showWarning('Open a folder to add a registry to its .npmrc.');
      return;
    }

    const file = this.dependencies.files.displayPath(target);
    const scope = await vscode.window.showInputBox({
      ignoreFocusOut: true,
      prompt: 'Scope this registry serves, such as @corp. Leave empty for the default registry.',
      title: `Add npm registry to ${file}`,
      validateInput: validateScope,
    });

    if (scope === undefined) {
      return;
    }

    const url = await vscode.window.showInputBox({
      ignoreFocusOut: true,
      prompt: 'Registry URL',
      title: `Add npm registry to ${file}`,
      validateInput: validateRegistryUrl,
      value: 'https://',
    });

    if (!url) {
      return;
    }

    const key = registryKey(scope.trim() || undefined);
    const replacing = await registryIsDeclared(this.dependencies.files, target, key);

    if (
      replacing &&
      !(await this.dependencies.ui.confirm(
        `Replace the registry for ${scope.trim() || 'the default registry'}?`,
        `${file} already sets ${key}.`,
        'Replace',
      ))
    ) {
      return;
    }

    await this.changeSources(
      `Adding the registry to ${file}`,
      () => saveRegistry(this.dependencies.files, target, key, url.trim()),
      `Added ${url.trim()} to ${file}.`,
    );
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
   * Rediscovers projects, then checks the registry for every dependency. A newer refresh
   * supersedes an older one, whose results are discarded.
   */
  public refresh(options: { clearCaches?: boolean } = {}): Promise<void> {
    const run = this.load(options);
    this.latestRefresh = run;
    return run;
  }

  public whenLoaded(): Promise<void> {
    return this.latestRefresh ?? Promise.resolve();
  }

  public dispose(): void {
    this.statePoster.dispose();
    this.lookupController?.abort();
    this.searchController?.abort();
    this.detailsController?.abort();
  }

  private async load(options: { clearCaches?: boolean }): Promise<void> {
    const generation = ++this.refreshGeneration;
    this.lookupController?.abort();

    if (options.clearCaches) {
      this.lookups.clear();
    }

    await vscode.window.withProgress(
      { location: { viewId: PACKAGE_MANAGER_VIEW_ID } },
      async () => {
        if (options.clearCaches || this.status !== 'ready') {
          this.status = 'loading';
          await this.postState();
        }

        try {
          const discovery = await discoverProjects(
            this.dependencies.files,
            this.dependencies.defaultManager(),
          );

          if (generation !== this.refreshGeneration) {
            return;
          }

          const registryConfig = await loadRegistryConfig(
            this.dependencies.files,
            discovery.projects,
            {
              environment: this.dependencies.environment(),
              trusted: vscode.workspace.isTrusted,
              userConfig: this.dependencies.userNpmrc(),
            },
          );

          if (generation !== this.refreshGeneration) {
            return;
          }

          // New settings invalidate what was fetched under the old ones; a manual refresh always
          // starts fresh so a package published since is seen.
          if (options.clearCaches || registryConfig.config.signature !== this.registrySignature) {
            this.registry = this.dependencies.createRegistry(registryConfig.config);
            this.registrySignature = registryConfig.config.signature;
            this.lookups.clear();
          }

          this.projects = discovery.projects;
          this.sources = describeRegistrySources(registryConfig);
          this.registryTarget = registryConfig.target;
          this.warnings = [...discovery.warnings, ...registryConfig.warnings];
          this.status = 'ready';
          this.pruneLookups();
          await this.postState();
          await this.lookUpPackages(generation);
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

  private pruneLookups(): void {
    const names = new Set(
      this.projects.flatMap((project) => project.packages.map((entry) => entry.name)),
    );

    for (const name of this.lookups.keys()) {
      if (!names.has(name)) {
        this.lookups.delete(name);
      }
    }
  }

  private async lookUpPackages(generation: number): Promise<void> {
    this.lookupController?.abort();
    const controller = new AbortController();
    this.lookupController = controller;
    const registry = this.registry;
    const registryNames = new Set(
      this.projects.flatMap((project) =>
        project.packages.filter((entry) => isRegistryRange(entry.range)).map((entry) => entry.name),
      ),
    );
    const pending = [...registryNames].filter((name) => this.lookups.get(name)?.status !== 'found');

    if (pending.length === 0 && registryNames.size === 0) {
      return;
    }

    this.lookupInProgress = true;
    await this.postState();

    try {
      await Promise.all(
        pending.map(async (name) => {
          const lookup = await lookUp(registry, name, controller.signal);

          if (generation === this.refreshGeneration && lookup) {
            this.lookups.set(name, lookup);
            this.statePoster.schedule();
          }
        }),
      );
      controller.signal.throwIfAborted();
      await this.auditPackages(registry, controller.signal, generation);
    } catch (error) {
      if (!isAbortError(error)) {
        this.output.appendLine(`Registry lookups failed: ${toErrorMessage(error)}`);
      }
    } finally {
      if (generation === this.refreshGeneration) {
        this.lookupInProgress = false;
        await this.postState();
      }
    }
  }

  private async auditPackages(
    registry: NpmRegistry,
    signal: AbortSignal,
    generation: number,
  ): Promise<void> {
    const versionsByName = new Map<string, Set<string>>();

    for (const project of this.projects) {
      for (const entry of project.packages) {
        const baseline = baselineOf(entry.range, entry.resolved);

        if (baseline && this.lookups.has(entry.name)) {
          const versions = versionsByName.get(entry.name) ?? new Set<string>();
          versions.add(baseline.version);
          versionsByName.set(entry.name, versions);
        }
      }
    }

    // Each registry has its own advisory service, so names are audited one registry at a time.
    const namesByRegistry = new Map<string, string[]>();

    for (const name of versionsByName.keys()) {
      const url = registry.registryFor(name);
      namesByRegistry.set(url, [...(namesByRegistry.get(url) ?? []), name]);
    }

    const batches = [...namesByRegistry.values()].flatMap((names) =>
      Array.from({ length: Math.ceil(names.length / AUDIT_BATCH_SIZE) }, (_, index) =>
        names.slice(index * AUDIT_BATCH_SIZE, (index + 1) * AUDIT_BATCH_SIZE),
      ),
    );

    for (const batch of batches) {
      try {
        const audited = await registry.audit(
          new Map(batch.map((name) => [name, [...(versionsByName.get(name) ?? [])]])),
          signal,
        );

        if (generation === this.refreshGeneration) {
          for (const [name, advisories] of audited) {
            const lookup = this.lookups.get(name);

            if (lookup) {
              this.lookups.set(name, { ...lookup, advisories });
            }
          }
        }
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }

        for (const name of batch) {
          const lookup = this.lookups.get(name);

          if (lookup && generation === this.refreshGeneration) {
            this.lookups.set(name, { ...lookup, auditError: toErrorMessage(error) });
          }
        }
      }
    }
  }

  private async handleMessage(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.type) {
      case 'addSource':
        return this.promptToAddSource();
      case 'removeSource':
        return this.confirmAndRemoveSource(message.key);
      case 'consolidatePackages':
        return this.consolidate(message.ids, message.projectUris);
      case 'installPackage':
        return this.install(message.id, message.version, message.projectUris, message.kind);
      case 'loadPackageDetails':
        return this.loadDetails(message.requestId, message.id, message.version);
      case 'openFile':
        return this.openKnownFile(message.uri);
      case 'openSettings':
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          '@ext:TopMarksDevelopment.top-marks-javascript-package-manager',
        );
        return;
      case 'filtersState':
        return setFiltersButton(FILTERS_CONTEXT, message);
      case 'ready':
        this.webviewReady = true;
        await this.postState();
        return this.postPendingTab();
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
        return this.update(message.ids, message.projectUris);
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

  /** Each package.json is changed by its own command, so a hold covers only its own project. */
  /** Workspace members share one lockfile, so a hold in one holds the package in each. */
  private get shareGroup(): ShareGroup {
    return projectShareGroup(this.projects, (project) => project.lockDirectory);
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
    return buildInstalledPackages(this.projects, this.lookups, this.includePrerelease);
  }

  private currentState(): PackageManagerState {
    const operation = this.operationTitles.at(-1);
    return {
      includePrerelease: this.includePrerelease,
      lookupInProgress: this.lookupInProgress,
      packages: this.holds.mark(this.installedPackages(), this.shareGroup),
      projects: this.projects,
      sources: this.sources,
      status: this.status,
      ...(this.registryTarget
        ? { sourceTarget: this.dependencies.files.displayPath(this.registryTarget) }
        : {}),
      trusted: vscode.workspace.isTrusted,
      warnings:
        this.status === 'error'
          ? ['Package information could not be loaded. See the output channel for details.']
          : this.warnings,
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

  private async search(requestId: number, query: string, skip: number): Promise<void> {
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
    const text = query.trim();

    if (!text) {
      await this.post({
        append: skip > 0,
        errors: [],
        hasMore: false,
        requestId,
        results: [],
        type: 'searchResults',
      });
      return;
    }

    try {
      const page = await this.registry.search(text, skip, SEARCH_PAGE_SIZE, controller.signal);
      const installed = new Map(this.installedPackages().map((entry) => [entry.id, entry]));
      const results = page.hits.map((hit): SearchResultItem => {
        const installedPackage = installed.get(hit.id);
        return {
          id: hit.id,
          installedProjects: [
            ...new Set(installedPackage?.installs.map((install) => install.projectName) ?? []),
          ],
          installedRanges: installedPackage?.ranges ?? [],
          version: hit.version,
          ...(hit.date ? { date: hit.date } : {}),
          ...(hit.description ? { description: hit.description } : {}),
          ...(hit.publisher ? { publisher: hit.publisher } : {}),
          ...(installedPackage?.updateVersion
            ? { updateVersion: installedPackage.updateVersion }
            : {}),
        };
      });

      await this.post({
        append: skip > 0,
        errors: [],
        hasMore: skip + page.hits.length < page.total,
        requestId,
        results,
        type: 'searchResults',
      });
    } catch (error) {
      if (!isAbortError(error)) {
        await this.post({
          append: skip > 0,
          errors: [toErrorMessage(error)],
          hasMore: false,
          requestId,
          results: [],
          type: 'searchResults',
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

    try {
      const packument = await this.registry.packument(id, controller.signal);
      const tagsByVersion = new Map<string, string[]>();

      for (const [tag, tagged] of Object.entries(packument.distTags)) {
        tagsByVersion.set(tagged, [...(tagsByVersion.get(tagged) ?? []), tag]);
      }

      const versions = packument.versions
        .map((entry) => ({
          deprecated: entry.deprecated,
          prerelease: isPrerelease(entry.version),
          tags: tagsByVersion.get(entry.version) ?? [],
          version: entry.version,
        }))
        .sort((left, right) => compareVersionsDescending(left.version, right.version));
      const target = version ?? packument.distTags.latest ?? versions[0]?.version;
      const manifest = target
        ? await this.registry.manifest(id, target, controller.signal)
        : undefined;
      const vulnerabilities = manifest
        ? await this.vulnerabilitiesFor(id, manifest.version, controller.signal)
        : [];
      const details: PackageDetails = {
        id,
        versions,
        ...(manifest
          ? {
              selected: {
                dependencies: manifest.dependencies,
                keywords: manifest.keywords,
                maintainers: manifest.maintainers,
                version: manifest.version,
                vulnerabilities,
                ...(manifest.deprecated ? { deprecated: manifest.deprecated } : {}),
                ...(manifest.description ? { description: manifest.description } : {}),
                ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
                ...(manifest.license ? { license: manifest.license } : {}),
              },
            }
          : {}),
      };
      await this.post({ details, requestId, type: 'packageDetails' });
    } catch (error) {
      if (!isAbortError(error)) {
        await this.post({
          error:
            error instanceof NotFoundError
              ? notFoundMessage(this.registry.registryFor(id))
              : toErrorMessage(error),
          requestId,
          type: 'packageDetails',
        });
      }
    }
  }

  private async vulnerabilitiesFor(
    id: string,
    version: string,
    signal: AbortSignal,
  ): Promise<readonly PackageVulnerability[]> {
    try {
      const audited = await this.registry.audit(new Map([[id, [version]]]), signal);
      return audited.get(id)?.get(version) ?? [];
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }

      // Details are still useful without advisories; the failure is recorded, not shown as safe.
      this.output.appendLine(
        `Advisory check for ${id}@${version} failed: ${toErrorMessage(error)}`,
      );
      return [];
    }
  }

  private async install(
    id: string,
    version: string,
    projectUris: readonly string[],
    kind?: InstallSection,
  ): Promise<void> {
    const projects = this.changeableProjects(projectUris);

    if (!projects) {
      return;
    }

    const { plan, skipped } = planInstall({
      id,
      projects,
      version,
      ...(kind ? { kind } : {}),
    });

    for (const { project, reason } of skipped) {
      this.dependencies.ui.showWarning(`${project.name}: ${reason}`);
    }

    await this.apply(`Installing ${id}@${version}`, plan);
  }

  private async uninstall(id: string, projectUris: readonly string[]): Promise<void> {
    const projects = this.changeableProjects(projectUris);

    if (!projects) {
      return;
    }

    const where = projects.map((project) => project.name).join(', ');
    const confirmed = await this.dependencies.ui.confirm(
      `Remove ${id} from ${formatCount(projects.length, 'project')}?`,
      `The package manager will remove it from ${where}.`,
      'Remove',
    );

    if (confirmed) {
      await this.apply(
        `Removing ${id}`,
        projects.map((project) => ({ change: { name: id, type: 'remove' }, project })),
      );
    }
  }

  private async update(ids: readonly string[], projectUris: readonly string[]): Promise<void> {
    const projects = this.changeableProjects(projectUris);

    if (!projects) {
      return;
    }

    const plan = planUpdates({ ids, packages: this.changeablePackages(), projects });

    if (plan.length === 0) {
      this.dependencies.ui.showInformation(
        'No updates are available for the selected packages in the selected projects.',
      );
      return;
    }

    await this.apply(changeTitle('Updating', plan), plan);
  }

  private async consolidate(ids: readonly string[], projectUris: readonly string[]): Promise<void> {
    const projects = this.changeableProjects(projectUris);

    if (!projects) {
      return;
    }

    const plan = planConsolidation({ ids, packages: this.changeablePackages(), projects });

    if (plan.length === 0) {
      this.dependencies.ui.showInformation(
        'Nothing in the selected projects can be moved to the consolidated version.',
      );
      return;
    }

    await this.apply(changeTitle('Consolidating', plan), plan);
  }

  /**
   * The projects a change from the webview may touch. Trust is checked first, so an untrusted
   * workspace hears that rather than anything about its projects; then every URI must be one the
   * latest discovery found, or nothing runs.
   */
  private changeableProjects(projectUris: readonly string[]): ProjectSummary[] | undefined {
    if (!vscode.workspace.isTrusted) {
      this.dependencies.ui.showWarning(TRUST_REQUIRED_FOR_PACKAGES);
      return undefined;
    }

    return knownProjects(this.projects, projectUris, (message) =>
      this.dependencies.ui.showError(message),
    );
  }

  private async confirmAndRemoveSource(key: string): Promise<void> {
    const target = this.registryTarget;
    const source = this.sources.find((candidate) => candidate.key === key);

    if (!vscode.workspace.isTrusted) {
      this.dependencies.ui.showWarning(TRUST_REQUIRED_FOR_SOURCES);
      return;
    }

    if (!target || !source?.origin.editable) {
      return;
    }

    const file = this.dependencies.files.displayPath(target);
    const confirmed = await this.dependencies.ui.confirm(
      `Remove the registry for ${source.scope ?? 'the default registry'}?`,
      `${key} is deleted from ${file}. Credentials written for its host stay in the file.`,
      'Remove',
    );

    if (confirmed) {
      await this.changeSources(
        `Removing the registry from ${file}`,
        () => deleteRegistry(this.dependencies.files, target, key),
        `Removed ${key} from ${file}.`,
      );
    }
  }

  /** Runs an edit to the `.npmrc`, then refreshes: new settings make a new registry client. */
  private async changeSources(
    title: string,
    change: () => Promise<unknown>,
    success: string,
  ): Promise<void> {
    if (this.operationTitles.length > 0) {
      this.dependencies.ui.showWarning('Wait for the current package change to finish.');
      return;
    }

    this.operationTitles.push(title);
    await this.postState();

    try {
      await change();
      this.dependencies.ui.showInformation(success);
    } catch (error) {
      this.dependencies.ui.showError(toErrorMessage(error));
    } finally {
      this.operationTitles.pop();
    }

    await this.refresh();
  }

  /**
   * Runs each change through the project's own package manager, one at a time so two commands never
   * rewrite the same lockfile at once, then refreshes whatever the commands actually changed.
   */
  private async apply(title: string, plan: readonly PlannedChange[]): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      this.dependencies.ui.showWarning(TRUST_REQUIRED_FOR_PACKAGES);
      return;
    }

    if (this.operationTitles.length > 0) {
      this.dependencies.ui.showWarning('Wait for the current package change to finish.');
      return;
    }

    const runnable = plan.filter(({ project }) => !project.writeBlockedReason);
    const blocked = plan.filter(({ project }) => project.writeBlockedReason);

    for (const { project } of blocked) {
      this.dependencies.ui.showWarning(`${project.name}: ${project.writeBlockedReason ?? ''}`);
    }

    if (runnable.length === 0) {
      return;
    }

    const heldMoved = this.watchHolds();
    this.operationTitles.push(title);
    await this.postState();
    let run: SteppedRun<ChangeOutcome>;

    try {
      run = await this.dependencies.ui.withProgress(
        title,
        (cancelled) =>
          this.queue.run(() =>
            runChanges(runnable, {
              cancelled,
              directoryOf: (project) =>
                folderOnDisk(vscode.Uri.joinPath(vscode.Uri.parse(project.uri), '..')),
              log: (text) => this.output.appendLine(text),
              run: this.dependencies.run,
            }),
          ),
        offerCancel(runnable.length),
      );
    } finally {
      this.operationTitles.pop();
    }

    showReport(this.dependencies.ui, reportChanges(title, run.results, run.notRun));

    await this.refresh();
    this.warnIfMoved(heldMoved);
  }

  private async openKnownFile(uri: string): Promise<void> {
    if (
      this.projects.some((project) => project.uri === uri) ||
      this.sources.some((source) => source.origin.uri === uri)
    ) {
      await this.dependencies.ui.openFile(vscode.Uri.parse(uri));
    }
  }
}

async function lookUp(
  registry: NpmRegistry,
  name: string,
  signal: AbortSignal,
): Promise<PackageLookup | undefined> {
  try {
    const [packument, latest] = await Promise.all([
      registry.packument(name, signal),
      registry.latestManifest(name, signal).catch((error: unknown) => {
        if (isAbortError(error)) {
          throw error;
        }

        return undefined;
      }),
    ]);
    return {
      status: 'found',
      versions: packument.versions,
      ...(packument.distTags.latest ? { latest: packument.distTags.latest } : {}),
      ...(latest?.description ? { description: latest.description } : {}),
      ...(latest?.deprecated ? { deprecated: latest.deprecated } : {}),
    };
  } catch (error) {
    if (isAbortError(error)) {
      return undefined;
    }

    return error instanceof NotFoundError
      ? { message: notFoundMessage(registry.registryFor(name)), status: 'notFound', versions: [] }
      : { message: toErrorMessage(error), status: 'failed', versions: [] };
  }
}

function defaultUserNpmrc(): string | undefined {
  const configured = process.env.NPM_CONFIG_USERCONFIG ?? process.env.npm_config_userconfig;

  try {
    return vscode.Uri.file(configured ?? path.join(homedir(), '.npmrc')).toString();
  } catch {
    return undefined;
  }
}

function createMemoryState(): Pick<vscode.Memento, 'get' | 'update'> {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string, fallback?: T) => (values.has(key) ? (values.get(key) as T) : fallback),
    update: (key: string, value: unknown) => {
      values.set(key, value);
      return Promise.resolve();
    },
  } as Pick<vscode.Memento, 'get' | 'update'>;
}
