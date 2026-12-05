import { renderNamedNotice } from '../../../../src/family/webview/nameList';
import type {
  ExtensionToWebviewMessage,
  PackageTab,
  WebviewToExtensionMessage,
} from '../shared/messages';
import type {
  InstalledPackage,
  NugetSourceView,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  SearchResultItem,
} from '../shared/model';
import { formatCount } from '../../../../src/family/text';
import { renderDetails } from './details';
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
  persistedText,
  readPersistedUi,
  renderListHeading,
  renderLoadingRow,
  renderLoadingRows,
  renderLoadMore,
  renderPrereleaseToggle,
  renderProjectFilter,
  renderStatusNotices,
  renderTabPanel,
  renderVulnerabilityBanner,
  scopeUris,
  setProjectsSelected,
  setSearchPlaceholder,
  setToolbarVisibility,
} from '../../../../src/family/webview/shell';
import type { PackageListKind } from '../../../../src/family/webview/packageList';
import { applyDetailsAnswer, applySearchAnswer } from '../../../../src/family/webview/requests';
import type {
  DetailsState as SharedDetailsState,
  SearchState as SharedSearchState,
} from '../../../../src/family/webview/requests';
import { hasOpenButton, renderPackageList, renderSearchResults, renderSources } from './lists';

export type Tab = PackageTab;

const TABS: readonly TabDefinition<Tab>[] = [
  { id: 'browse', label: 'Browse' },
  { id: 'installed', label: 'Installed' },
  { id: 'vulnerable', label: 'Vulnerable' },
  { id: 'updates', label: 'Updates' },
  { id: 'consolidate', label: 'Consolidate' },
  { id: 'sources', label: 'Sources' },
];

export interface PersistedUiState extends CommonUiState<Tab> {
  readonly feedKey: string;
}

export type WebviewHost = HostBridge<WebviewToExtensionMessage, PersistedUiState>;

type SearchState = SharedSearchState<SearchResultItem>;
type DetailsState = SharedDetailsState<PackageDetails>;

/** NuGet package ids are not case sensitive, so a result is the same one whatever its case. */
const resultIdentity = (result: SearchResultItem): string => result.id.toLowerCase();

const DEFAULT_TAB: Tab = 'installed';

/**
 * The package manager webview. It renders host-computed state and sends intent messages; request
 * ids ensure a slow response for an older search or package never replaces a newer one.
 */
export class PackageManagerApp {
  private readonly body: HTMLElement;
  private details: DetailsState | undefined;
  private readonly filters: HTMLElement;
  private readonly icons = new Map<string, string>();
  private readonly detailsFocus = new DetailsFocus();
  private readonly disclosures = createDisclosureState();
  private readonly input: HTMLInputElement;
  private readonly reportFilters: ReturnType<typeof createFiltersReporter>;
  private nextRequestId = 1;
  private readonly toolbar: HTMLElement;
  private search: SearchState | undefined;
  private readonly searchAfterPause = createDebouncer();
  private selection = new Set<string>();
  /**
   * Set while the details are a row's update or consolidation, opened from Updates or Consolidate:
   * held projects start unticked and the install says so, so the host leaves them as they are.
   */
  private detailsOrigin: 'consolidate' | 'updates' | undefined;
  /** The packages chosen on Updates; checked against the list each time it is drawn. */
  private chosenUpdates = new Set<string>();
  private state: PackageManagerState | undefined;
  private readonly tabStrip = createTabStripState();
  private ui: PersistedUiState;

  public constructor(
    private readonly root: HTMLElement,
    private readonly host: WebviewHost,
    private readonly options: { readonly searchDelayMs?: number } = {},
  ) {
    this.ui = readPersistedState(host.getState());
    const { filters, input, toolbar } = createToolbar(this.ui.query, () => this.onQueryInput());
    this.input = input;
    this.reportFilters = createFiltersReporter((state) =>
      host.post({ ...state, type: 'filtersState' }),
    );
    this.filters = filters;
    this.toolbar = toolbar;
    this.body = el('div', {});
    this.root.replaceChildren(toolbar, this.body);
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
        const next = applySearchAnswer(this.search, typed, resultIdentity);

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

        return;
      }
      case 'icons':
        for (const [key, value] of Object.entries(typed.icons)) {
          if (value.startsWith('data:image/')) {
            this.icons.set(key, value);
          }
        }

