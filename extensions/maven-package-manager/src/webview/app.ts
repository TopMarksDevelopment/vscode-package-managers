import { renderNamedNotice } from '../../../../src/family/webview/nameList';
import type { HostBridge } from '../../../../src/family/webview/bootstrap';
import {
  createTabStripState,
  DetailsFocus,
  notice,
  preserveViewState,
  renderTabStrip,
} from '../../../../src/family/webview/chrome';
import type { TabDefinition } from '../../../../src/family/webview/chrome';
import { formatCount } from '../../../../src/family/text';
import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';
import { bindDisclosure, createDisclosureState } from '../../../../src/family/webview/disclosure';
import {
  renderSourceFilesNote,
  SOURCE_FILES_NOTE,
} from '../../../../src/family/webview/sourceList';
import { button, el } from '../../../../src/family/webview/dom';
import {
  heldReason,
  pruneSelection,
  renderHoldControl,
  renderRowSelect,
  renderSelectionActions,
  withHoldControl,
} from '../../../../src/family/webview/selection';
import { applyDetailsAnswer, applySearchAnswer } from '../../../../src/family/webview/requests';
import type {
  DetailsState as SharedDetailsState,
  SearchState as SharedSearchState,
} from '../../../../src/family/webview/requests';
import type { CommonUiState, UiChanges } from '../../../../src/family/webview/shell';
import {
  applyUiChanges,
  createDebouncer,
  createFiltersReporter,
  createToolbar,
  filtersToggleChanges,
  filtersToggleState,
  initialProjectSelection,
  readPersistedUi,
  renderListHeading,
  renderLoadingRow,
  renderLoadingRows,
  renderPrereleaseToggle,
  renderProjectFilter,
  renderStatusNotices,
  renderTabPanel,
  renderVulnerabilityBanner,
  setProjectsSelected,
  setSearchPlaceholder,
  setToolbarVisibility,
} from '../../../../src/family/webview/shell';
import { parseCoordinate } from '../shared/coordinates';
import type {
  ExtensionToWebviewMessage,
  PackageTab,
  WebviewToExtensionMessage,
} from '../shared/messages';
import type {
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  SearchResultItem,
} from '../shared/model';
import { renderDetails } from './details';
import { consolidating, renderInstalledList, renderSearchResults } from './lists';
import type { ListKind } from './lists';
import { hasOpenButton, renderMavenSources } from './sources';

export type Tab = PackageTab;

const TABS: readonly TabDefinition<Tab>[] = [
  { id: 'browse', label: 'Browse' },
  { id: 'installed', label: 'Installed' },
  { id: 'vulnerable', label: 'Vulnerable' },
  { id: 'updates', label: 'Updates' },
  { id: 'consolidate', label: 'Consolidate' },
  { id: 'sources', label: 'Sources' },
];

export type PersistedUiState = CommonUiState<Tab>;

export type WebviewHost = HostBridge<WebviewToExtensionMessage, PersistedUiState>;

type SearchState = SharedSearchState<SearchResultItem>;
type DetailsState = SharedDetailsState<PackageDetails>;

const DEFAULT_TAB: Tab = 'installed';

export const UNTRUSTED =
  'The workspace is not trusted. Its POMs are read, and the parent POMs and BOMs they name are fetched as data from Maven Central, or the mirror and repositories your own settings name, as in a trusted one, and so are the versions of each artifact. Nothing is run, no credential is sent, and nothing is sent to the advisory database. Trust this workspace to change its pom.xml files.';

/**
 * Said above every list that speaks of updates or vulnerabilities, and in its empty state, because
 * none of them can be read as covering what Maven resolves (M3): Maven has no lockfile, so which
 * version of a dependency's own dependencies is used is known only by running its resolver.
 */
export const DIRECT_ONLY =
  'Direct and managed dependencies only: transitive dependencies, which many advisories reach (Log4Shell among them), are not checked, because which of their versions is used is decided when Maven builds.';

