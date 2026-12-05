import { renderNamedNotice } from '../../../../src/family/webview/nameList';
import type { HostBridge } from '../../../../src/family/webview/bootstrap';
import {
  DetailsFocus,
  notice,
  preserveViewState,
  createTabStripState,
  renderTabStrip,
} from '../../../../src/family/webview/chrome';
import type { TabDefinition } from '../../../../src/family/webview/chrome';
import { button, el } from '../../../../src/family/webview/dom';
import {
  allHeld,
  heldReason,
  pruneSelection,
  renderHoldControl,
  renderRowSelect,
  renderSelectionActions,
  withHoldControl,
} from '../../../../src/family/webview/selection';
import { bindDisclosure, createDisclosureState } from '../../../../src/family/webview/disclosure';
import {
  renderSourceFilesNote,
  SOURCE_FILES_NOTE,
} from '../../../../src/family/webview/sourceList';
import type { CommonUiState, UiChanges } from '../../../../src/family/webview/shell';
import {
  applyUiChanges,
  createDebouncer,
  createToolbar,
  createFiltersReporter,
  filtersToggleChanges,
  filtersToggleState,
  initialProjectSelection,
  readPersistedUi,
  renderListHeading,
  renderLoadingRow,
  renderLoadingRows,
  renderLoadMore,
  renderPrereleaseToggle,
  renderProjectFilter,
  renderStatusNotices,
  setToolbarVisibility,
  renderTabPanel,
  renderVulnerabilityBanner,
  scopeUris,
  setProjectsSelected,
  setSearchPlaceholder,
} from '../../../../src/family/webview/shell';
import { formatCount } from '../../../../src/family/text';
import type {
  ExtensionToWebviewMessage,
  PackageTab,
  WebviewToExtensionMessage,
} from '../shared/messages';
import { isInstallSection } from '../shared/messages';
import { isOffTarget } from '../shared/consolidation';
import type {
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  SearchResultItem,
} from '../shared/model';
import { renderDetails } from './details';
import type { PackageListKind } from '../../../../src/family/webview/packageList';
import { applyDetailsAnswer, applySearchAnswer } from '../../../../src/family/webview/requests';
import type {
  DetailsState as SharedDetailsState,
  SearchState as SharedSearchState,
} from '../../../../src/family/webview/requests';
import { renderPackageList, renderSearchResults } from './lists';
import { hasOpenButton, renderRegistrySources } from './sources';

export type Tab = PackageTab;

/** The Sources tab lists the registries `.npmrc` configures, which npm, pnpm and Yarn 1 all read. */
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

/**
 * The JavaScript package manager webview. It renders host-computed state and sends intent messages;
 * request ids ensure a slow response for an older search or package never replaces a newer one.
 */
export class PackageManagerApp {
  private readonly body: HTMLElement;
  private details: DetailsState | undefined;
  private installAlternativesOpen = false;
  private readonly filters: HTMLElement;
  private readonly detailsFocus = new DetailsFocus();
  private readonly disclosures = createDisclosureState();
  private readonly input: HTMLInputElement;
  private readonly reportFilters: ReturnType<typeof createFiltersReporter>;
  private nextRequestId = 1;
  private search: SearchState | undefined;
  private readonly searchAfterPause = createDebouncer();
  private selection = new Set<string>();
  /** The packages chosen on Updates; checked against the list each time it is drawn. */
  private chosenUpdates = new Set<string>();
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

