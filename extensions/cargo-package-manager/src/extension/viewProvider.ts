import { homedir } from 'node:os';
import path from 'node:path';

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
  RegistrySource,
  SearchResultItem,
} from '../shared/model';
import { formatCount } from '../../../../src/family/text';
import type { CargoLocator, CargoStatus } from './cargoExecutable';
import { workspaceCargoRunner } from './cargoRunner';
import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from './changePlan';
import type { Plan } from './changePlan';
import { reportRun, runPlan } from './changeRun';
import { userCargoHome } from './cargoHome';
import { CargoConfiguration } from './config';
import type { ConfigFileReader } from './config';
import { describeCrate } from './crateDetails';
import type { CratesIo } from './cratesIo';
import { NotFoundError } from './cratesIo';
import { findWorkspaceDependencyLine } from './dependencyLine';
import { lookupKey } from './lookupKey';
import { readTextIfPresent } from '../../../../src/family/extension/fileText';
import { MAX_MANIFEST_CHARACTERS } from './manifest';
import { buildInstalledPackages } from './installedPackages';
import type { CrateLookup } from './installedPackages';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import type { Osv, OsvQuery } from './osv';
import {
  auditCrates,
  checkCrates,
  planAudits,
  planLookups,
  pruneLookups,
  releasesOf,
} from './packageChecks';
import { discoverProjects } from './projects';
import type { Discovery, WorkspaceFiles } from './projects';
import { RegistryAccess } from './registryAccess';
import type { CreateRegistryIndex } from './registryAccess';
import {
  addRefusal,
  addRegistry,
  legacyConfigExists,
  registryIndexValue,
  removeRefusal,
  removeRegistry,
  withRemoval,
} from './registryEdits';
import { buildSources } from './sources';
import { readAuditIgnores } from './auditIgnore';
import { samePath } from '../../../../src/family/extension/fileWrites';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';
import { isWorkspaceRoot } from '../shared/roots';
import { vscodeWorkspaceFiles } from './workspaceFiles';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksCargoPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksCargoPackageManager.packages';

const INCLUDE_PRERELEASE_KEY = 'includePrerelease';
const SEARCH_PAGE_SIZE = 20;

export interface ProviderDependencies {
  /**
   * `$CARGO_HOME` when it is absolute and outside every workspace folder, else `~/.cargo`
   * (`userCargoHome`).
   */
  readonly cargoHome: () => Promise<string | undefined>;
  readonly cargo: CargoLocator;
  readonly configFiles: ConfigFileReader;
  readonly createCratesIo: () => CratesIo;
  readonly createOsv: () => Osv;
  /** The index of a registry other than crates.io, at an address only the host holds. */
  readonly createRegistryIndex: CreateRegistryIndex;
  readonly environment: () => NodeJS.ProcessEnv;
  readonly files: WorkspaceFiles;
  readonly run: CommandRunner;
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  readonly ui: UserInteraction;
}

/**
 * The Cargo view: it reads manifests, lockfiles and Cargo's configuration, asks crates.io and OSV
 * about the crates, and, for a click in a trusted workspace, runs Cargo to change dependencies.
 */
