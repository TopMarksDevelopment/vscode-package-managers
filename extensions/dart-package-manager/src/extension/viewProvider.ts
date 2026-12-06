import * as vscode from 'vscode';

import { createCoalescedPoster } from '../../../../src/family/extension/coalescedPoster';
import { isAbortError, SerialQueue } from '../../../../src/family/extension/concurrency';
import {
  NO_FILTERS_BUTTON,
  setFiltersButton,
} from '../../../../src/family/extension/filtersButton';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import {
  HoldStore,
  type ShareGroup,
  applyHold,
  workspaceShareGroup,
  watchHeldVersions,
} from '../../../../src/family/extension/holds';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { offerCancel, showReport } from '../../../../src/family/extension/steppedRun';
import { formatCount } from '../../../../src/family/text';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import { vscodeUserInteraction } from '../../../../src/family/extension/userInteraction';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';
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
import { isValidPackageName } from '../shared/names';
import type { DartAvailability } from './changeGuards';
import { projectBlockReason } from './changeGuards';
import type { Plan, PlanContext } from './changePlan';
import { planConsolidate, planInstall, planUninstall, planUpdate } from './changePlan';
import { reportRun, runPlan } from './changeRun';
import type { DartKind, DartLocator, DartStatus } from './dartExecutable';
import { isPubDev } from './hostedUrl';
import type { PackageLookup } from './installedPackages';
import { buildInstalledPackages } from './installedPackages';
import type { Osv } from './osv';
import {
  auditPackages,
  checkPackages,
  checkRepositoryAdvisories,
  lookupKeyOf,
  planAudits,
  planLookups,
  planRepositoryAdvisories,
  pruneLookups,
} from './packageChecks';
import { describePackage } from './packageDetails';
import type { Discovery, WorkspaceFiles } from './projects';
import { discoverProjects } from './projects';
import type { Listing, PubRepositories } from './repository';
import { NotFoundError, searchNames } from './repository';
import type { DefaultRoute, Route } from './routes';
import { defaultRepositoryOf } from './routes';
import type { PubRunner } from './pubRunner';
import { createPubRunner, redactingRunner } from './pubRunner';
import { PubCredentials } from './pubTokens';
import { buildSources } from './sources';
import type { InstalledSdks } from './updates';
import { vscodeWorkspaceFiles } from './workspaceFiles';

/** Prefix of the context keys the title bar's filter buttons read (see the manifest). */
const FILTERS_CONTEXT = 'topMarksDartPackageManager';

export const PACKAGE_MANAGER_VIEW_ID = 'topMarksDartPackageManager.packages';

const INCLUDE_PRERELEASE_KEY = 'includePrerelease';

const NOT_READY = 'The projects are still being read.';

/**
 * What a change does when it runs, said before it does: the environment boundary in the words a
 * user decides by (decision D2 and "The environment boundary" in the Dart design).
 */
export const PUB_EFFECTS =
  'pub resolves the project again against every repository it names, asking the ones you hold a token for with your token, and rewrites pubspec.yaml, pubspec.lock and .dart_tool. It runs no package’s code, but for any git dependency it runs git, with your Git configuration, credentials and SSH keys, to fetch from the address the project names. For a Flutter project it is Flutter’s own Dart, not the flutter launcher, so the platform files are brought up to date by your next flutter command.';

/** Names a search shows at a time. */
const PAGE = 25;

type RepositoryRoute = Extract<Route, { kind: 'repository' }>;

export interface ProviderDependencies {
  /** Finds the Dart that runs a change, and says whether changes can be made with it. */
  readonly dart: DartLocator;
  /** A pubspec's text, to tell which a step rewrote; undefined when it cannot be read. */
  readonly readPubspec: (uri: string) => Promise<string | undefined>;
  /**
   * The user's tokens, read afresh on every refresh: none in an untrusted workspace, where the file
   * is not opened (decision 13).
   */
  readonly readCredentials: (trusted: boolean) => Promise<PubCredentials>;
  readonly run: PubRunner;
  /** The environment the extension host runs in, read again on every refresh for `PUB_HOSTED_URL`. */
  readonly environment: () => Readonly<Record<string, string | undefined>>;
  readonly files: WorkspaceFiles;
  readonly osv: Osv;
  readonly repositories: PubRepositories;
  readonly state: Pick<vscode.Memento, 'get' | 'update'>;
  readonly ui: UserInteraction;
}