/**
 * The Maven package manager webview. It renders host-computed state and sends intent messages;
 * request ids ensure a slow response for an older lookup or artifact never replaces a newer one. It
 * validates nothing for the host: the host checks every message it is sent.
 */
export class PackageManagerApp {
  private readonly body: HTMLElement;
  private details: DetailsState | undefined;
  private readonly detailsFocus = new DetailsFocus();
  private readonly disclosures = createDisclosureState();
  private readonly filters: HTMLElement;
  private readonly input: HTMLInputElement;
  private nextRequestId = 1;
  private readonly reportFilters: ReturnType<typeof createFiltersReporter>;
  private search: SearchState | undefined;
  private selection = new Set<string>();
  /** The artifacts chosen on Updates; checked against the list each time it is drawn. */
  private chosenUpdates = new Set<string>();
  /** The version Install would set in the details, chosen from what Central lists. */
  private version: string | undefined;
  private readonly searchAfterPause = createDebouncer();
  private state: PackageManagerState | undefined;
  private readonly tabStrip = createTabStripState();
  private readonly toolbar: HTMLElement;
  private ui: PersistedUiState;

  public constructor(
    private readonly root: HTMLElement,
    private readonly host: WebviewHost,
    private readonly options: { readonly searchDelayMs?: number } = {},
  ) {
    this.ui = readPersistedUi(host.getState(), TABS, DEFAULT_TAB);
    const { filters, input, toolbar } = createToolbar(this.ui.query, () => this.onQueryInput());
    this.input = input;
    this.reportFilters = createFiltersReporter((state) =>
      host.post({ ...state, type: 'filtersState' }),
    );
    this.filters = filters;
    this.toolbar = toolbar;
    this.body = el('div', {});
    this.root.replaceChildren(this.toolbar, this.body);
    this.render();
  }

  public handleMessage(message: unknown): void {
    if (typeof message !== 'object' || message === null || !('type' in message)) {
      return;
    }

    const typed = message as ExtensionToWebviewMessage;

    switch (typed.type) {
      case 'state':
        this.onState(typed.state);
        return;
      case 'showTab':
        if (TABS.some((tab) => tab.id === typed.tab)) {
          this.selectTab(typed.tab);
        }

        return;
      case 'setFilters':
        this.setFiltersShown(typed.shown);
        return;
      case 'searchResults': {
        const next = applySearchAnswer(this.search, typed);

        if (next) {
          this.search = next;
          this.render();
        }

        return;
      }
      case 'packageDetails': {
        const next = applyDetailsAnswer(this.details, typed);

        if (next) {
          this.details = next;
          this.render();
        }
      }
    }
  }

  /** Whether a change can be made now, and the one reason to show when it cannot. */
  private get change(): ChangeState {
    const state = this.state;

    if (!state?.trusted) {
      return { reason: 'Trust this workspace to change its pom.xml files.', writable: false };
    }

    return state.operation
      ? { busy: true, reason: 'Wait for the current change to finish.', writable: false }
      : { writable: true };
  }

  private installed(id: string | undefined): InstalledPackage | undefined {
    return id === undefined ? undefined : this.state?.packages.find((entry) => entry.id === id);
  }

  private onState(state: PackageManagerState): void {
    const previous = this.state;
    this.state = state;
    const knownProjects = new Set(state.projects.map((project) => project.uri));
    const becameReady = previous?.status !== 'ready' && state.status === 'ready';

    if (
      this.ui.projectFilter &&
      !knownProjects.has(this.ui.projectFilter) &&
      state.status === 'ready'
    ) {
      this.updateUi({ projectFilter: '' });
    }

    // A restored view reopens the package it had open, once the host can answer.
    if (!this.details && this.ui.selectedId && becameReady) {
      this.openPackage(this.ui.selectedId);
    }

    if (this.ui.tab === 'browse' && this.ui.query.trim() && becameReady && !this.search) {
      this.runSearch();
    }

    this.render();
  }

  private render(): void {
    preserveViewState(this.root, () => {
      this.updateToolbar();
      this.body.replaceChildren(
        this.renderTabs(),
        ...this.renderNotices(),
        renderTabPanel(this.ui.tab, this.renderContent()),
      );
    });
  }

