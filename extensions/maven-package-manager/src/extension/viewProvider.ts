import * as vscode from 'vscode';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { createCoalescedPoster } from '../../../../src/family/extension/coalescedPoster';
import { isAbortError, SerialQueue } from '../../../../src/family/extension/concurrency';
import { samePath } from '../../../../src/family/extension/fileWrites';
import { offerCancel, showReport } from '../../../../src/family/extension/steppedRun';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';
import { formatCount } from '../../../../src/family/text';
import {
  NO_FILTERS_BUTTON,
  setFiltersButton,
} from '../../../../src/family/extension/filtersButton';
import { HoldStore } from '../../../../src/family/extension/holds';
import { ManagerHolds } from '../../../../src/family/extension/hostHolds';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import { vscodeUserInteraction } from '../../../../src/family/extension/userInteraction';
import {
  mountWebviewView,
  receiveWebviewMessage,
} from '../../../../src/family/extension/webviewView';
import { parseCoordinate } from '../shared/coordinates';
import type {
  ExtensionToWebviewMessage,
  PackageTab,
  WebviewToExtensionMessage,
} from '../shared/messages';
import { isWebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  MavenSource,
  PackageDetails,
  PackageManagerState,
  ProjectSummary,
  SearchResultItem,
} from '../shared/model';
import type { Plan, PlanInput } from './changePlan';
import { installKey } from './placement';
import type { HoldCheckPorts } from './holdCheck';
import {
  holdCheckPorts,
  HoldCheckStopped,
  LatestCheck,
  placesReachingHolds,
  planWithHolds,
} from './holdCheck';
import {
  describeShared,
  planConsolidate,
  planInstall,
  planUninstall,
  planUpdate,
} from './changePlan';
import type { RunOutcome } from './changeRun';
import { reportRun, runPlan } from './changeRun';
import type { CentralSearch } from './centralSearch';
import type { WorkspaceFiles } from './files';
import { withChecks } from './installedChecks';
import type { Osv } from './osv';
import type { ArtifactLookup } from './packageChecks';
import {
  auditArtifacts,
  checkArtifacts,
  planAudits,
  planLookups,
  pruneLookups,
} from './packageChecks';
import type { Discovery } from './projects';
import { discoverProjects } from './projects';
import type { RepositoryMetadata } from './repositoryMetadata';
import type { RepositoryPoms } from './repositoryPoms';
import { routeWords } from './repositoryPoms';
import { buildSources } from './sources';
import type { MavenSettings } from './userSettings';
import { compareVersions, isPrerelease } from './versions';
import { vscodeWorkspaceFiles } from './workspaceFiles';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksMavenPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksMavenPackageManager.packages';

const INCLUDE_PRERELEASE_KEY = 'includePrerelease';

/** The most versions of one artifact a package's details list: the newest, and how many there are. */
const MAX_LISTED_VERSIONS = 100;

export interface ProviderDependencies {
  /** Parent POMs and BOMs, from the repositories the user's settings name (Central by default). */
  readonly central: RepositoryPoms;
  readonly files: WorkspaceFiles;
  /** The versions each artifact has, from the same repositories as the POMs. */
  readonly metadata: RepositoryMetadata;
  /** OSV, which is asked only about what Maven Central itself lists, and only when trusted. */
  readonly osv: Osv;
  /** Browse's search: only the text typed in the box is sent, to one fixed host. */
  readonly search: CentralSearch;
  /**
   * The user's own Maven settings, read again on every refresh; nothing of the workspace's. A
   * credential, and the environment it can name, are read only when `trusted`; where the Maven
   * installation is (`MAVEN_HOME`, `M2_HOME`) is read either way.
   */
  readonly settings: (trusted: boolean) => Promise<MavenSettings>;
  /** Whether pre-releases are offered as updates: the user's choice, kept for the workspace. */
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  readonly ui: UserInteraction;
}

/**
 * The Maven view: it reads every `pom.xml`, fetches the parent POMs and BOMs they name from Maven
 * Central as data, shows where each version was set, and checks each artifact for a newer version
 * (Central's `maven-metadata.xml`) and for advisories (OSV) in the background. In a trusted
 * workspace it changes a POM with the manager's own editor, where the version is set; it never runs
 * Maven or anything else.
 */