        this.render();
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

    if (this.ui.tab === 'browse' && (prereleaseChanged || (becameReady && !this.search))) {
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
    setSearchPlaceholder(this.input, browsing ? 'Search packages' : 'Filter packages');
    setToolbarVisibility(
      this.toolbar,
      this.ui.tab,
      this.details !== undefined,
      this.ui.filtersHidden,
    );

    const picker = browsing ? this.renderFeedSelect() : this.renderProjectSelect();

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

  private renderFeedSelect(): HTMLElement {
    const select = el('select', {
      attributes: { 'aria-label': 'Package source' },
      key: 'feed-filter',
      onChange: (event) => {
        this.updateUi({ feedKey: (event.target as HTMLSelectElement).value });
        this.runSearch(0);
      },
    });
    select.append(el('option', { attributes: { value: '' } }, 'All sources'));

    for (const feed of this.state?.feeds ?? []) {
      const option = el(
        'option',
        { attributes: { title: feed.unsupportedReason ?? feed.name, value: feed.key } },
        feed.unsupportedReason ? `${feed.name} (unavailable)` : feed.name,
      );
      option.disabled = feed.unsupportedReason !== undefined;
      option.selected = feed.key === this.ui.feedKey;
      select.append(option);
    }

    return select;
  }

  private renderTabs(): HTMLElement {
    const packages = this.state?.packages ?? [];
    const counts: Partial<Record<Tab, number>> = {
      consolidate: packages.filter((installedPackage) =>
        this.isConsolidationCandidate(installedPackage),
      ).length,
      installed: packages.filter(
        (installedPackage) => this.scopedInstalls(installedPackage).length > 0,
      ).length,
      updates: packages.filter((installedPackage) =>
        this.scopedInstalls(installedPackage).some((install) => install.updateVersion),
      ).length,
      vulnerable: packages.filter((installedPackage) => this.isVulnerable(installedPackage)).length,
    };

    return renderTabStrip(TABS, this.ui.tab, counts, (tab) => this.selectTab(tab), this.tabStrip);
  }

  private renderNotices(): HTMLElement[] {
    const state = this.state;
    const tab = this.ui.tab;

    return renderStatusNotices(
      {
        detailing: this.details !== undefined,
        discovering: 'Discovering projects and package sources...',
        tab,
        untrusted: 'Workspace trust is required for NuGet source and package operations.',
        state: state && {
          failed: state.status === 'error',
          loading: state.status === 'loading',
          lookup:
            state.lookupInProgress && tab !== 'browse'
              ? 'Checking package sources for updates and vulnerabilities...'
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
    const vulnerable = state.packages.filter((installedPackage) =>
      installedPackage.installs.some((install) => install.vulnerabilities.length > 0),
    );

    return renderVulnerabilityBanner(
      vulnerable.length,
      vulnerable.some(
        (installedPackage) =>
          installedPackage.highestSeverity === 'critical' ||
          installedPackage.highestSeverity === 'high',
      ),
      ['installed package', 'installed packages'],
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

    switch (this.ui.tab) {
      case 'browse':
        return this.renderBrowse();
      case 'sources':
        return this.renderSourcesTab(state);
      default:
        return this.renderPackages(state, this.ui.tab);
    }
  }

  private renderPackages(state: PackageManagerState, kind: PackageListKind): HTMLElement {
    const query = this.ui.query.trim().toLowerCase();
    const packages = state.packages.filter(
      (installedPackage) =>
        installedPackage.id.toLowerCase().includes(query) &&
        this.scopedInstalls(installedPackage).length > 0 &&
        (kind !== 'updates' ||
          this.scopedInstalls(installedPackage).some((install) => install.updateVersion)) &&
        (kind !== 'vulnerable' || this.isVulnerable(installedPackage)) &&
        (kind !== 'consolidate' || this.isConsolidationCandidate(installedPackage)),
    );
    const container = el('div', {});

    if (state.projects.length === 0) {
      container.append(notice('No .NET project files were found in this workspace.'));
      return container;
    }

    const scope = this.bulkScope();

    if ((kind === 'updates' || kind === 'vulnerable') && packages.length > 0 && scope.refused) {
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
              onUpdateSelected: (ids) => this.postUpdate([...ids]),
              selected: this.chosenUpdates,
            }),
            button(
              'Update all',
              () =>
                this.postUpdate(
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

    if (kind === 'vulnerable') {
      const unchecked = state.packages.filter(
        (installedPackage) => installedPackage.advisoriesUnavailableFrom,
      );

      if (unchecked.length > 0) {
        container.append(
          renderNamedNotice(
            {
              after: '.',
              before: `${formatCount(unchecked.length, 'installed package comes', 'installed packages come')} from sources that report no vulnerability data, so ${unchecked.length === 1 ? 'it was' : 'they were'} not checked: `,
              key: 'unchecked-vulnerabilities',
              names: unchecked.map((installedPackage) => installedPackage.id),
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
        {
          iconFor: (key) => (key ? this.icons.get(key) : undefined),
          openPackage: (id, origin) => this.choosePackage(id, origin),
          updatePackages: (ids) => this.postUpdate(ids),
        },
        this.writable && !scope.refused,
        kind === 'updates'
          ? (entry) =>
              this.scopedInstalls(entry).some(updatable)
                ? renderRowSelect(
                    entry.id,
                    this.chosenUpdates.has(entry.id),
                    (checked) => this.chooseUpdates([entry.id], checked),
                    !this.writable || !!scope.refused,
                  )
                : undefined
          : undefined,
      ),
    );
    return container;
  }

  private renderBrowse(): HTMLElement {
    const container = el('div', {});
    const search = this.search;
    const unavailable = (this.state?.feeds ?? []).filter((feed) => feed.unsupportedReason);

    for (const feed of unavailable) {
      container.append(notice(`${feed.name}: ${feed.unsupportedReason}`));
    }

    for (const error of search?.errors ?? []) {
      container.append(notice(error, 'error'));
    }

    if (!search || (search.loading && search.results.length === 0)) {
      container.append(renderLoadingRow());
      return container;
    }

    if (search.results.length === 0) {
      container.append(
        notice(this.ui.query.trim() ? 'No packages match the search.' : 'No packages were found.'),
      );
      return container;
    }

    container.append(
      renderSearchResults(
        search.results,
        new Map(
          (this.state?.packages ?? []).map((installedPackage) => [
            installedPackage.id.toLowerCase(),
            installedPackage,
          ]),
        ),
        {
          iconFor: (key) => (key ? this.icons.get(key) : undefined),
          openPackage: (id) => this.choosePackage(id, 'browse'),
        },
      ),
    );

    if (search.hasMore) {
      container.append(renderLoadMore(search.loading, () => this.runSearch(search.results.length)));
    }

    return container;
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
        formatCount(state.sources.length, 'source'),
        el(
          'span',
          { className: 'heading-actions' },
          files?.button,
          button('Add source', () => this.host.post({ type: 'addSource' }), {
            disabled: !state.trusted || busy,
            key: 'add-source',
          }),
        ),
      ),
      files?.panel,
      state.sources.length === 0
        ? notice(
            state.trusted
              ? 'No effective NuGet sources were found.'
              : 'Trust this workspace to list its NuGet sources.',
          )
        : renderSources(state.sources, state.trusted, busy, {
            openConfig: (source) => this.postSource('openSourceConfig', source),
            remove: (source) => this.postSource('removeSource', source),
            toggle: (source) =>
              this.host.post({
                enabled: !source.enabled,
                name: source.name,
                type: 'setSourceEnabled',
                workspaceFolderUri: source.workspaceFolderUri,
              }),
          }),
    );
  }

  private renderDetails(state: PackageManagerState, details: DetailsState): HTMLElement {
    const installed = state.packages.find(
      (installedPackage) => installedPackage.id.toLowerCase() === details.id.toLowerCase(),
    );
    const shown = installed ? this.scopedInstalls(installed) : [];
    const hold =
      installed && shown.length > 0
        ? renderHoldControl({
            disabled: false,
            id: installed.id,
            installs: shown,
            onHold: (held) =>
              this.host.post({
                held,
                id: installed.id,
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
        iconFor: (key) => (key ? this.icons.get(key) : undefined),
        install: (projectUris) =>
          details.version &&
          this.host.post({
            id: details.data?.id ?? details.id,
            projectUris,
            type: 'installPackage',
            version: details.version,
            ...(this.detailsOrigin ? { origin: this.detailsOrigin } : {}),
          }),
        openFile: (uri) => this.host.post({ type: 'openFile', uri }),
        openPackage: (id) => this.choosePackage(id, 'browse'),
        selectProjects: (projectUris, selected) => {
          setProjectsSelected(this.selection, projectUris, selected);
          this.render();
        },
        selectVersion: (version) => this.requestDetails(details.id, version),
        uninstall: (projectUris) =>
          this.host.post({
            id: details.data?.id ?? details.id,
            projectUris,
            type: 'uninstallPackage',
          }),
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

    if (tab === 'browse' && !this.search) {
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
    this.host.post({
      query: this.ui.query.trim(),
      requestId,
      skip,
      type: 'search',
      // A saved choice that names no feed now, such as one saved before feeds were named by digest,
      // would otherwise search nothing.
      ...(this.state?.feeds.some((feed) => feed.key === this.ui.feedKey)
        ? { feedKey: this.ui.feedKey }
        : {}),
    });
    this.render();
  }

  /** A package the user chose, as opposed to the one a restored view reopens. */
  private choosePackage(id: string, origin: PackageListKind | 'browse'): void {
    this.detailsFocus.enter(this.root, () => this.openPackage(id, origin));
  }

  private openPackage(id: string, origin: PackageListKind | 'browse'): void {
    this.disclosures.reset();
    const installed = this.state?.packages.find(
      (installedPackage) => installedPackage.id.toLowerCase() === id.toLowerCase(),
    );
    this.detailsOrigin = origin === 'consolidate' || origin === 'updates' ? origin : undefined;
    const scoped = installed ? this.scopedInstalls(installed) : [];
    const free = scoped.filter((install) => !(this.detailsOrigin && install.held));
    // Every chosen install held: nothing starts ticked, rather than the picked project.
    this.selection =
      free.length === 0 && scoped.length > 0
        ? new Set()
        : initialProjectSelection(
            free.map((install) => install.projectUri),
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
      ...(this.details?.id.toLowerCase() === id.toLowerCase() && this.details.data
        ? { data: this.details.data }
        : {}),
      ...(version ? { version } : {}),
    };
    this.host.post({ id, requestId, type: 'loadPackageDetails', ...(version ? { version } : {}) });
    this.render();
  }

  private closeDetails(): void {
    this.disclosures.reset();
    this.details = undefined;
    this.updateUi({ selectedId: undefined });
    this.render();
  }

  private postSource(type: 'openSourceConfig' | 'removeSource', source: NugetSourceView): void {
    this.host.post({ name: source.name, type, workspaceFolderUri: source.workspaceFolderUri });
  }

  private scopedInstalls(installedPackage: InstalledPackage): PackageInstall[] {
    return installedPackage.installs.filter((install) => this.inProjectScope(install));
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

  /** The projects an update goes to, or why none is offered (see `scopeUris`). */
  private bulkScope(): { readonly refused?: string; readonly uris: string[] } {
    const scope = scopeUris(this.ui.projectFilter, this.state?.projects ?? []);
    return 'refused' in scope ? { refused: scope.refused, uris: [] } : scope;
  }

  private postUpdate(ids: string[]): void {
    const { refused, uris } = this.bulkScope();

    if (!refused) {
      this.host.post({ ids, projectUris: uris, type: 'updatePackages' });
    }
  }

  private inProjectScope(install: PackageInstall): boolean {
    return !this.ui.projectFilter || install.projectUri === this.ui.projectFilter;
  }

  private isVulnerable(installedPackage: InstalledPackage): boolean {
    return this.scopedInstalls(installedPackage).some(
      (install) => install.vulnerabilities.length > 0,
    );
  }

  private isConsolidationCandidate(installedPackage: InstalledPackage): boolean {
    return installedPackage.consolidationNeeded && this.scopedInstalls(installedPackage).length > 0;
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
    ? 'No PackageReference entries were found.'
    : kind === 'updates'
      ? 'All packages are up to date.'
      : kind === 'vulnerable'
        ? 'No known vulnerabilities were reported for the installed packages.'
        : 'Every package uses a single version.';
}

function readPersistedState(value: unknown): PersistedUiState {
  return { ...readPersistedUi(value, TABS, DEFAULT_TAB), feedKey: persistedText(value, 'feedKey') };
}

/** An update a bulk change can take: offered, not blocked and not held. */
function updatable(install: PackageInstall): boolean {
  return (
    install.updateVersion !== undefined && !install.held && !install.reference.updateBlockedReason
  );
}