  private updateToolbar(): void {
    const browsing = this.ui.tab === 'browse';
    const detailing = this.details !== undefined;

    setToolbarVisibility(this.toolbar, this.ui.tab, detailing, this.ui.filtersHidden);
    setSearchPlaceholder(
      this.input,
      browsing
        ? 'Search Maven Central, or enter groupId:artifactId'
        : 'Filter by group or artifact',
    );
    const picker = browsing
      ? undefined
      : renderProjectFilter(this.state?.projects ?? [], this.ui.projectFilter, (uri) => {
          this.updateUi({ projectFilter: uri });
          this.render();
        });

    this.filters.replaceChildren(
      ...(picker ? [picker] : []),
      renderPrereleaseToggle(this.state?.includePrerelease ?? false, (includePrerelease) =>
        this.host.post({ includePrerelease, type: 'setIncludePrerelease' }),
      ),
    );
    this.reportFilters(filtersToggleState(this.ui.tab, detailing, this.ui.filtersHidden));
  }

  private renderTabs(): HTMLElement {
    const packages = this.state?.packages ?? [];

    return renderTabStrip(
      TABS,
      this.ui.tab,
      {
        installed: packages.filter((entry) => this.scopedInstalls(entry).length > 0).length,
        consolidate: packages.filter((entry) => this.needsConsolidating(entry)).length,
        updates: packages.filter((entry) => this.hasUpdate(entry)).length,
        vulnerable: packages.filter((entry) => this.isVulnerable(entry)).length,
      },
      (tab) => this.selectTab(tab),
      this.tabStrip,
    );
  }

  private renderNotices(): HTMLElement[] {
    const state = this.state;

    return renderStatusNotices(
      {
        detailing: this.details !== undefined,
        discovering: 'Reading pom.xml files...',
        tab: this.ui.tab,
        untrusted: UNTRUSTED,
        state: state && {
          failed: state.status === 'error',
          loading: state.status === 'loading',
          lookup:
            state.lookupInProgress && this.ui.tab !== 'browse'
              ? `Checking ${state.lookupPlace} for updates${state.trusted ? ' and OSV for vulnerabilities' : ''}...`
              : undefined,
          operation: state.operation,
          trusted: state.trusted,
          warnings: state.warnings,
        },
      },
      state && this.ui.tab !== 'vulnerable' ? this.renderBanner(state) : undefined,
    );
  }

  /** On every list tab but Vulnerable, which already lists them. Never dismissed. */
  private renderBanner(state: PackageManagerState): HTMLElement | undefined {
    const vulnerable = state.packages.filter((entry) =>
      entry.installs.some((install) => install.vulnerabilities.length > 0),
    );

    return renderVulnerabilityBanner(
      vulnerable.length,
      vulnerable.some(
        (entry) => entry.highestSeverity === 'critical' || entry.highestSeverity === 'high',
      ),
      ['declared artifact', 'declared artifacts'],
      () => this.selectTab('vulnerable'),
    );
  }

  private renderContent(): HTMLElement {
    const state = this.state;

    if (!state || state.status === 'loading') {
      return renderLoadingRows();
    }

    if (this.details) {
      return this.renderOpenDetails(state, this.details);
    }

    if (this.ui.tab === 'sources') {
      return this.renderSourcesTab(state);
    }

    return this.ui.tab === 'browse' ? this.renderBrowse() : this.renderList(state, this.ui.tab);
  }

  private note(key: string): ReturnType<typeof bindDisclosure> {
    return bindDisclosure(this.disclosures, key, () => this.render());
  }

  /**
   * Where POMs and versions come from. Reading only: the settings are the user's, and the
   * extension never writes them. The warning about what Open shows is drawn when, and only when, a
   * row has an Open.
   */
  private renderSourcesTab(state: PackageManagerState): HTMLElement {
    const files = hasOpenButton(state.sources)
      ? renderSourceFilesNote({ ...this.note(SOURCE_FILES_NOTE) })
      : undefined;

    return el(
      'div',
      {},
      renderListHeading(
        formatCount(state.sources.length, 'source'),
        files ? el('span', { className: 'heading-actions' }, files.button) : undefined,
      ),
      files?.panel,
      renderMavenSources(state.sources, {
        openSettings: (file) => this.host.post({ file, type: 'openSettings' }),
      }),
    );
  }