  private onState(state: PackageManagerState): void {
    const previous = this.state;
    this.state = state;
    const knownProjects = new Set(state.projects.map((project) => project.uri));
    this.selection = new Set([...this.selection].filter((uri) => knownProjects.has(uri)));

    if (
      this.ui.projectFilter &&
      !knownProjects.has(this.ui.projectFilter) &&
      state.status === 'ready'
    ) {
      this.updateUi({ projectFilter: '' });
    }

    const prereleaseChanged =
      previous !== undefined && previous.includePrerelease !== state.includePrerelease;
    const becameReady = previous?.status !== 'ready' && state.status === 'ready';

    if (
      this.ui.tab === 'browse' &&
      this.ui.query.trim() &&
      (prereleaseChanged || (becameReady && !this.search))
    ) {
      this.runSearch(0);
    }

    if (this.details && prereleaseChanged) {
      this.requestDetails(this.details.id, undefined);
    } else if (!this.details && this.ui.selectedId && becameReady) {
      this.openPackage(this.ui.selectedId, this.ui.tab === 'browse' ? 'browse' : 'installed');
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
    setToolbarVisibility(
      this.toolbar,
      this.ui.tab,
      this.details !== undefined,
      this.ui.filtersHidden,
    );
    setSearchPlaceholder(this.input, browsing ? 'Search npm packages' : 'Filter packages');

    const picker = browsing ? undefined : this.renderProjectSelect();

    this.filters.replaceChildren(
      ...(picker ? [picker] : []),
      renderPrereleaseToggle(this.state?.includePrerelease ?? false, (includePrerelease) =>
        this.host.post({ includePrerelease, type: 'setIncludePrerelease' }),
      ),
    );
    this.reportFilters(
      filtersToggleState(this.ui.tab, this.details !== undefined, this.ui.filtersHidden),
    );
  }

  private renderProjectSelect(): HTMLElement | undefined {
    return renderProjectFilter(this.state?.projects ?? [], this.ui.projectFilter, (uri) => {
      this.updateUi({ projectFilter: uri });
      this.render();
    });
  }

  private renderTabs(): HTMLElement {
    const packages = this.state?.packages ?? [];
    const counts: Partial<Record<Tab, number>> = {
      consolidate: packages.filter((entry) => this.isConsolidationCandidate(entry)).length,
      installed: packages.filter((entry) => this.scopedInstalls(entry).length > 0).length,
      updates: packages.filter((entry) =>
        this.scopedInstalls(entry).some((install) => install.updateVersion),
      ).length,
      vulnerable: packages.filter((entry) => this.isVulnerable(entry)).length,
    };

    return renderTabStrip(TABS, this.ui.tab, counts, (tab) => this.selectTab(tab), this.tabStrip);
  }

  private renderNotices(): HTMLElement[] {
    const state = this.state;
    const tab = this.ui.tab;

    return renderStatusNotices(
      {
        detailing: this.details !== undefined,
        discovering: 'Discovering projects...',
        tab,
        untrusted: 'Workspace trust is required to install, update or remove packages.',
        state: state && {
          failed: state.status === 'error',
          loading: state.status === 'loading',
          lookup:
            state.lookupInProgress && tab !== 'browse'
              ? 'Checking the registry for updates and vulnerabilities...'
              : undefined,
          operation: state.operation,
          trusted: state.trusted,
          warnings: state.warnings,
        },
      },
      state && tab !== 'vulnerable' ? this.renderVulnerabilityBanner(state) : undefined,
    );
  }

  private renderVulnerabilityBanner(state: PackageManagerState): HTMLElement | undefined {
    const vulnerable = state.packages.filter((entry) =>
      entry.installs.some((install) => install.vulnerabilities.length > 0),
    );

    return renderVulnerabilityBanner(
      vulnerable.length,
      vulnerable.some(
        (entry) => entry.highestSeverity === 'critical' || entry.highestSeverity === 'high',
      ),
      ['declared package', 'declared packages'],
      () => this.selectTab('vulnerable'),
    );
  }

  private renderContent(): HTMLElement {
    const state = this.state;

    if (!state || state.status === 'loading') {
      return renderLoadingRows();
    }

    if (this.details) {
      return this.renderDetails(state, this.details);
    }

    if (this.ui.tab === 'sources') {
      return this.renderSourcesTab(state);
    }

    return this.ui.tab === 'browse' ? this.renderBrowse() : this.renderPackages(state, this.ui.tab);
  }

  private renderSourcesTab(state: PackageManagerState): HTMLElement {
    const busy = state.operation !== undefined;
    // The Open buttons point at this note, so it is drawn exactly when there is one.
    const files = state.sources.some(hasOpenButton)
      ? renderSourceFilesNote(
          bindDisclosure(this.disclosures, SOURCE_FILES_NOTE, () => this.render()),
        )
      : undefined;

    return el(
      'div',
      {},
      renderListHeading(
        formatCount(state.sources.length, 'registry', 'registries'),
        el(
          'span',
          { className: 'heading-actions' },
          files?.button,
          button('Add registry', () => this.host.post({ type: 'addSource' }), {
            disabled: !state.trusted || busy,
            key: 'add-source',
          }),
        ),
      ),
      files?.panel,
      // Where the file is written is not something to learn by hovering.
      notice(
        state.sourceTarget
          ? `A registry you add is written to ${state.sourceTarget}.`
          : 'Open a folder to add a registry.',
      ),
      renderRegistrySources(state.sources, state.trusted, busy, {
        open: (uri) => this.host.post({ type: 'openFile', uri }),
        remove: (source) => this.host.post({ key: source.key, type: 'removeSource' }),
      }),
    );
  }

  private renderPackages(state: PackageManagerState, kind: PackageListKind): HTMLElement {
    const query = this.ui.query.trim().toLowerCase();
    const packages = state.packages
      .filter(
        (entry) =>
          entry.id.toLowerCase().includes(query) &&
          this.scopedInstalls(entry).length > 0 &&
          (kind !== 'updates' ||
            this.scopedInstalls(entry).some((install) => install.updateVersion)) &&
          (kind !== 'vulnerable' || this.isVulnerable(entry)) &&
          (kind !== 'consolidate' || this.isConsolidationCandidate(entry)),
      )
      // A held install reads as one that cannot be changed, so every list action leaves it.
      .map(withHeldBlocked);
    const container = el('div', {});

    if (state.projects.length === 0) {
      container.append(notice('No package.json files were found in this workspace.'));
      return container;
    }

    const scope = this.bulkScope();

    if ((kind === 'updates' || kind === 'consolidate') && packages.length > 0 && scope.refused) {
      container.append(notice(scope.refused, 'warning'));
    }

    if (kind === 'updates' && packages.length > 0) {
      // A package can be chosen when an update would move it; a held one cannot (see holds.ts).
      const choosable = packages
        .filter((entry) => this.scopedInstalls(entry).some(updatable))
        .map((entry) => entry.id);
      const disabled = !this.writable || !!scope.refused;
      this.chosenUpdates = pruneSelection(this.chosenUpdates, choosable);
      container.append(
        renderListHeading(
          formatCount(packages.length, 'update'),
          el(
            'span',
            { className: 'heading-actions' },
            ...renderSelectionActions({
              choosable,
              disabled,
              onSelect: (ids, selected) => this.chooseUpdates(ids, selected),
              onUpdateSelected: (ids) => this.post('updatePackages', [...ids]),
              selected: this.chosenUpdates,
            }),
            button(
              'Update all',
              () =>
                this.post(
                  'updatePackages',
                  packages
                    .filter((entry) => !allHeld(this.scopedInstalls(entry)))
                    .map((entry) => entry.id),
                ),
              { disabled, key: 'update-all' },
            ),
          ),
        ),
      );
    }

    if (kind === 'consolidate' && packages.length > 0) {
      container.append(
        this.listHeading(
          formatCount(packages.length, 'package'),
          'Consolidate all',
          'consolidate-all',
          () =>
            this.post(
              'consolidatePackages',
              packages.map((entry) => entry.id),
            ),
        ),
      );
    }

    if (kind === 'vulnerable' || kind === 'updates') {
      const gaps = this.uncheckedPackages(state, kind);

      if (gaps.length > 0) {
        container.append(
          renderNamedNotice(
            {
              after: '.',
              before: `${formatCount(gaps.length, 'package was', 'packages were')} not checked for ${kind === 'updates' ? 'updates' : 'vulnerabilities'}: `,
              key: `unchecked-${kind}`,
              names: gaps,
            },
            'warning',
          ),
        );
      }
    }

    if (packages.length === 0) {
      container.append(notice(emptyMessage(kind, query.length > 0)));
      return container;
    }

    container.append(
      renderPackageList(
        packages,
        kind,
        (install) => this.inProjectScope(install),
        this.listActions(),
        this.writable && !scope.refused,
        kind === 'updates' ? (entry) => this.renderChoice(entry, !!scope.refused) : undefined,
      ),
    );
    return container;
  }

  /** A row's tick box on Updates, for a package an update would move; none for a held one. */
  private renderChoice(entry: InstalledPackage, refused: boolean): HTMLElement | undefined {
    return this.scopedInstalls(entry).some(updatable)
      ? renderRowSelect(
          entry.id,
          this.chosenUpdates.has(entry.id),
          (checked) => this.chooseUpdates([entry.id], checked),
          !this.writable || refused,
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

  private listHeading(text: string, label: string, key: string, onClick: () => void): HTMLElement {
    return renderListHeading(
      text,
      button(label, onClick, { disabled: !this.writable || !!this.bulkScope().refused, key }),
    );
  }

  private listActions(): Parameters<typeof renderPackageList>[3] {
    return {
      consolidatePackages: (ids) => this.post('consolidatePackages', ids),
      openPackage: (id, origin) => this.choosePackage(id, origin),
      updatePackages: (ids) => this.post('updatePackages', ids),
    };
  }

  /** The projects a bulk change goes to, or why none is offered (see `scopeUris`). */
  private bulkScope(): { readonly refused?: string; readonly uris: string[] } {
    const scope = scopeUris(this.ui.projectFilter, this.state?.projects ?? []);
    return 'refused' in scope ? { refused: scope.refused, uris: [] } : scope;
  }

  private post(type: 'consolidatePackages' | 'updatePackages', ids: string[]): void {
    const { refused, uris } = this.bulkScope();

    if (!refused) {
      this.host.post({ ids, projectUris: uris, type });
    }
  }

  private renderBrowse(): HTMLElement {
    const container = el('div', {});
    const search = this.search;

    for (const error of search?.errors ?? []) {
      container.append(notice(error, 'error'));
    }

    if (!this.ui.query.trim()) {
      container.append(notice('Search the npm registry by name, keyword or description.'));
      return container;
    }

    if (!search || (search.loading && search.results.length === 0)) {
      container.append(renderLoadingRow());
      return container;
    }

    if (search.results.length === 0) {
      container.append(notice('No packages match the search.'));
      return container;
    }

    container.append(renderSearchResults(search.results, this.listActions()));

    if (search.hasMore) {
      container.append(renderLoadMore(search.loading, () => this.runSearch(search.results.length)));
    }

    return container;
  }

  private renderDetails(state: PackageManagerState, details: DetailsState): HTMLElement {
    const installed = state.packages.find((entry) => entry.id === details.id);
    const shown = installed ? this.scopedInstalls(installed) : [];
    const hold =
      shown.length > 0
        ? renderHoldControl({
            disabled: false,
            id: details.id,
            installs: shown,
            onHold: (held) =>
              this.host.post({
                held,
                id: details.id,
                projectUris: [...new Set(shown.map((install) => install.projectUri))],
                type: 'setHold',
              }),
          })
        : undefined;

    return withHoldControl(this.renderDetailsSection(state, details, installed), hold);
  }

  private renderDetailsSection(
    state: PackageManagerState,
    details: DetailsState,
    installed: InstalledPackage | undefined,
  ): HTMLElement {
    return renderDetails(
      {
        advisoriesOpen: this.disclosures.isOpen('advisories'),
        alternativesOpen: this.installAlternativesOpen,
        versionAdvisoriesOpen: this.disclosures.isOpen('advisories-version'),
        id: details.id,
        includePrerelease: state.includePrerelease,
        loading: details.loading,
        projects: state.projects,
        selection: this.selection,
        writable: this.writable,
        ...(details.data ? { data: details.data } : {}),
        ...(details.error ? { error: details.error } : {}),
        ...(installed ? { installed } : {}),
        ...(details.version ? { version: details.version } : {}),
      },
      {
        back: () => this.detailsFocus.leave(this.root, () => this.closeDetails()),
        toggleAdvisories: () => {
          this.disclosures.toggle('advisories');
          this.render();
        },
        toggleVersionAdvisories: () => {
          this.disclosures.toggle('advisories-version');
          this.render();
        },
        install: (projectUris, alternative) =>
          details.version &&
          this.host.post({
            id: details.id,
            projectUris,
            type: 'installPackage',
            version: details.version,
            ...(isInstallSection(alternative) ? { kind: alternative } : {}),
          }),
        openFile: (uri) => this.host.post({ type: 'openFile', uri }),
        selectProjects: (projectUris, selected) => {
          setProjectsSelected(this.selection, projectUris, selected);
          this.render();
        },
        selectVersion: (version) => this.requestDetails(details.id, version),
        toggleAlternatives: () => {
          this.installAlternativesOpen = !this.installAlternativesOpen;
          this.render();
        },
        uninstall: (projectUris) =>
          this.host.post({ id: details.id, projectUris, type: 'uninstallPackage' }),
      },
    );
  }

  private get writable(): boolean {
    return this.state?.trusted === true && this.state.operation === undefined;
  }

  private selectTab(tab: Tab): void {
    this.details = undefined;
    this.disclosures.reset();
    this.updateUi({ selectedId: undefined, tab });

    if (tab === 'browse' && this.ui.query.trim() && !this.search) {
      this.runSearch(0);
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
      this.runSearch(0);
    }, this.options.searchDelayMs ?? 300);
  }

  private runSearch(skip: number): void {
    const requestId = this.nextRequestId++;
    this.search = {
      errors: [],
      hasMore: false,
      loading: true,
      requestId,
      results: skip > 0 ? (this.search?.results ?? []) : [],
    };
    this.host.post({ query: this.ui.query.trim(), requestId, skip, type: 'search' });
    this.render();
  }

  /** A package the user chose, as opposed to the one a restored view reopens. */
  private choosePackage(id: string, origin: PackageListKind | 'browse'): void {
    this.detailsFocus.enter(this.root, () => this.openPackage(id, origin));
  }

  private openPackage(id: string, origin: PackageListKind | 'browse'): void {
    this.disclosures.reset();
    this.installAlternativesOpen = false;
    const installed = this.state?.packages.find((entry) => entry.id === id);
    const scoped = installed ? this.scopedInstalls(installed) : [];
    this.selection = initialProjectSelection(
      scoped.map((install) => install.projectUri),
      this.ui.projectFilter,
      this.state?.projects ?? [],
    );
    const version =
      origin === 'updates' || origin === 'vulnerable'
        ? scoped.find((install) => install.updateVersion)?.updateVersion
        : origin === 'consolidate'
          ? installed?.consolidationVersion
          : undefined;

    this.updateUi({ selectedId: id });
    this.requestDetails(id, version);
  }

  private requestDetails(id: string, version: string | undefined): void {
    const requestId = this.nextRequestId++;
    this.details = {
      id,
      loading: true,
      requestId,
      ...(this.details?.id === id && this.details.data ? { data: this.details.data } : {}),
      ...(version ? { version } : {}),
    };
    this.host.post({ id, requestId, type: 'loadPackageDetails', ...(version ? { version } : {}) });
    this.render();
  }

  private closeDetails(): void {
    this.disclosures.reset();
    this.installAlternativesOpen = false;
    this.details = undefined;
    this.updateUi({ selectedId: undefined });
    this.render();
  }

  /**
   * The packages a tab could not speak for. For updates, those with a project in scope whose
   * installed version nothing says (no lockfile, no installed copy, and a range that is not one
   * version), which the host does not guess from the range.
   */
  private uncheckedPackages(state: PackageManagerState, kind: 'updates' | 'vulnerable'): string[] {
    return state.packages
      .filter((entry) =>
        kind === 'vulnerable'
          ? entry.vulnerabilityCheckGap
          : this.scopedInstalls(entry).some(
              (install) => install.baseline === undefined && !install.updateBlockedReason,
            ),
      )
      .map((entry) => entry.id);
  }

  private scopedInstalls(entry: InstalledPackage): PackageInstall[] {
    return entry.installs.filter((install) => this.inProjectScope(install));
  }

  private inProjectScope(install: PackageInstall): boolean {
    return !this.ui.projectFilter || install.projectUri === this.ui.projectFilter;
  }

  private isVulnerable(entry: InstalledPackage): boolean {
    return this.scopedInstalls(entry).some((install) => install.vulnerabilities.length > 0);
  }

  /** Listed only where Consolidate would move something in the chosen projects. */
  private isConsolidationCandidate(entry: InstalledPackage): boolean {
    return (
      entry.consolidationNeeded &&
      this.scopedInstalls(entry).some((install) => isOffTarget(install, entry.consolidationVersion))
    );
  }

  /**
   * The filter button is in the view's title bar, which asks for one state at a time. Hiding forgets
   * the search text and nothing else; showing puts the caret in the search box.
   */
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

function emptyMessage(kind: PackageListKind, filtered: boolean): string {
  if (filtered) {
    return 'No packages match the filter.';
  }

  return kind === 'installed'
    ? 'No dependencies were found.'
    : kind === 'updates'
      ? 'All packages are up to date.'
      : kind === 'vulnerable'
        ? 'No known vulnerabilities were reported for the declared packages.'
        : 'Every package uses a single version.';
}

/** An update a bulk change can take: offered, not a peer, and not blocked or held. */
function updatable(install: PackageInstall): boolean {
  return (
    install.updateVersion !== undefined &&
    install.kind !== 'peer' &&
    !install.held &&
    !install.updateBlockedReason
  );
}

/** A held install with the hold as its reason, so the list's actions and notes treat it as blocked. */
function withHeldBlocked(entry: InstalledPackage): InstalledPackage {
  return entry.installs.some((install) => install.held && !install.updateBlockedReason)
    ? {
        ...entry,
        installs: entry.installs.map((install) => {
          const reason = install.updateBlockedReason ? undefined : heldReason(install.held);
          return reason ? { ...install, updateBlockedReason: reason } : install;
        }),
      }
    : entry;
}