export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private cargoProbe = 0;
  private cargoStatus: CargoStatus | undefined;
  private cratesIo: CratesIo;
  private osv: Osv;
  private readonly audits = new Map<string, AuditResult>();
  private readonly registries: RegistryAccess;
  private readonly dependencies: ProviderDependencies;
  private readonly holds: HoldStore;
  private detailsController: AbortController | undefined;
  private latestRefresh: Promise<void> | undefined;
  private lookupController: AbortController | undefined;
  private lookupInProgress = false;
  private readonly lookups = new Map<string, CrateLookup>();
  private operationTitles: string[] = [];
  private pendingTab: PackageTab | undefined;
  private projects: readonly ProjectSummary[] = [];
  private readonly queue = new SerialQueue();
  private refreshGeneration = 0;
  private searchController: AbortController | undefined;
  private configFiles = new Set<string>();
  /** What each workspace root's `audit.toml` files ignore, by the root manifest's address. */
  private auditIgnores = new Map<string, ReadonlyMap<string, string>>();
  private sources: readonly RegistrySource[] = [];
  private userConfigFile: string | undefined;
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
      readonly cargo: CargoLocator;
      readonly createCratesIo: () => CratesIo;
      readonly createOsv: () => Osv;
      readonly createRegistryIndex?: CreateRegistryIndex;
      readonly state: Pick<vscode.Memento, 'get' | 'update'>;
    },
  ) {
    this.dependencies = {
      cargoHome: () =>
        userCargoHome(
          process.env.CARGO_HOME,
          homedir() ? path.join(homedir(), '.cargo') : undefined,
          localFolderPaths(vscode.workspace.workspaceFolders),
        ),
      configFiles: { readText: readTextIfPresent },
      createRegistryIndex: () => {
        throw new Error('No registry client was given.');
      },
      environment: () => process.env,
      files: vscodeWorkspaceFiles,
      run: workspaceCargoRunner(vscode.workspace),
      ui: vscodeUserInteraction,
      ...dependencies,
    };
    // crates.io treats a name's case, and - against _, as the same crate.
    this.holds = new HoldStore(this.dependencies.state, (name) =>
      name.toLowerCase().replaceAll('_', '-'),
    );
    this.cratesIo = this.dependencies.createCratesIo();
    this.osv = this.dependencies.createOsv();
    this.registries = new RegistryAccess(
      () => this.cratesIo,
      this.dependencies.createRegistryIndex,
    );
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
      title: 'Top Marks Cargo Package Manager',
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
   * Rediscovers projects, then asks crates.io about every crate with a locked version. A newer
   * refresh supersedes an older one, whose results are discarded. A manual refresh (`clearCaches`)
   * forgets what crates.io said, so the next lookup asks again and an unchanged index file is
   * revalidated rather than trusted.
   */
  public refresh(options: { clearCaches?: boolean } = {}): Promise<void> {
    const run = this.load(options);
    this.latestRefresh = run;
    return run;
  }

  /** The setting that names Cargo changed: ask for its version again, with no reload. */
  public cargoPathChanged(): void {
    this.dependencies.cargo.clear();
    this.cargoStatus = undefined;
    this.cargoProbe += 1;
    this.findCargo();
    this.statePoster.schedule();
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
      this.cratesIo.expire();
      this.registries.expire();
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
          const discovery = await this.discover();

          if (generation !== this.refreshGeneration) {
            return;
          }

          this.projects = discovery.projects;
          this.sources = discovery.sources;
          this.warnings = discovery.warnings;
          this.status = 'ready';
          this.findCargo();
          pruneLookups(this.projects, this.lookups);
          const names = planLookups(this.projects, this.lookups);
          const queries = planAudits(this.projects, this.audits, vscode.workspace.isTrusted);
          // Set before the post, so no list says "up to date" about crates not yet asked about.
          this.lookupInProgress = names.length > 0 || queries.length > 0;
          await this.postState();
          await this.lookUpCrates(generation, names, queries);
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

  /** Reads the workspace as it is on disk now, the way a refresh and the read-back of a change do. */
  private async discover(): Promise<Discovery & { readonly sources: readonly RegistrySource[] }> {
    const { files } = this.dependencies;
    const cargoHome = await this.dependencies.cargoHome();
    const configuration = new CargoConfiguration({
      cargoHome,
      files: this.dependencies.configFiles,
      relative: (location) => vscode.workspace.asRelativePath(location, false),
      trusted: vscode.workspace.isTrusted,
    });

    const discovery = await discoverProjects(files, configuration);

    const facts = await configuration.sources(
      discovery.projects.map((project) => path.dirname(vscode.Uri.parse(project.uri).fsPath)),
    );
    const toUri = (location: string): string => vscode.Uri.file(location).toString();
    const sources = withRemoval(
      buildSources(facts, discovery.projects, toUri, {
        environment: this.dependencies.environment(),
      }),
    );

    await this.registries.update(
      configuration,
      discovery.projects,
      this.dependencies.environment(),
      (project) => path.dirname(vscode.Uri.parse(project.uri).fsPath),
    );

    // The only config files a message may ask to have opened are the ones just listed.
    this.configFiles = new Set(sources.flatMap((row) => (row.file ? [row.file.uri] : [])));
    this.userConfigFile = [...facts.registries, ...facts.sources].find(
      (entry) => entry.user,
    )?.location;

    const ignoreWarnings: string[] = [];
    const auditIgnores = new Map<string, ReadonlyMap<string, string>>();

    for (const root of discovery.projects.filter(isWorkspaceRoot)) {
      const found = await readAuditIgnores(
        {
          cargoHome,
          files: this.dependencies.configFiles,
          relative: (location) => vscode.workspace.asRelativePath(location, false),
          trusted: vscode.workspace.isTrusted,
          workspaceFolders: localFolderPaths(vscode.workspace.workspaceFolders),
        },
        path.dirname(vscode.Uri.parse(root.uri).fsPath),
      );

      auditIgnores.set(root.uri, found.ignored);
      ignoreWarnings.push(...found.warnings.filter((warning) => !ignoreWarnings.includes(warning)));
    }

    this.auditIgnores = auditIgnores;

    return { ...discovery, sources, warnings: [...discovery.warnings, ...ignoreWarnings] };
  }

  private async handleMessage(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.type) {
      case 'addRegistry':
        return this.addRegistry(message.name, message.index, message.rootUri);
      case 'removeRegistry':
        return this.removeRegistry(message.key);
      case 'consolidatePackages':
        return this.consolidate(message.ids, message.projectUris);
      case 'createLockfile':
        return this.createLockfile(message.projectUris);
      case 'openUserConfig':
        return this.openUserConfig();
      case 'installPackage':
        return this.install(message.id, message.version, message.projectUris, message.kind);
      case 'uninstallPackage':
        return this.uninstall(message.id, message.projectUris);
      case 'updatePackages':
        return this.update(message.ids, message.projectUris, message.lockOnly);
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
        return this.search(message.requestId, message.query, message.skip);
      case 'setHold':
        return this.setHold(message.id, message.projectUris, message.held);
      case 'setIncludePrerelease':
        await this.dependencies.state.update(INCLUDE_PRERELEASE_KEY, message.includePrerelease);
        return this.postState();
    }
  }

  /**
   * Holds or releases a crate in projects the host knows. Only the workspace's own storage changes,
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

  /** Members of a workspace share its Cargo.lock and [workspace.dependencies], so a hold covers them all. */
  private get shareGroup(): ShareGroup {
    return workspaceShareGroup(this.projects);
  }

  /** The crates a change may plan from: held installs are left out (see `holds.ts`). */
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
    return buildInstalledPackages(
      this.projects,
      this.lookups,
      this.audits,
      this.includePrerelease,
      (project) => this.auditIgnores.get(project.workspace?.uri ?? project.uri),
      vscode.workspace.isTrusted,
    );
  }

  private currentState(): PackageManagerState {
    const operation = this.operationTitles.at(-1);
    const blocked = this.changesBlockedReason();

    return {
      includePrerelease: this.includePrerelease,
      lookupInProgress: this.lookupInProgress,
      packages: this.holds.mark(this.installedPackages(), this.shareGroup),
      projects: this.projects,
      sources: this.sources,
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
   * separately. While Cargo is still being looked for nothing is blocked: a change waits for it.
   */
  private changesBlockedReason(): string | undefined {
    return vscode.workspace.isTrusted && this.cargoStatus?.available === false
      ? this.cargoStatus.reason
      : undefined;
  }

  /** Cargo is not run, even for `--version`, until the workspace is trusted. */
  private findCargo(): void {
    if (!vscode.workspace.isTrusted || this.cargoStatus) {
      return;
    }

    const probe = this.cargoProbe;

    void this.dependencies.cargo.status().then((status) => {
      if (probe === this.cargoProbe) {
        this.cargoStatus = status;
        this.statePoster.schedule();
      }
    });
  }

  private async install(
    id: string,
    version: string,
    projectUris: readonly string[],
    kind?: 'build' | 'development',
  ): Promise<void> {
    const executable = await this.changeGate();

    if (executable) {
      await this.apply(
        `Installing ${id} ${version}`,
        planInstall({
          id,
          packages: this.installedPackages(),
          projects: this.projects,
          projectUris,
          version,
          ...(kind ? { kind } : {}),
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
          : `Consolidating ${formatCount(ids.length, 'crate')}`,
        planConsolidate({
          ids,
          packages: this.changeablePackages(),
          projects: this.projects,
          projectUris,
        }),
        executable,
      );
    }
  }

  /**
   * Creates `Cargo.lock` where a project has none. It plans from a fresh read of the workspace, not
   * from what was last shown, because `cargo generate-lockfile` over a lock that exists would move
   * every locked version.
   */
  private async createLockfile(projectUris: readonly string[]): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const projects = (await this.discover()).projects;
    const plan = planCreateLock({ projects, projectUris });
    const names = plan.steps.map((step) => step.project.name).join(', ');

    await this.apply(`Creating Cargo.lock${names ? ` in ${names}` : ''}`, plan, executable);
  }

  private async uninstall(id: string, projectUris: readonly string[]): Promise<void> {
    const executable = await this.changeGate();

    if (!executable) {
      return;
    }

    const plan = planUninstall({
      id,
      packages: this.installedPackages(),
      projects: this.projects,
      projectUris,
    });
    const where = plan.steps.map((step) => step.project.name).join(', ');

    if (
      plan.steps.length > 0 &&
      !(await this.dependencies.ui.confirm(
        `Remove ${id} from ${formatCount(plan.steps.length, 'project')}?`,
        `Cargo will remove it from ${where}. If no other member of the workspace uses it any more, Cargo also removes it from [workspace.dependencies].`,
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
          : `Updating ${formatCount(ids.length, 'crate')}`,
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

  /**
   * Adds a registry to `.cargo/config.toml` in the folder of a workspace root (or lone package) the
   * host listed. Nothing is run: no Cargo command does this, so the manager's own editor does
   * (`registryEdits.ts`). The address typed is used for the file only: it is never repeated in a
   * message, a log line or the view, which shows its host once the configuration is read again.
   */
  private async addRegistry(name: string, address: string, rootUri: string): Promise<void> {
    const { ui } = this.dependencies;

    if (!this.editGate()) {
      return;
    }

    const index = registryIndexValue(address);

    if ('reason' in index) {
      ui.showWarning(index.reason);
      return;
    }

    const fresh = await this.discover();
    const root = fresh.projects.find(
      (project) => project.uri === rootUri && isWorkspaceRoot(project),
    );

    if (!root) {
      ui.showWarning('That project is not listed any more. Refresh and try again.');
      return;
    }

    const folder = vscode.Uri.joinPath(vscode.Uri.parse(root.uri), '..').fsPath;
    const refusal = addRefusal({
      environment: this.dependencies.environment(),
      legacyConfig: await legacyConfigExists(folder),
      name,
      sources: fresh.sources,
    });

    if (refusal) {
      ui.showWarning(refusal);
      return;
    }

    const where = vscode.workspace.asRelativePath(
      path.join(folder, '.cargo', 'config.toml'),
      false,
    );

    // The webview is not trusted to say what is written, so the user sees it from the host first.
    if (
      !(await this.dependencies.ui.confirm(
        `Add the registry ${name}?`,
        `[registries.${name}] is written to ${where}, with a sparse index on ${new URL(index.value.slice('sparse+'.length)).host}. Cargo then reads it for every project under that folder.`,
        'Add',
      ))
    ) {
      return;
    }

    await this.editConfiguration(
      `Adding the registry ${name}`,
      `Added the registry ${name} to ${where}.`,
      () => addRegistry({ ...this.writeOptions(), folder, name, value: index.value }),
    );
  }

  /** Removes a registry a workspace file declares, by the row the host listed, once confirmed. */
  private async removeRegistry(key: string): Promise<void> {
    const { ui } = this.dependencies;

    if (!this.editGate()) {
      return;
    }

    const fresh = await this.discover();
    const row = fresh.sources.find((source) => source.key === key);

    if (!row) {
      ui.showWarning('That registry is not listed any more. Refresh and try again.');
      return;
    }

    const refusal = removeRefusal(row, fresh.sources);

    if (refusal || !row.file) {
      ui.showWarning(refusal ?? 'That registry cannot be removed here.');
      return;
    }

    const location = vscode.Uri.parse(row.file.uri).fsPath;

    if (
      !(await ui.confirm(
        `Remove the registry ${row.name}?`,
        `Its table is removed from ${row.origin}; comments and everything else in the file stay as they are.`,
        'Remove',
      ))
    ) {
      return;
    }

    await this.editConfiguration(
      `Removing the registry ${row.name}`,
      `Removed the registry ${row.name} from ${row.origin}.`,
      () => removeRegistry({ ...this.writeOptions(), location, name: row.name }),
    );
  }

  /** A configuration edit needs a trusted workspace and no change running, but not Cargo. */
  private editGate(): boolean {
    const { ui } = this.dependencies;

    if (!vscode.workspace.isTrusted) {
      ui.showWarning('Trust this workspace to change its Cargo configuration.');
      return false;
    }

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current change to finish.');
      return false;
    }

    return true;
  }

  private writeOptions(): {
    readonly hasUnsavedChanges: (fsPath: string) => boolean;
    readonly workspaceFolders: readonly string[];
  } {
    return {
      hasUnsavedChanges: (fsPath) =>
        vscode.workspace.textDocuments.some(
          (document) =>
            document.isDirty &&
            document.uri.scheme === 'file' &&
            samePath(document.uri.fsPath, fsPath),
        ),
      workspaceFolders: localFolderPaths(vscode.workspace.workspaceFolders),
    };
  }

  private async editConfiguration(
    title: string,
    done: string,
    edit: () => Promise<void>,
  ): Promise<void> {
    const { ui } = this.dependencies;

    this.operationTitles.push(title);
    await this.postState();

    try {
      await this.queue.run(edit);
      this.output.appendLine(done);
      ui.showInformation(done);
    } catch (error) {
      const message = toErrorMessage(error);

      this.output.appendLine(`${title} failed: ${message}`);
      ui.showError(message);
    } finally {
      this.operationTitles.pop();
    }

    await this.refresh();
  }

  /**
   * The Cargo to run, or undefined after telling the user why no change can be made: an untrusted
   * workspace, a change already running, or no Cargo that has `cargo remove`.
   */
  private async changeGate(): Promise<string | undefined> {
    const { ui } = this.dependencies;

    if (!vscode.workspace.isTrusted) {
      ui.showWarning('Trust this workspace to change crates.');
      return undefined;
    }

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current change to finish.');
      return undefined;
    }

    const status = await this.dependencies.cargo.status();
    this.cargoStatus = status;

    if (!status.available) {
      ui.showWarning(status.reason);
      this.statePoster.schedule();
      return undefined;
    }

    return status.executable;
  }

  /**
   * Runs the plan one step at a time, so two commands never rewrite the same lock, checks each
   * result against what was chosen, tells the user, and then refreshes from what Cargo left on disk.
   */
  private async apply(title: string, plan: Plan, executable: string): Promise<void> {
    const { ui } = this.dependencies;

    if (this.operationTitles.length > 0) {
      ui.showWarning('Wait for the current change to finish.');
      return;
    }

    if (!(await this.confirmWorkspaceEdits(plan))) {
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
                directoryOf: (project) =>
                  vscode.Uri.joinPath(vscode.Uri.parse(project.uri), '..').fsPath,
                edits: this.writeOptions(),
                executable,
                log: (text) => this.output.appendLine(text),
                readProjects: async () => (await this.discover()).projects,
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
   * A `[workspace.dependencies]` entry is shared: changing it changes every member that inherits it,
   * and it is the manager's own editor that writes it, so the user is told which and asked first.
   */
  private async confirmWorkspaceEdits(plan: Plan): Promise<boolean> {
    const edits = plan.steps.flatMap((step) =>
      step.change.type === 'workspace' ? [{ change: step.change, step }] : [],
    );

    if (edits.length === 0) {
      return true;
    }

    const lines = edits.map(({ change, step }) => {
      const members = step.affects ?? [];

      return `${change.key} = "${change.requirement}" in ${step.project.name}${members.length > 0 ? `, inherited by ${members.join(', ')}` : ''}.`;
    });

    return this.dependencies.ui.confirm(
      edits.length === 1
        ? 'Change a requirement in [workspace.dependencies]?'
        : `Change ${formatCount(edits.length, 'requirement')} in [workspace.dependencies]?`,
      `${lines.join(' ')} No Cargo command changes that table, so the extension edits that one value in the workspace's Cargo.toml (comments and layout are kept), then runs cargo update --workspace. If Cargo refuses, both files are put back.`,
      'Change',
    );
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

  private async lookUpCrates(
    generation: number,
    names: readonly string[],
    queries: readonly OsvQuery[],
  ): Promise<void> {
    const controller = new AbortController();
    this.lookupController = controller;
    const isCurrent = (): boolean => generation === this.refreshGeneration;
    const onProgress = (): void => this.statePoster.schedule();
    const report = (what: string) => (error: unknown) => {
      if (!isAbortError(error)) {
        this.output.appendLine(`${what} lookups failed: ${toErrorMessage(error)}`);
      }
    };

    try {
      // The two services are asked at once; one failing leaves the other's answers in place.
      await Promise.all([
        checkCrates(
          {
            isCurrent,
            lookups: this.lookups,
            onProgress,
            signal: controller.signal,
            versions: (key, signal) => this.registries.versions(key, signal),
          },
          names,
        ).catch(report('crates.io')),
        auditCrates(
          {
            advisory: (id, signal) => this.osv.advisory(id, signal),
            audits: this.audits,
            isCurrent,
            onProgress,
            query: (batch, signal) => this.osv.query(batch, signal),
            signal: controller.signal,
          },
          queries,
        ).catch(report('OSV')),
      ]);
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
      const page = await this.cratesIo.search(text, skip, SEARCH_PAGE_SIZE, controller.signal);
      const installed = new Map(this.installedPackages().map((item) => [item.id, item]));
      const results = page.hits.map((hit): SearchResultItem => {
        const known = installed.get(hit.id);

        return {
          id: hit.id,
          installedProjects: [...new Set(known?.installs.map((install) => install.projectName))],
          installedVersions: [
            ...new Set(
              known?.installs.flatMap((install) => install.baseline ?? install.requirement ?? []),
            ),
          ],
          ...(hit.description ? { description: hit.description } : {}),
          ...(hit.downloads === undefined ? {} : { downloads: hit.downloads }),
          ...(hit.latest ? { latest: hit.latest } : {}),
        };
      });

      await reply(results, [], skip + page.hits.length < page.total);
    } catch (error) {
      if (!isAbortError(error)) {
        await reply([], [toErrorMessage(error)], false);
      }
    }
  }

  /**
   * A crate's details, asked of crates.io when it is opened. What was found is kept for the
   * Installed list too: its description and whether a locked version is yanked. A crate that no
   * project may ask crates.io about (another registry, a replaced crates.io) is not asked about.
   */
  private async loadDetails(
    requestId: number,
    id: string,
    version: string | undefined,
  ): Promise<void> {
    this.detailsController?.abort();
    const controller = new AbortController();
    this.detailsController = controller;
    const installed = this.installedPackages().find((entry) => entry.id === id);

    if (installed?.lookup === 'skipped') {
      await this.post({
        error: `${installed.lookupMessage ?? ''} So crates.io is not asked about ${id}.`.trim(),
        requestId,
        type: 'packageDetails',
      });
      return;
    }

    // A crate declared only from another registry is that registry's, and is described from its index
    // alone: a registry's own API is not used.
    const registryId = this.registryOnly(id);
    const key = lookupKey(id, registryId);

    if (installed && !this.lookups.has(key)) {
      this.lookups.set(key, { status: 'pending' });
      this.statePoster.schedule();
    }

    try {
      const [versions, info] = await Promise.all([
        this.registries.versions(key, controller.signal),
        // The description and links are a bonus: without them the versions still show.
        (registryId === undefined
          ? this.cratesIo.crate(id, controller.signal)
          : Promise.resolve(undefined)
        ).catch((error: unknown) => {
          if (isAbortError(error)) {
            throw error;
          }

          this.output.appendLine(
            `The details of ${id} could not be read: ${toErrorMessage(error)}`,
          );
          return undefined;
        }),
      ]);

      this.lookups.set(key, {
        releases: releasesOf(versions),
        status: 'found',
        ...(info?.description ? { description: info.description } : {}),
      });
      await this.post({
        details: describeCrate(id, versions, info, version, this.includePrerelease),
        requestId,
        type: 'packageDetails',
      });
    } catch (error) {
      if (isAbortError(error)) {
        if (this.lookups.get(key)?.status === 'pending') {
          this.lookups.delete(key);
        }

        return;
      }

      const message = toErrorMessage(error);

      this.lookups.set(
        key,
        error instanceof NotFoundError ? { status: 'notFound' } : { message, status: 'failed' },
      );
      await this.post({ error: message, requestId, type: 'packageDetails' });
    } finally {
      this.statePoster.schedule();
    }
  }

  /** Only a manifest the host listed: a message never names a file to open by itself. */
  /** The id of the one registry a crate is declared from, when none of its declarations is crates.io's. */
  private registryOnly(id: string): string | undefined {
    const declared = this.projects
      .flatMap((project) => project.packages)
      .filter((entry) => entry.name === id && entry.source === 'registry');

    return declared.length > 0 && declared.every((entry) => entry.registryId !== undefined)
      ? declared[0]?.registryId
      : undefined;
  }

  /**
   * The user's own Cargo configuration, which no message can name by path: only that it is wanted.
   * It is the file the Sources list said declares something, and `credentials.toml` is never opened.
   */
  private async openUserConfig(): Promise<void> {
    if (this.userConfigFile !== undefined) {
      await this.dependencies.ui.openFile(vscode.Uri.file(this.userConfigFile));
    }
  }

  /**
   * Opens a manifest the host listed, never a path the webview made up. With `find`, at that
   * crate's entry in `[workspace.dependencies]`; a miss opens the file at the top.
   */
  private async openKnownFile(uri: string, find?: string): Promise<void> {
    const isProject = this.projects.some((project) => project.uri === uri);

    if (!isProject && !(this.configFiles.has(uri) && find === undefined)) {
      return;
    }

    let line: number | undefined;

    if (find) {
      try {
        const text = await this.dependencies.files.readText(uri, MAX_MANIFEST_CHARACTERS);

        line = text === undefined ? undefined : findWorkspaceDependencyLine(text, find);
      } catch {
        line = undefined;
      }
    }

    await this.dependencies.ui.openFile(vscode.Uri.parse(uri), line);
  }
}