  private renderOpenDetails(state: PackageManagerState, details: DetailsState): HTMLElement {
    const installed = this.installed(details.id);
    const [groupId = '', artifactId = ''] = details.id.split(':');
    const change = this.change;
    const reason = titleReason(change) ?? change.reason;
    const scoped = installed ? this.scopedInstalls(installed) : [];
    const hold =
      scoped.length > 0
        ? renderHoldControl({
            disabled: false,
            id: details.id,
            installs: scoped,
            onHold: (held) =>
              this.host.post({
                held,
                id: details.id,
                projectUris: [...new Set(scoped.map((install) => install.projectUri))],
                type: 'setHold',
              }),
          })
        : undefined;
    const version =
      this.version ??
      scoped.find((install) => install.updateVersion)?.updateVersion ??
      details.data?.release ??
      details.data?.versions[0]?.version;

    const section = renderDetails(
      {
        advisoriesOpen: this.disclosures.isOpen('advisories'),
        artifactId,
        central: {
          loading: details.loading,
          place: state.lookupPlace,
          ...(details.data ? { data: details.data } : {}),
          ...(details.error ? { error: details.error } : {}),
        },
        groupId,
        id: details.id,
        installs: scoped,
        projects: state.projects,
        selection: this.selection,
        writable: change.writable,
        ...(reason ? { readOnlyReason: reason } : {}),
        ...(version ? { version } : {}),
      },
      {
        back: () => this.detailsFocus.leave(this.root, () => this.closeDetails()),
        install: (projectUris) => {
          if (version) {
            this.host.post({ id: details.id, projectUris, type: 'installPackage', version });
          }
        },
        open: (uri, line) => this.host.post({ type: 'openFile', uri, ...(line ? { line } : {}) }),
        selectProjects: (projectUris, selected) => {
          setProjectsSelected(this.selection, projectUris, selected);
          this.render();
        },
        selectVersion: (chosen) => {
          this.version = chosen;
          this.render();
        },
        uninstall: (projectUris) =>
          this.host.post({ id: details.id, projectUris, type: 'uninstallPackage' }),
        toggleAdvisories: () => {
          this.disclosures.toggle('advisories');
          this.render();
        },
      },
    );

    return withHoldControl(section, hold);
  }

  private renderList(state: PackageManagerState, kind: ListKind): HTMLElement {
    const container = el('div', {});

    if (state.projects.length === 0) {
      container.append(notice('No pom.xml was found in this workspace.'));
      return container;
    }

    container.append(...this.renderProjectProblems(state));
    const query = this.ui.query.trim().toLowerCase();
    const packages = state.packages
      .filter(
        (entry) =>
          entry.id.toLowerCase().includes(query) &&
          this.scopedInstalls(entry).length > 0 &&
          (kind !== 'updates' || this.hasUpdate(entry)) &&
          (kind !== 'vulnerable' || this.isVulnerable(entry)) &&
          (kind !== 'consolidate' || this.needsConsolidating(entry)),
      )
      // A held install reads as one that cannot be changed, so every list action leaves it.
      .map(withHeldBlocked);
    const unchecked = this.uncheckedArtifacts(state, kind);

    // Above the list and its empty state alike, so no tab reads as covering transitive dependencies.
    container.append(el('p', { className: 'summary' }, DIRECT_ONLY));

    if (kind === 'consolidate') {
      for (const entry of state.packages) {
        if (
          entry.consolidation?.kind === 'unavailable' &&
          this.scopedInstalls(entry).length > 0 &&
          entry.id.toLowerCase().includes(query)
        ) {
          container.append(notice(`${entry.id}: ${entry.consolidation.reason}`, 'warning'));
        }
      }
    }

    if (unchecked.length > 0) {
      container.append(
        renderNamedNotice(
          {
            after: '.',
            before: `${formatCount(unchecked.length, 'artifact was', 'artifacts were')} not checked for ${kind === 'updates' ? 'updates' : 'vulnerabilities'}: `,
            key: `unchecked-${kind}`,
            names: unchecked,
          },
          'warning',
        ),
      );
    }

    if (packages.length === 0) {
      container.append(
        notice(
          emptyMessage(kind, {
            checking: state.lookupInProgress,
            filtered: query.length > 0,
            unchecked: unchecked.length,
            unscoped: state.packages.filter((entry) => this.scopedInstalls(entry).length > 0)
              .length,
          }),
        ),
      );
      return container;
    }

    container.append(
      ...this.renderHeading(packages, kind),
      renderInstalledList(
        packages,
        kind,
        (install) => this.inProjectScope(install),
        {
          consolidatePackages: (ids, projectUris) =>
            this.host.post({ ids, projectUris, type: 'consolidatePackages' }),
          openPackage: (id) => this.detailsFocus.enter(this.root, () => this.openPackage(id)),
          updatePackages: (ids, projectUris) =>
            this.host.post({ ids, projectUris, type: 'updatePackages' }),
        },
        this.change,
        kind === 'updates' ? (entry) => this.renderChoice(entry) : undefined,
      ),
    );

    return container;
  }