/**
 * The Dart view: it reads `pubspec.yaml`, `pubspec_overrides.yaml` and `pubspec.lock`, asks each
 * package's repository about it in the background (and OSV about the packages pub.dev hosts, in a
 * trusted workspace), and looks a package up when it is opened or typed by name. This version runs
 * nothing and changes nothing.
 */
export class PackageManagerViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  /** What OSV and the repositories' own advisories found, by package and version. */
  private readonly audits = new Map<string, AuditResult>();
  private checking = false;
  private checksController: AbortController | undefined;
  /** What `dart --version` said for each kind in use, once asked (a trusted workspace only). */
  private readonly dartStatuses = new Map<DartKind, DartStatus>();
  private credentials: PubCredentials = PubCredentials.none('notRead');
  /**
   * The tokens as read just before the running change, for redaction only: one added in a terminal
   * since the last refresh is sent by pub, so its output must hide it too.
   */
  private changeCredentials: PubCredentials | undefined;
  private dartProbe = 0;
  private defaultRoute: DefaultRoute = defaultRepositoryOf({});
  private readonly dependencies: ProviderDependencies;
  private readonly holds: HoldStore;
  private detailsController: AbortController | undefined;
  private discovery: Discovery = {
    declarations: new Map(),
    hostedSources: new Map(),
    projects: [],
    routes: new Map(),
    warnings: [],
  };
  private latestRefresh: Promise<void> | undefined;
  private operationTitles: string[] = [];
  private readonly queue = new SerialQueue();
  /** Kept by repository and name, and only for the trust they were asked under. */
  private readonly lookups = new Map<string, PackageLookup>();
  private lookupsTrusted: boolean | undefined;
  private pendingTab: PackageTab | undefined;
  private refreshGeneration = 0;
  private searchController: AbortController | undefined;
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
    dependencies: Partial<ProviderDependencies> &
      Pick<
        ProviderDependencies,
        'dart' | 'environment' | 'osv' | 'readCredentials' | 'repositories' | 'state'
      >,
  ) {
    this.dependencies = {
      files: vscodeWorkspaceFiles,
      readPubspec: async (uri) => {
        try {
          return Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.parse(uri))).toString(
            'utf8',
          );
        } catch {
          return undefined;
        }
      },
      run: createPubRunner({
        workspaceFolders: () => localFolderPaths(vscode.workspace.workspaceFolders),
      }),
      ui: vscodeUserInteraction,
      ...dependencies,
    };
    this.holds = new HoldStore(this.dependencies.state, (name) => name);
  }

  private get includePrerelease(): boolean {
    return this.dependencies.state.get<boolean>(INCLUDE_PRERELEASE_KEY, false);
  }

  private get projects(): readonly ProjectSummary[] {
    return this.withBlocks(this.discovery.projects);
  }

  /** `dartPath` or `flutterSdkPath` changed: forget what was found and look again. */
  public dartPathChanged(): void {
    this.dependencies.dart.clear();
    this.dartStatuses.clear();
    this.dartProbe += 1;
    this.findDart();
    this.statePoster.schedule();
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
      title: 'Top Marks Dart Package Manager',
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
      output: { appendLine: (text) => this.log(text) },
      showError: (text) => this.dependencies.ui.showError(text),
    });
  }

  /**
   * Rediscovers projects and reads `PUB_HOSTED_URL` again. A newer refresh supersedes an older one,
   * whose result is discarded. A manual refresh (`clearCaches`) forgets what the repositories said,
   * so the next lookup asks again.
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
    this.searchController?.abort();
    this.detailsController?.abort();
    this.checksController?.abort();
  }

  private async load(options: { clearCaches?: boolean }): Promise<void> {
    const generation = ++this.refreshGeneration;
    const trusted = vscode.workspace.isTrusted;

    // An answer from before trust was granted (or taken away) is not kept after it.
    if (options.clearCaches || this.lookupsTrusted !== trusted) {
      // Refresh asks Dart for its version again too, so a new Dart needs no reload.
      this.dependencies.dart.clear();
      this.dartStatuses.clear();
      this.dartProbe += 1;
      this.dependencies.repositories.expire();
      this.dependencies.osv.expire();
      this.lookups.clear();
      this.audits.clear();
      this.lookupsTrusted = trusted;
    }

    await vscode.window.withProgress(
      { location: { viewId: PACKAGE_MANAGER_VIEW_ID } },
      async () => {
        if (options.clearCaches || this.status !== 'ready') {
          this.status = 'loading';
          await this.postState();
        }

        try {
          const defaultRoute = defaultRepositoryOf(this.dependencies.environment());
          const discovery = await discoverProjects(this.dependencies.files, {
            defaultRoute,
            trusted,
          });
          const credentials = await this.dependencies.readCredentials(trusted);

          if (generation !== this.refreshGeneration) {
            return;
          }

          // Answers given with other tokens, or under another trust, are not kept.
          if (this.dependencies.repositories.useCredentials({ credentials, trusted })) {
            this.lookups.clear();
            this.audits.clear();
          }

          this.credentials = credentials;
          this.defaultRoute = defaultRoute;
          this.discovery = discovery;
          this.status = 'ready';
          pruneLookups(discovery, this.lookups);
          this.findDart();
          await this.postState();
          void this.runChecks(generation, trusted);
        } catch (error) {
          this.log(`Refresh failed: ${toErrorMessage(error)}`);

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
        return this.openKnownFile(message.uri);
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
      case 'installPackage':
        return this.install(message.id, message.version, message.projectUris, message.dev === true);
      case 'uninstallPackage':
        return this.uninstall(message.id, message.projectUris);
      case 'updatePackages':
        return this.update(message.ids, message.projectUris, message.lockOnly);
      case 'consolidatePackages':
        return this.consolidate(message.ids, message.projectUris);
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

  /** Members of a pub workspace share its pubspec.lock, so a hold covers them all. */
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
      (install) => install.locked,
    );
  }

  private warnIfMoved(heldMoved: (after: readonly InstalledPackage[]) => string | undefined): void {
    const moved = heldMoved(this.installedPackages());

    if (moved) {
      this.output.appendLine(moved);
      this.dependencies.ui.showWarning(moved);
    }
  }

  private installedPackages(
    projects = this.projects,
    discovery = this.discovery,
  ): InstalledPackage[] {
    return buildInstalledPackages(projects, this.lookups, {
      audits: this.audits,
      declarations: discovery.declarations,
      hostedSources: discovery.hostedSources,
      includePrerelease: this.includePrerelease,
      installedSdks: (project) => this.installedSdksOf(project),
      trusted: vscode.workspace.isTrusted,
    });
  }

  /** Which Dart runs a project's changes: Flutter's own for a Flutter project (decision D2). */
  private static kindOf(project: ProjectSummary): DartKind {
    return project.flutter ? 'flutter' : 'dart';
  }

  /** The versions of the Dart (and Flutter) that would run a project's changes, once known. */
  private installedSdksOf(project: ProjectSummary): InstalledSdks | undefined {
    const status = this.dartStatuses.get(PackageManagerViewProvider.kindOf(project));

    return status?.available
      ? {
          dart: status.version,
          ...(status.flutter?.version ? { flutter: status.flutter.version } : {}),
        }
      : undefined;
  }

  /** The projects, each with why nothing in it can be changed now, if anything. */
  private withBlocks(projects: readonly ProjectSummary[]): ProjectSummary[] {
    const defaultRefused = this.defaultRoute.kind === 'refused';

    return projects.map((project) => {
      const status = this.dartStatuses.get(PackageManagerViewProvider.kindOf(project));
      const availability: DartAvailability | undefined =
        status === undefined
          ? undefined
          : status.available
            ? (this.installedSdksOf(project) ?? {})
            : { reason: status.reason };
      const reason = projectBlockReason(project, availability, defaultRefused);

      return reason === undefined ? project : { ...project, changeBlockedReason: reason };
    });
  }

  private kindsInUse(): DartKind[] {
    return [...new Set(this.discovery.projects.map(PackageManagerViewProvider.kindOf))];
  }

  /**
   * Dart is not run, even for its version, until the workspace is trusted, and only the kinds some
   * project uses are looked for.
   */
  private findDart(): void {
    if (!vscode.workspace.isTrusted) {
      return;
    }

    const probe = this.dartProbe;

    for (const kind of this.kindsInUse()) {
      if (!this.dartStatuses.has(kind)) {
        void this.dependencies.dart.status(kind).then((status) => {
          if (probe === this.dartProbe) {
            this.dartStatuses.set(kind, status);
            this.statePoster.schedule();
          }
        });
      }
    }
  }

  /**
   * Whether a change may start, after telling the user why not: an untrusted workspace, a change
   * already running, or projects still being read. Then every Dart a project uses has been asked
   * for its version, so a plan is made knowing which projects can be changed.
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

    for (const kind of this.kindsInUse()) {
      this.dartStatuses.set(kind, await this.dependencies.dart.status(kind));
    }

    this.statePoster.schedule();
    return true;
  }

  /** For Update and Consolidate, which a hold blocks: held installs are left out of the plan. */
  private changeContext(): PlanContext {
    return { ...this.planContext(), packages: this.changeablePackages() };
  }

  private planContext(): PlanContext {
    return {
      hostedSources: this.discovery.hostedSources,
      packages: this.installedPackages(),
      projects: this.projects,
    };
  }

  /** What else the confirmation says: other members of a workspace that share a moved lock. */
  private static sharedNote(plan: Plan): string {
    const shared = [...new Set(plan.steps.flatMap((step) => step.sharedWith))];

    return shared.length > 0
      ? ` The lock is shared with ${shared.join(', ')}, in the same workspace, so their versions may move too.`
      : '';
  }

  private async install(
    id: string,
    version: string,
    projectUris: readonly string[],
    dev: boolean,
  ): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const plan = planInstall(this.planContext(), { dev, id, projectUris, version });
    const projects = new Set(plan.steps.map((step) => step.project.uri)).size;

    if (
      await this.confirmed(
        plan,
        `Set ${id} to ^${version} in ${formatCount(projects, 'project')}?`,
        `pub add writes ^${version} where it is declared, in its own section and from its own repository; where it is not, it is added to ${dev ? 'dev_dependencies' : 'dependencies'}. pub then locks the newest version ^${version} allows. A project with no pubspec.lock gets one.`,
        'Install',
      )
    ) {
      await this.apply(`Installing ${id} ${version}`, plan);
    }
  }

  private async uninstall(id: string, projectUris: readonly string[]): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const plan = planUninstall(this.planContext(), { id, projectUris });
    const where = [...new Set(plan.steps.map((step) => step.project.name))].join(', ');

    if (
      await this.confirmed(
        plan,
        `Remove ${id} from ${where}?`,
        'pub remove takes its declaration out of pubspec.yaml and resolves the lock again without it.',
        'Remove',
      )
    ) {
      await this.apply(`Removing ${id}`, plan);
    }
  }

  private async update(
    ids: readonly string[],
    projectUris: readonly string[],
    lockOnly: boolean,
  ): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const plan = planUpdate(this.changeContext(), { ids, lockOnly, projectUris });
    const title =
      ids.length === 1
        ? `Updating ${ids[0] ?? ''}`
        : `Updating ${formatCount(ids.length, 'package')}`;

    if (
      await this.confirmed(
        plan,
        `${title.replace('Updating', 'Update')}?`,
        lockOnly
          ? 'Update all moves each lock within its constraint (pub upgrade, one package at a time) and writes no constraint.'
          : 'An update within the constraint moves only the lock (pub upgrade); one past it writes ^version (pub add).',
        'Update',
      )
    ) {
      await this.apply(title, plan);
    }
  }

  private async consolidate(ids: readonly string[], projectUris: readonly string[]): Promise<void> {
    if (!(await this.changeGate())) {
      return;
    }

    const plan = planConsolidate(this.changeContext(), { ids, projectUris });
    const title =
      ids.length === 1
        ? `Consolidating ${ids[0] ?? ''}`
        : `Consolidating ${formatCount(ids.length, 'package')}`;

    if (
      await this.confirmed(
        plan,
        `${title.replace('Consolidating', 'Consolidate')}?`,
        'Where a constraint allows the version, only the lock moves (pub upgrade); where it does not, the constraint is raised to ^version (pub add). Nothing is lowered.',
        'Consolidate',
      )
    ) {
      await this.apply(title, plan);
    }
  }

  /** Asks before a plan that would run pub; a plan with nothing to run needs no answer. */
  private confirmed(plan: Plan, question: string, what: string, action: string): Promise<boolean> {
    return plan.steps.length === 0
      ? Promise.resolve(true)
      : this.dependencies.ui.confirm(
          question,
          `${formatCount(plan.steps.length, 'command')} will run. ${what}${PackageManagerViewProvider.sharedNote(plan)} ${PUB_EFFECTS}`,
          action,
        );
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
    const dart = this.dartStatuses.get('dart');
    const flutter = this.dartStatuses.get('flutter');
    let outcome: Awaited<ReturnType<typeof runPlan>> = { notRun: 0, results: [] };

    if (runs) {
      this.operationTitles.push(title);
      await this.postState();
    }

    try {
      if (runs) {
        this.changeCredentials = await this.dependencies.readCredentials(
          vscode.workspace.isTrusted,
        );
        outcome = await ui.withProgress(
          title,
          (cancelled) =>
            this.queue.run(() =>
              runPlan(plan, {
                cancelled,
                directoryOf: (project) =>
                  vscode.Uri.joinPath(vscode.Uri.parse(project.uri), '..').fsPath,
                executables: {
                  ...(dart?.available ? { dart: dart.executable } : {}),
                  ...(flutter?.available && flutter.flutter
                    ? { flutter: { executable: flutter.executable, root: flutter.flutter.root } }
                    : {}),
                },
                log: (text) => this.log(text),
                readPubspec: this.dependencies.readPubspec,
                readWorkspace: async () => {
                  const read = await discoverProjects(this.dependencies.files, {
                    defaultRoute: defaultRepositoryOf(this.dependencies.environment()),
                    trusted: vscode.workspace.isTrusted,
                  });

                  return { ...read, projects: this.withBlocks(read.projects) };
                },
                run: redactingRunner(this.dependencies.run, (text) => this.redactPubOutput(text)),
              }),
            ),
          offerCancel(plan.steps.length),
        );
      }
    } finally {
      if (runs) {
        this.operationTitles.pop();
        this.changeCredentials = undefined;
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
   * Asks each repository about every package it may be asked about, OSV about each locked version
   * of the packages pub.dev hosts and a third-party repository for its own advisories, in the
   * background. A newer refresh supersedes it. Only a trusted workspace reaches OSV or a
   * repository's advisories, and a package routed to another repository than pub.dev goes to
   * neither OSV nor pub.dev.
   */
  private async runChecks(generation: number, trusted: boolean): Promise<void> {
    this.checksController?.abort();
    const controller = new AbortController();
    this.checksController = controller;
    const { signal } = controller;
    const { osv, repositories } = this.dependencies;
    const isCurrent = (): boolean => generation === this.refreshGeneration && !signal.aborted;
    const onProgress = (): void => this.statePoster.schedule();
    const asked = planLookups(this.discovery, this.lookups);
    const queries = planAudits(this.projects, this.discovery, this.audits, trusted);

    this.checking = asked.length > 0 || queries.length > 0;
    this.statePoster.schedule();

    try {
      await Promise.all([
        checkPackages(
          {
            isCurrent,
            listing: (route, abort) => repositories.listing(route.url, route.name, abort),
            lookups: this.lookups,
            onProgress,
            signal,
          },
          asked,
        ),
        auditPackages(
          {
            advisory: (id, abort) => osv.advisory(id, abort),
            audits: this.audits,
            isCurrent,
            onProgress,
            query: (batch, abort) => osv.query(batch, abort),
            signal,
          },
          queries,
        ),
      ]);

      // A repository's own advisories wait for its listing, which says whether it serves any.
      await checkRepositoryAdvisories(
        {
          advisories: (route, abort) => repositories.advisories(route.url, route.name, abort),
          audits: this.audits,
          isCurrent,
          onProgress,
          signal,
        },
        planRepositoryAdvisories(this.projects, this.discovery, this.lookups, this.audits, trusted),
      );
    } catch (error) {
      if (!isAbortError(error)) {
        this.log(`The background checks failed: ${toErrorMessage(error)}`);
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
      defaultRepository: this.defaultRoute.summary,
      includePrerelease: this.includePrerelease,
      ...(operation ? { operation } : {}),
      lookupInProgress:
        this.checking || [...this.lookups.values()].some((lookup) => lookup.status === 'pending'),
      packages: this.holds.mark(this.installedPackages(), this.shareGroup),
      projects: this.projects,
      sources: buildSources({
        accessProblem: (url) => this.dependencies.repositories.accessProblem(url),
        credentials: this.credentials,
        defaultRoute: this.defaultRoute,
        discovery: this.discovery,
        trusted: vscode.workspace.isTrusted,
      }),
      status: this.status,
      trusted: vscode.workspace.isTrusted,
      warnings:
        this.status === 'error'
          ? ['Package information could not be loaded. See the output channel for details.']
          : [
              ...this.discovery.warnings,
              ...(this.defaultRoute.kind === 'refused' ? [this.defaultRoute.reason] : []),
            ],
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
   * Where a package is asked about: the repository its declarations route to, else, for a name no
   * project declares, the default repository. A declared package that routes nowhere is not asked
   * at all, and neither is the default asked about a name every declaration sends elsewhere, since
   * that name may be private.
   */
  private routeFor(
    id: string,
  ): { readonly notes: string[]; readonly route: RepositoryRoute } | { readonly reason: string } {
    const declared = this.installedPackages().find((entry) => entry.id === id);
    const routes = this.discovery.routes.get(id) ?? [];

    if (declared) {
      const [route, ...others] = routes;

      if (!route) {
        return {
          reason:
            declared.lookupMessage ??
            declared.installs.find((install) => install.skippedReason)?.skippedReason ??
            `${id} is not looked up.`,
        };
      }

      return {
        notes:
          others.length > 0
            ? [
                `Asked of ${route.host}. Other projects take a package of this name from ${[...new Set(others.map((other) => other.host))].join(', ')}, which may be another package.`,
              ]
            : [],
        route,
      };
    }

    if (this.defaultRoute.kind === 'refused') {
      return { reason: this.defaultRoute.reason };
    }

    return {
      notes: [],
      route: {
        host: this.defaultRoute.host,
        kind: 'repository',
        name: id,
        url: this.defaultRoute.url,
      },
    };
  }

  /**
   * Browse: when the default repository is pub.dev, the names in pub.dev's completion data are
   * searched on this machine, so nothing typed is sent anywhere, and a name typed exactly is looked
   * up too. Any other default repository has no search in the specification, and pub.dev is not
   * asked while `PUB_HOSTED_URL` says otherwise, so then only the exact name is looked up.
   */
  private async search(requestId: number, query: string, skip: number): Promise<void> {
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
    const name = query.trim();
    const reply = (
      results: readonly SearchResultItem[],
      errors: readonly string[],
      options: { readonly hasMore?: boolean; readonly notes?: readonly string[] } = {},
    ): Promise<void> =>
      this.post({
        append: skip > 0,
        errors,
        hasMore: options.hasMore ?? false,
        notes: options.notes ?? [],
        requestId,
        results,
        type: 'searchResults',
      });

    if (!name) {
      await reply([], []);
      return;
    }

    if (this.status !== 'ready') {
      await reply([], [NOT_READY]);
      return;
    }

    const { repositories } = this.dependencies;
    const errors: string[] = [];
    const notes: string[] = [];
    const installed = this.installedPackages();
    const item = (id: string, listing?: Listing): SearchResultItem => {
      const known = installed.find((entry) => entry.id === id);
      const latest = listing?.latest;
      const description = listing?.versions.find((entry) => entry.version === latest)?.description;

      return {
        id,
        installedProjects: [...new Set(known?.installs.map((install) => install.projectName))],
        installedVersions: [
          ...new Set(
            known?.installs.flatMap((install) => (install.locked ? [install.locked] : [])),
          ),
        ],
        ...(description ? { description } : {}),
        ...(latest ? { latest } : {}),
      };
    };

    try {
      let names: readonly string[] = [];
      let hasMore = false;

      if (this.defaultRoute.kind === 'url' && isPubDev(this.defaultRoute.url)) {
        try {
          const page = searchNames(
            await repositories.completionNames(controller.signal),
            name,
            skip,
            PAGE,
          );

          names = page.names;
          hasMore = page.hasMore;
          notes.push(
            'Names are searched on this machine, in pub.dev’s list of its most used packages; a package outside it is found by typing its exact name.',
          );
        } catch (error) {
          if (isAbortError(error)) {
            throw error;
          }

          errors.push(`pub.dev’s package names could not be read: ${toErrorMessage(error)}`);
        }
      } else {
        notes.push(
          'The default repository has no search, so only a package with exactly this name is looked up.',
        );
      }

      const exact =
        skip === 0 && isValidPackageName(name)
          ? await this.lookUpExact(name, controller.signal, errors, notes)
          : undefined;
      const results = [
        ...(exact ? [item(name, exact)] : []),
        ...names
          .filter((candidate) => !exact || candidate !== name)
          .map((candidate) => item(candidate)),
      ];

      await reply(results, errors, { hasMore, notes });
    } catch (error) {
      if (!isAbortError(error)) {
        await reply([], [toErrorMessage(error)]);
      }
    }
  }

  /** The listing of a name typed exactly, from where `routeFor` says, or why there is none. */
  private async lookUpExact(
    name: string,
    signal: AbortSignal,
    errors: string[],
    notes: string[],
  ): Promise<Listing | undefined> {
    const target = this.routeFor(name);

    if ('reason' in target) {
      notes.push(target.reason);
      return undefined;
    }

    try {
      return await this.dependencies.repositories.listing(
        target.route.url,
        target.route.name,
        signal,
      );
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }

      if (!(error instanceof NotFoundError)) {
        errors.push(toErrorMessage(error));
      }

      return undefined;
    }
  }

  /**
   * A package's details, asked of its repository when it is opened, with pub.dev's score for one of
   * pub.dev's own. What was found is kept for the Installed list too: the description, a
   * discontinued mark and which versions are retracted.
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
    const fail = (error: string): Promise<void> =>
      this.post({ error, requestId, type: 'packageDetails' });

    if (this.status !== 'ready') {
      return fail(NOT_READY);
    }

    const target = this.routeFor(id);

    if ('reason' in target) {
      return fail(target.reason);
    }

    const installed = this.installedPackages().some((entry) => entry.id === id);
    const key = lookupKeyOf(target.route);

    if (installed && !this.lookups.has(key)) {
      this.lookups.set(key, { status: 'pending' });
      this.statePoster.schedule();
    }

    try {
      const { repositories } = this.dependencies;
      const { route } = target;
      const listing = await repositories.listing(route.url, route.name, signal);
      // The score is a bonus, and pub.dev's alone: without it the details still show.
      const score = isPubDev(route.url)
        ? await repositories.score(route.name, signal).catch((error: unknown) => {
            if (isAbortError(error)) {
              throw error;
            }

            this.log(`The score of ${id} could not be read: ${toErrorMessage(error)}`);
            return undefined;
          })
        : undefined;

      if (installed) {
        this.lookups.set(key, { listing, status: 'found' });
      }

      await this.post({
        details: describePackage(
          {
            id,
            listing,
            name: id,
            notes: target.notes,
            repository: route.host,
            ...(score ? { score } : {}),
          },
          version,
          this.includePrerelease,
        ),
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

      if (installed) {
        this.lookups.set(
          key,
          error instanceof NotFoundError
            ? { message, status: 'notFound' }
            : { message, status: 'failed' },
        );
      }

      await fail(message);
    } finally {
      this.statePoster.schedule();
    }
  }

  /** The output channel, with the user's token values taken out of anything written to it. */
  private log(text: string): void {
    this.output.appendLine(this.redact(text));
  }

  /** Text with every token value the user's file holds, now or at the last refresh, taken out. */
  private redact(text: string): string {
    const redacted = this.credentials.redact(text);

    return this.changeCredentials ? this.changeCredentials.redact(redacted) : redacted;
  }

  /** pub's output, as `redact`, or not at all when either reading could not read the file whole. */
  private redactPubOutput(text: string): string {
    const redacted = this.credentials.redactPubOutput(text);

    return this.changeCredentials ? this.changeCredentials.redactPubOutput(redacted) : redacted;
  }

  /** Only a file the host listed as a project: a message never names a file to open by itself. */
  private async openKnownFile(uri: string): Promise<void> {
    if (this.projects.some((candidate) => candidate.uri === uri)) {
      await this.dependencies.ui.openFile(vscode.Uri.parse(uri));
    }
  }
}