export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly audits = new Map<string, AuditResult>();
  private settings: MavenSettings | undefined;
  private repositoryDeclarations = 0;
  private settingsNamed = 0;
  private checking = false;
  private checksController: AbortController | undefined;
  private searchController: AbortController | undefined;
  private readonly dependencies: ProviderDependencies;
  private readonly holds: ManagerHolds<InstalledPackage>;
  private readonly lookups = new Map<string, ArtifactLookup>();
  private latestRefresh: Promise<void> | undefined;
  private operation: string | undefined;
  private readonly changes = new SerialQueue();
  private packages: readonly InstalledPackage[] = [];
  /** The latest read, which a hold's check reads again with an edit made. */
  private discovery: Discovery | undefined;
  /** The places whose change would move a held declaration (see `holdCheck.ts`), for the marks. */
  private heldReach: ReadonlySet<string> = new Set();
  /** The background work for the marks, of which a newer run stops the older. */
  private readonly heldReachCheck = new LatestCheck();
  private pendingTab: PackageTab | undefined;
  private projects: readonly ProjectSummary[] = [];
  private readable: ReadonlySet<string> = new Set();
  private refreshGeneration = 0;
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
      Pick<ProviderDependencies, 'central' | 'metadata' | 'osv' | 'search' | 'settings' | 'state'>,
  ) {
    this.dependencies = {
      files: vscodeWorkspaceFiles,
      ui: vscodeUserInteraction,
      ...dependencies,
    };
    // A coordinate is case-sensitive, so it is its own canonical form.
    // Maven runs no tool that resolves: a change is the POM edits planned, so nothing is watched.
    this.holds = new ManagerHolds(new HoldStore(this.dependencies.state, (name) => name), {
      log: (message) => this.output.appendLine(message),
      packages: () => this.packages,
      projects: () => this.projects,
      sharedBy: (id, install) => {
        const target = this.discovery?.changes.versions.get(installKey(id, install));
        return target !== undefined && this.heldReach.has(target.key);
      },
      showError: (message) => this.dependencies.ui.showError(message),
      showWarning: (message) => this.dependencies.ui.showWarning(message),
    });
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
      title: 'Top Marks Maven Package Manager',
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
   * Reads every POM again, with the user's own settings as they are now. A newer refresh supersedes
   * an older one, whose result is discarded. A manual refresh (`clearCaches`) forgets what Maven
   * Central answered, so the next read asks again.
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
    this.searchController?.abort();
    this.statePoster.dispose();
    this.checksController?.abort();
  }

  private get includePrerelease(): boolean {
    return this.dependencies.state.get<boolean>(INCLUDE_PRERELEASE_KEY, false);
  }

  private async load(options: { clearCaches?: boolean }): Promise<void> {
    const generation = ++this.refreshGeneration;

    if (options.clearCaches) {
      this.dependencies.central.expire();
      this.dependencies.metadata.expire();
      this.dependencies.osv.expire();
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
          this.packages = discovery.packages;
          this.discovery = discovery;
          this.readable = discovery.readable;
          this.repositoryDeclarations = discovery.repositoryDeclarations;
          this.settingsNamed = discovery.settingsNamed;
          this.warnings = discovery.warnings;
          this.status = 'ready';
          await this.postState();
          void this.runChecks(generation);
          void this.findHeldReach();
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

  private async discover(): Promise<Discovery> {
    const settings = await this.dependencies.settings(vscode.workspace.isTrusted);

    this.settings = settings;
    this.dependencies.central.files.setRoute(settings.repositories);

    return discoverProjects(this.dependencies.files, {
      central: this.dependencies.central,
      settings,
    });
  }

  /**
   * Asks Central about every artifact the POMs declare, then OSV about each version in use of those
   * Central lists, in the background. A newer refresh supersedes it. OSV is asked only after Central
   * has said the artifact is public, so an internal artifact's name goes to no third party, and
   * only in a trusted workspace.
   */
  private async runChecks(generation: number): Promise<void> {
    this.checksController?.abort();
    const controller = new AbortController();
    this.checksController = controller;
    const { signal } = controller;
    const isCurrent = (): boolean => generation === this.refreshGeneration && !signal.aborted;

    pruneLookups(this.packages, this.lookups);
    const ids = planLookups(this.packages, this.projects, this.lookups, this.blocked);

    this.checking = true;
    this.statePoster.schedule();

    try {
      await checkArtifacts(
        {
          isCurrent,
          lookups: this.lookups,
          onProgress: () => this.statePoster.schedule(),
          signal,
          versions: (groupId, artifactId) =>
            this.dependencies.metadata.versions(groupId, artifactId),
        },
        ids,
      );
      await auditArtifacts(
        {
          advisory: (id, abort) => this.dependencies.osv.advisory(id, abort),
          audits: this.audits,
          isCurrent,
          onProgress: () => this.statePoster.schedule(),
          query: (batch, abort) => this.dependencies.osv.query(batch, abort),
          signal,
        },
        planAudits(this.packages, this.lookups, this.audits, vscode.workspace.isTrusted),
      );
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

  private async handleMessage(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.type) {
      case 'consolidatePackages':
        return this.change(
          message.ids.length === 1
            ? `Consolidating ${message.ids[0] ?? ''}`
            : `Consolidating ${formatCount(message.ids.length, 'artifact')}`,
          (input) => planConsolidate(input, message),
          true,
        );
      case 'filtersState':
        return setFiltersButton(FILTERS_CONTEXT, message);
      case 'installPackage':
        return this.change(`Installing ${message.id} ${message.version}`, (input) =>
          planInstall(input, message),
        );
      case 'uninstallPackage':
        return this.change(`Removing ${message.id}`, (input) => planUninstall(input, message));
      case 'updatePackages':
        return this.change(
          message.ids.length === 1
            ? `Updating ${message.ids[0] ?? ''}`
            : `Updating ${formatCount(message.ids.length, 'artifact')}`,
          (input) => planUpdate(input, message),
          true,
        );
      case 'loadPackageDetails':
        return this.loadDetails(message.requestId, message.id);
      case 'openFile':
        return this.openKnownFile(message.uri, message.line);
      case 'openSettings':
        return this.openSettings(message.file);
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
   * Holds or releases an artifact in projects the host knows. Only the workspace's own storage
   * changes, so no trust is needed: a hold only ever narrows what a change may touch.
   */
  private async setHold(id: string, projectUris: readonly string[], held: boolean): Promise<void> {
    await this.holds.set({ held, id, projectUris });
    await this.postState();
    void this.findHeldReach();
  }

  /** One hold check's ports (see `holdCheckPorts`); `keptOnly` for the marks, which ask nothing. */
  private holdPorts(keptOnly: boolean): HoldCheckPorts {
    return holdCheckPorts({
      central: this.dependencies.central,
      files: this.dependencies.files,
      isHeld: (projectUri, id) => this.holds.isHeld(projectUri, id),
      keptOnly,
      settings: this.settings ?? {},
    });
  }

  /**
   * Works out, in the background, which places a change of would move a held declaration. Newer
   * work stops the older, which is no longer what the view shows.
   */
  private async findHeldReach(): Promise<void> {
    const signal = this.heldReachCheck.begin();
    const discovery = this.discovery;

    if (!discovery) {
      return;
    }

    try {
      const reach = await placesReachingHolds(discovery, this.holdPorts(true), {
        signal,
      });

      if (!signal.aborted) {
        this.heldReach = reach;
        await this.postState();
      }
    } catch (error) {
      if (!(error instanceof HoldCheckStopped)) {
        this.output.appendLine(`Working out what holds share failed: ${toErrorMessage(error)}`);
      }
    }
  }

  /**
   * A change, one at a time and only in a trusted workspace: planned from a fresh read of every POM
   * (not from what was last shown), confirmed when an edit changes a project that was not chosen,
   * run file by file, reported, and the view read again from what is on disk.
   */
  private async change(
    title: string,
    plan: (input: PlanInput) => Plan,
    /** Update and Consolidate: holds keep what they hold, and what an edit would move with it. */
    held = false,
  ): Promise<void> {
    const { ui } = this.dependencies;

    if (!vscode.workspace.isTrusted) {
      ui.showWarning('Trust this workspace to change its pom.xml files.');
      return;
    }

    if (this.operation !== undefined) {
      ui.showWarning('Wait for the current change to finish.');
      return;
    }

    this.operation = title;
    await this.postState();
    let ran = false;

    try {
      await this.changes.run(async () => {
        const discovery = await this.discover();
        const input: PlanInput = {
          changes: discovery.changes,
          displayPath: (location) => this.dependencies.files.displayPath(location),
          packages: withChecks(
            discovery.packages,
            this.lookups,
            this.audits,
            this.includePrerelease,
            true,
            this.where,
          ),
          projects: discovery.projects,
        };
        const planned = held ? await this.planHeld(title, plan, input) : plan(input);

        if (!planned) {
          ui.showInformation(
            `${title} was cancelled while holds were checked. Nothing was changed.`,
          );
          return;
        }

        if (
          planned.shared.length > 0 &&
          !(await ui.confirm(
            `${title}?`,
            `${describeShared(planned)} Every project named is changed by this edit.`,
            'Change',
          ))
        ) {
          return;
        }

        let outcome: RunOutcome = { differences: [], notRun: 0, written: [] };

        if (planned.steps.length > 0) {
          ran = true;
          outcome = await ui.withProgress(
            title,
            (cancelled) =>
              runPlan(planned, {
                cancelled,
                fsPathOf: (location) => vscode.Uri.parse(location).fsPath,
                hasUnsavedChanges: (fsPath) =>
                  vscode.workspace.textDocuments.some(
                    (document) => document.isDirty && samePath(document.uri.fsPath, fsPath),
                  ),
                log: (text) => this.output.appendLine(text),
                read: () => this.discover(),
                workspaceFolders: localFolderPaths(vscode.workspace.workspaceFolders),
              }),
            offerCancel(planned.steps.length),
          );
        }

        showReport(ui, reportRun(title, planned, outcome));
      });
    } catch (error) {
      this.output.appendLine(`${title} failed: ${toErrorMessage(error)}`);
      ui.showError(`${title} failed: ${toErrorMessage(error)}`);
    } finally {
      this.operation = undefined;
      await this.postState();
    }

    if (ran) {
      await this.refresh();
    }
  }

  /**
   * The plan with holds checked (see `planWithHolds`), shown in progress since each check reads the
   * workspace again; Cancel stops it, and nothing is changed. Undefined when cancelled.
   */
  private async planHeld(
    title: string,
    plan: (input: PlanInput) => Plan,
    input: PlanInput,
  ): Promise<Plan | undefined> {
    const abort = new AbortController();

    try {
      return await this.dependencies.ui.withProgress(
        `${title}: checking holds`,
        (cancelled) =>
          planWithHolds(plan, input, this.holdPorts(false), {
            // Cancel is seen between reads of the workspace, each of which stops at the next.
            onRead: () => {
              if (cancelled()) {
                abort.abort();
              }
            },
            signal: abort.signal,
          }),
        { cancellable: true },
      );
    } catch (error) {
      if (error instanceof HoldCheckStopped) {
        return undefined;
      }

      throw error;
    }
  }

  private currentState(): PackageManagerState {
    const trusted = vscode.workspace.isTrusted;

    return {
      includePrerelease: this.includePrerelease,
      ...(this.operation === undefined ? {} : { operation: this.operation }),
      lookupPlace: this.where,
      lookupInProgress:
        this.checking || [...this.lookups.values()].some((lookup) => lookup.status === 'pending'),
      packages: this.holds.marked(
        withChecks(
          this.packages,
          this.lookups,
          this.audits,
          this.includePrerelease,
          trusted,
          this.where,
        ),
      ),
      projects: this.projects,
      sources: this.sources(),
      status: this.status,
      trusted,
      warnings:
        this.status === 'error'
          ? ['The POMs could not be read. See the output channel for details.']
          : this.warnings,
    };
  }

  /** Why no repository is asked at all, from the user's settings (offline, or unreadable). */
  private get blocked(): string | undefined {
    return this.settings?.blocked;
  }

  /** Where versions and POMs are asked, in words. */
  private get where(): string {
    return routeWords(this.dependencies.central.files.route);
  }

  /** Whether Maven Central itself is asked, which is when Browse may search it. */
  private get asksCentral(): boolean {
    return this.dependencies.central.files.route.some((repository) => repository.central);
  }

  private sources(): readonly MavenSource[] {
    return buildSources({
      health: this.dependencies.central.files.health,
      repositoryDeclarations: this.repositoryDeclarations,
      settings: this.settings?.sources ?? [],
      settingsNamed: this.settingsNamed,
    });
  }

  /** One of the user's own settings files, by name: the webview never sends a path. */
  private async openSettings(file: 'global' | 'user'): Promise<void> {
    const location = this.settings?.files.get(file);

    if (location !== undefined) {
      await this.dependencies.ui.openFile(vscode.Uri.file(location));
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
   * Browse. A `groupId:artifactId` typed in full is looked up in its `maven-metadata.xml`, which
   * needs no search service. Any other text is searched for on Maven Central, and only that text is
   * sent: nothing from a project, a POM or a lock. A newer search cancels the one before it.
   */
  private async search(requestId: number, query: string): Promise<void> {
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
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
    const coordinate = parseCoordinate(query);

    if (!query.trim()) {
      await reply([], []);
      return;
    }

    if (this.blocked) {
      await reply([], [this.blocked]);
      return;
    }

    if (!coordinate && !this.asksCentral) {
      await reply(
        [],
        [
          'Search asks Maven Central, and your settings send Maven to a mirror or a repository of their own instead, so only groupId:artifactId typed in full is looked up, in your repositories.',
        ],
      );
      return;
    }

    if (!coordinate) {
      const found = await this.dependencies.search.search(query, controller.signal);

      if (found.kind === 'aborted' || controller.signal.aborted) {
        return;
      }

      await reply(
        found.kind === 'found'
          ? found.hits.map((hit) => this.searchItem(hit.groupId, hit.artifactId, hit.latest))
          : [],
        found.kind === 'failed' ? [found.reason] : [],
      );
      return;
    }

    const answer = await this.dependencies.metadata.versions(
      coordinate.groupId,
      coordinate.artifactId,
    );

    if (answer.kind === 'failed') {
      await reply([], [answer.reason]);
      return;
    }

    if (answer.kind === 'notFound') {
      await reply([], []);
      return;
    }

    const { listing } = answer;
    const latest = listing.release ?? listing.latest ?? listing.versions.at(-1);

    await reply([this.searchItem(coordinate.groupId, coordinate.artifactId, latest)], []);
  }

  private searchItem(
    groupId: string,
    artifactId: string,
    latest: string | undefined,
  ): SearchResultItem {
    const id = `${groupId}:${artifactId}`;
    const known = this.packages.find((entry) => entry.id === id);

    return {
      artifactId,
      groupId,
      id,
      installedProjects: [...new Set(known?.installs.map((install) => install.projectName))],
      installedVersions: [...new Set(known?.installs.flatMap((install) => install.version ?? []))],
      ...(latest ? { latest } : {}),
    };
  }

  /**
   * An artifact's versions, as Central lists them, when its details are opened. The answer is the
   * client's own, kept until Refresh, so opening a package the background lookup has asked about
   * asks nothing again.
   */
  private async loadDetails(requestId: number, id: string): Promise<void> {
    const coordinate = parseCoordinate(id);
    const fail = (error: string): Promise<void> =>
      this.post({ error, requestId, type: 'packageDetails' });

    if (!coordinate) {
      await fail('That is not an artifact.');
      return;
    }

    if (this.blocked) {
      await fail(this.blocked);
      return;
    }

    const answer = await this.dependencies.metadata.versions(
      coordinate.groupId,
      coordinate.artifactId,
    );

    if (answer.kind !== 'found') {
      await fail(
        answer.kind === 'notFound' ? `${id} was not found on ${this.where}.` : answer.reason,
      );
      return;
    }

    const { listing } = answer;
    const details: PackageDetails = {
      artifactId: coordinate.artifactId,
      groupId: coordinate.groupId,
      id,
      total: listing.versions.length,
      versions: [...listing.versions]
        .sort((left, right) => compareVersions(right, left))
        .slice(0, MAX_LISTED_VERSIONS)
        .map((version) => ({ prerelease: isPrerelease(version), version })),
      ...(listing.latest === undefined ? {} : { latest: listing.latest }),
      ...(listing.release === undefined ? {} : { release: listing.release }),
    };

    await this.post({ details, requestId, type: 'packageDetails' });
  }

  /** Only a workspace POM the host read: a message never names a file to open by itself. */
  private async openKnownFile(uri: string, line: number | undefined): Promise<void> {
    if (this.readable.has(uri)) {
      await this.dependencies.ui.openFile(
        vscode.Uri.parse(uri),
        line === undefined ? undefined : line - 1,
      );
    }
  }
}