  /** A row's tick box on Updates, for an artifact Update all would move; none for a held one. */
  private renderChoice(entry: InstalledPackage): HTMLElement | undefined {
    const movable = this.scopedInstalls(entry).some(
      (install) => install.updateVersion && !install.changeBlockedReason,
    );

    return movable
      ? renderRowSelect(
          entry.id,
          this.chosenUpdates.has(entry.id),
          (checked) => this.chooseUpdates([entry.id], checked),
          !this.change.writable,
          entry.artifactId,
        )
      : undefined;
  }

  private chooseUpdates(ids: readonly string[], selected: boolean): void {
    for (const id of ids) {
      if (selected) {
        this.chosenUpdates.add(id);
      } else {
        this.chosenUpdates.delete(id);
      }
    }

    this.render();
  }

  /**
   * The list's heading, with Update all or Consolidate all on those tabs. Each acts on what can be
   * moved; what cannot says why on its own row, and a button with nothing to move is disabled and
   * the list says so.
   */
  private renderHeading(packages: readonly InstalledPackage[], kind: ListKind): HTMLElement[] {
    if (kind !== 'updates' && kind !== 'consolidate') {
      return [renderListHeading(formatCount(packages.length, 'package'))];
    }

    const change = this.change;
    const marked = packages.flatMap((entry) =>
      kind === 'updates'
        ? this.scopedInstalls(entry).filter((install) => install.updateVersion)
        : consolidating(entry, this.scopedInstalls(entry)),
    );
    const movable = marked.filter((install) => !install.changeBlockedReason);
    const label = kind === 'updates' ? 'Update all' : 'Consolidate all';
    const ids = packages
      .filter((entry) => movable.some((install) => entry.installs.includes(install)))
      .map((entry) => entry.id);
    const projectUris = [...new Set(movable.map((install) => install.projectUri))];
    const movableIn = (chosen: readonly string[]): string[] => [
      ...new Set(
        movable
          .filter((install) =>
            packages.some((entry) => chosen.includes(entry.id) && entry.installs.includes(install)),
          )
          .map((install) => install.projectUri),
      ),
    ];

    if (kind === 'updates') {
      this.chosenUpdates = pruneSelection(this.chosenUpdates, ids);
    }

    const nothing = `${label} has nothing it can move: the reason is on each row.`;

    return [
      renderListHeading(
        formatCount(packages.length, kind === 'updates' ? 'update' : 'package'),
        el(
          'span',
          { className: 'heading-actions' },
          ...(kind === 'updates'
            ? renderSelectionActions({
                choosable: ids,
                disabled: !change.writable,
                onSelect: (chosen, selected) => this.chooseUpdates(chosen, selected),
                onUpdateSelected: (chosen) =>
                  this.host.post({
                    ids: chosen,
                    projectUris: movableIn(chosen),
                    type: 'updatePackages',
                  }),
                selected: this.chosenUpdates,
              })
            : []),
          button(
            label,
            () =>
              this.host.post({
                ids,
                projectUris,
                type: kind === 'updates' ? 'updatePackages' : 'consolidatePackages',
              }),
            {
              disabled: !change.writable || movable.length === 0,
              key: kind === 'updates' ? 'update-all' : 'consolidate-all',
              title: titleReason(change) ?? (movable.length === 0 ? nothing : undefined),
            },
          ),
        ),
      ),
      ...(change.writable && movable.length === 0 ? [notice(nothing)] : []),
    ];
  }

  /** A POM that could not be read at all says so above the list, with its reason. */
  private renderProjectProblems(state: PackageManagerState): HTMLElement[] {
    return state.projects
      .filter(
        (project) =>
          project.problem !== undefined &&
          (!this.ui.projectFilter || project.uri === this.ui.projectFilter),
      )
      .map((project) =>
        notice(`${project.relativePath} is not read. ${project.problem ?? ''}`, 'warning'),
      );
  }

  /**
   * The artifacts whose installs in scope could not be checked for what this tab is about, so the
   * tab never reads as a clean bill of health for them.
   */
  private uncheckedArtifacts(state: PackageManagerState, kind: ListKind): string[] {
    if (kind === 'installed' || kind === 'consolidate') {
      return [];
    }

    return state.packages
      .filter((entry) =>
        this.scopedInstalls(entry).some((install) =>
          kind === 'updates' ? install.updateGap : (install.vulnerabilityGap ?? install.updateGap),
        ),
      )
      .map((entry) => entry.id);
  }

  private renderBrowse(): HTMLElement {
    const container = el('div', {});
    const search = this.search;
    const query = this.ui.query.trim();

    for (const error of search?.errors ?? []) {
      container.append(notice(error, 'error'));
    }

    if (!query) {
      container.append(
        notice(
          'Search Maven Central by name, such as guava, or look an artifact up by its coordinates, such as com.google.guava:guava. Only what you type here is sent.',
        ),
      );
      return container;
    }

    if (!search || (search.loading && search.results.length === 0)) {
      container.append(renderLoadingRow());
      return container;
    }

    if (search.results.length === 0) {
      if (search.errors.length === 0) {
        container.append(
          notice(
            parseCoordinate(query)
              ? `${this.state?.lookupPlace ?? 'Maven Central'} has no artifact with these coordinates.`
              : 'Maven Central has no artifact that matches that.',
          ),
        );
      }

      return container;
    }

    container.append(
      renderSearchResults(search.results, (id) =>
        this.detailsFocus.enter(this.root, () => this.openPackage(id)),
      ),
    );
    return container;
  }

  private selectTab(tab: Tab): void {
    this.details = undefined;
    this.disclosures.reset();
    this.updateUi({ selectedId: undefined, tab });

    if (tab === 'browse' && this.ui.query.trim() && !this.search) {
      this.runSearch();
    }

    this.render();
  }

  private onQueryInput(): void {
    this.updateUi({ filtersHidden: undefined, query: this.input.value });

    if (this.ui.tab !== 'browse') {
      this.render();
      return;
    }

    this.searchAfterPause(() => {
      this.details = undefined;
      this.runSearch();
    }, this.options.searchDelayMs ?? 300);
  }

  /** Asks the host about what is in the box: the host decides whether it is coordinates or words to search for. */
  private runSearch(): void {
    const query = this.ui.query.trim();
    const requestId = this.nextRequestId++;

    if (!query) {
      this.search = undefined;
      this.render();
      return;
    }

    this.search = { errors: [], hasMore: false, loading: true, requestId, results: [] };
    this.host.post({ query, requestId, type: 'search' });
    this.render();
  }

  private openPackage(id: string): void {
    const requestId = this.nextRequestId++;

    const installed = this.installed(id);
    this.selection = initialProjectSelection(
      installed ? this.scopedInstalls(installed).map((install) => install.projectUri) : [],
      this.ui.projectFilter,
      this.state?.projects ?? [],
    );
    this.version = undefined;
    this.disclosures.reset();
    this.updateUi({ selectedId: id });
    this.details = { id, loading: true, requestId };
    this.host.post({ id, requestId, type: 'loadPackageDetails' });
    this.render();
  }

  private closeDetails(): void {
    this.details = undefined;
    this.updateUi({ selectedId: undefined });
    this.render();
  }

  private isVulnerable(entry: InstalledPackage): boolean {
    return this.scopedInstalls(entry).some((install) => install.vulnerabilities.length > 0);
  }

  private needsConsolidating(entry: InstalledPackage): boolean {
    return consolidating(entry, this.scopedInstalls(entry)).length > 0;
  }

  private hasUpdate(entry: InstalledPackage): boolean {
    return this.scopedInstalls(entry).some((install) => install.updateVersion);
  }

  private scopedInstalls(entry: InstalledPackage): PackageInstall[] {
    return entry.installs.filter((install) => this.inProjectScope(install));
  }

  private inProjectScope(install: PackageInstall): boolean {
    return !this.ui.projectFilter || install.projectUri === this.ui.projectFilter;
  }

  /** Hiding forgets the filter text and nothing else; showing puts the caret in the search box. */
  private setFiltersShown(shown: boolean): void {
    const offered = filtersToggleState(
      this.ui.tab,
      this.details !== undefined,
      undefined,
    ).available;

    if (!offered || shown === (this.ui.filtersHidden !== true)) {
      return;
    }

    this.updateUi(filtersToggleChanges(!shown));
    this.input.value = this.ui.query;
    this.render();

    if (shown) {
      this.input.focus();
    }
  }

  private updateUi(changes: UiChanges<PersistedUiState>): void {
    this.ui = applyUiChanges(this.ui, changes);
    this.host.setState(this.ui);
  }
}

/**
 * What an empty list says. An empty Updates or Vulnerable tab only says all is well about what was
 * checked: while Central or OSV is still being asked it says so, and when some or all artifacts
 * could not be checked it says that instead of claiming a clean result. Every tab that speaks of
 * vulnerabilities says that what it checked is the direct and managed dependencies, above.
 */
function emptyMessage(
  kind: ListKind,
  context: {
    readonly checking: boolean;
    readonly filtered: boolean;
    readonly unchecked: number;
    readonly unscoped: number;
  },
): string {
  if (context.filtered) {
    return 'No packages match the filter.';
  }

  if (kind === 'installed') {
    return 'No dependencies were found.';
  }

  if (kind === 'consolidate') {
    return 'No artifact is declared at different versions in different projects.';
  }

  const about = kind === 'updates' ? 'updates' : 'vulnerabilities';

  if (context.checking) {
    return kind === 'updates' ? 'Checking for updates...' : 'Checking OSV for vulnerabilities...';
  }

  if (context.unchecked > 0 && context.unchecked >= context.unscoped) {
    return `No artifact could be checked for ${about}.`;
  }

  if (kind === 'updates') {
    return context.unchecked > 0
      ? 'All the artifacts that could be checked are up to date.'
      : 'All artifacts are up to date.';
  }

  return context.unchecked > 0
    ? 'No known vulnerabilities in the direct and managed dependencies that could be checked.'
    : 'No known vulnerabilities were reported for the direct and managed dependencies.';
}

/** A held install with the hold as its reason, so the list's actions and notes treat it as blocked. */
function withHeldBlocked(entry: InstalledPackage): InstalledPackage {
  return entry.installs.some((install) => install.held && !install.changeBlockedReason)
    ? {
        ...entry,
        installs: entry.installs.map((install) => {
          const reason = install.changeBlockedReason ? undefined : heldReason(install.held);
          return reason ? { ...install, changeBlockedReason: reason } : install;
        }),
      }
    : entry;
}
