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
import {
  openFileButton,
  renderSourceFilesNote,
  SOURCE_FILES_NOTE,
} from '../../../../src/family/webview/sourceList';
import { formatCount } from '../../../../src/family/text';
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
import {
  bindDisclosure,
  createDisclosureState,
  renderDisclosurePanel,
  renderInfoButton,
} from '../../../../src/family/webview/disclosure';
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
  renderTabPanel,
  renderVulnerabilityBanner,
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
import { isValidVersion } from '../shared/names';
import { AddSourceForm } from './addSource';
import type { AddSourceRequest } from './addSource';
import { renderDetails } from './details';
import { renderRepositorySources } from './sources';
import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';
import { consolidating, consolidationBlock, renderPackageList, renderSearchResults } from './lists';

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

const UNTRUSTED = 'Workspace trust is required to install, update or remove packages.';

/** Said beside the general warning about Open, since this file holds nothing but credentials. */
const AUTH_FILE_WARNING =
  'auth.json holds your credentials for private repositories, and opening it shows them.';

/**
 * The Composer package manager webview. It renders host-computed state and sends intent messages;
 * request ids ensure a slow response for an older search or package never replaces a newer one.
 */
export class PackageManagerApp {
  private readonly addSourceForm: AddSourceForm;
  private addSourceOpen = false;
  private installAlternativesOpen = false;
  private readonly body: HTMLElement;
  private details: DetailsState | undefined;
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
    this.addSourceForm = new AddSourceForm({
      add: (request) => this.addSource(request),
      cancel: () => this.closeAddSource(),
    });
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
      this.requestDetails(this.details.id, this.details.version);
    } else if (!this.details && this.ui.selectedId && becameReady) {
      this.openPackage(this.ui.selectedId);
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
    setSearchPlaceholder(this.input, browsing ? 'Search Packagist' : 'Filter packages');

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
      updates: packages.filter((entry) => this.hasUpdate(entry)).length,
      vulnerable: packages.filter((entry) => this.isVulnerable(entry)).length,
    };

    return renderTabStrip(TABS, this.ui.tab, counts, (tab) => this.selectTab(tab), this.tabStrip);
  }

  private renderNotices(): HTMLElement[] {
    const state = this.state;
    const tab = this.ui.tab;
    // An open package says why changes are unavailable beside its own buttons, so not here as well.
    const detailing = this.details !== undefined;
    const notices = renderStatusNotices(
      {
        detailing,
        discovering: 'Discovering projects...',
        tab,
        untrusted: UNTRUSTED,
        state: state && {
          failed: state.status === 'error',
          loading: state.status === 'loading',
          lookup:
            state.lookupInProgress && tab !== 'browse' && tab !== 'consolidate'
              ? 'Checking Packagist for updates and vulnerabilities...'
              : undefined,
          operation: state.operation,
          trusted: state.trusted || detailing,
          warnings: state.warnings,
        },
      },
      state && tab !== 'vulnerable' ? this.renderVulnerabilityBanner(state) : undefined,
    );

    if (state?.trusted && state.changesBlockedReason && !detailing && tab !== 'browse') {
      notices.push(notice(`Changes are unavailable. ${state.changesBlockedReason}`, 'warning'));
    }

    return notices;
  }

  /**
   * Whether a change can be made now, and the one reason to show when it cannot: untrusted, then
   * what the host says blocks every change, then a change already running.
   */
  private get change(): ChangeState {
    const state = this.state;

    if (!state) {
      return { writable: false };
    }

    const blocked = !state.trusted ? UNTRUSTED : state.changesBlockedReason;
    const reason =
      blocked ??
      (state.operation ? `Wait for the current change to finish: ${state.operation}.` : undefined);

    return {
      busy: blocked === undefined && reason !== undefined,
      reason,
      writable: reason === undefined,
    };
  }

  /** The open state of one note that sits behind an info button, and how to flip it. */
  private note(key: string): ReturnType<typeof bindDisclosure> {
    return bindDisclosure(this.disclosures, key, () => this.render());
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
      ['locked package', 'locked packages'],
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

  /**
   * Where packages come from, with the one control that adds a repository and a Remove on each row
   * the host says can go. Each says why when it is unavailable, here as well as on the button.
   */
  private renderSourcesTab(state: PackageManagerState): HTMLElement {
    const change = this.change;
    const noProjects =
      state.projects.length === 0 ? 'No composer.json was found in this workspace.' : undefined;
    const unavailable = change.reason ?? noProjects;

    this.addSourceForm.update({ blockedReason: unavailable, projects: state.projects });
    // The global auth.json is always offered, so the warning about what Open shows always applies.
    const files = renderSourceFilesNote({
      ...this.note(SOURCE_FILES_NOTE),
      lines: [AUTH_FILE_WARNING],
    });

    return el(
      'div',
      {},
      renderListHeading(
        formatCount(state.sources.length, 'source'),
        el(
          'span',
          { className: 'heading-actions' },
          files.button,
          button('Add repository', () => this.openAddSource(), {
            attributes: { 'aria-expanded': String(this.addSourceOpen) },
            disabled: unavailable !== undefined,
            key: 'source-add',
            title: change.busy ? undefined : unavailable,
          }),
        ),
      ),
      files.panel,
      noProjects ? notice(noProjects) : undefined,
      this.addSourceOpen ? this.addSourceForm.element : undefined,
      el(
        'div',
        { className: 'details-actions' },
        button(
          'Open global config.json',
          () => this.host.post({ file: 'config', type: 'openUserFile' }),
          { className: 'secondary', key: 'open-global-config' },
        ),
        openFileButton({
          key: 'open-global-auth',
          label: 'Open global auth.json',
          name: 'Open global auth.json',
          onOpen: () => this.host.post({ file: 'auth', type: 'openUserFile' }),
        }),
      ),
      renderRepositorySources(
        state.sources,
        {
          choosePackagist: () => this.host.post({ type: 'choosePackagist' }),
          open: (uri) => this.host.post({ type: 'openFile', uri }),
          remove: (projectUri, id) => this.host.post({ id, projectUri, type: 'removeSource' }),
        },
        this.change,
      ),
    );
  }

  private openAddSource(): void {
    this.addSourceOpen = true;
    this.render();
    this.addSourceForm.focus();
  }

  /** The address is not kept once the form is gone, whether it was sent or not. */
  private closeAddSource(): void {
    this.addSourceOpen = false;
    this.addSourceForm.clear();
    this.render();
    this.root.querySelector<HTMLElement>('[data-key="source-add"]')?.focus();
  }

  private addSource(request: AddSourceRequest): void {
    this.host.post({ ...request, type: 'addSource' });
    this.closeAddSource();
  }

  private renderPackages(state: PackageManagerState, kind: PackageListKind): HTMLElement {
    const query = this.ui.query.trim().toLowerCase();
    const packages = state.packages
      .filter(
        (entry) =>
          entry.id.toLowerCase().includes(query) &&
          this.scopedInstalls(entry).length > 0 &&
          (kind !== 'updates' || this.hasUpdate(entry)) &&
          (kind !== 'vulnerable' || this.isVulnerable(entry)) &&
          (kind !== 'consolidate' || this.isConsolidationCandidate(entry)),
      )
      // A held install reads as one that cannot be changed, so every list action leaves it.
      .map(withHeldBlocked);
    const container = el('div', {});

    if (state.projects.length === 0) {
      container.append(notice('No composer.json files were found in this workspace.'));
      return container;
    }

    const unchecked = this.uncheckedPackages(state, kind);

    if (kind === 'updates' && packages.length > 0) {
      container.append(...this.renderUpdateAll(packages));
    }

    const leftOut = kind === 'consolidate' ? this.leftOutOfConsolidation(state, query) : [];

    if (kind === 'consolidate' && packages.length > 0) {
      container.append(...this.renderConsolidateAll(packages));
    }

    for (const entry of leftOut) {
      container.append(
        notice(
          `${entry.id}: ${entry.consolidation?.kind === 'unavailable' ? entry.consolidation.reason : ''}`,
          'warning',
        ),
      );
    }

    if (unchecked.length > 0) {
      container.append(
        renderNamedNotice(
          {
            after: '.',
            before: `${formatCount(unchecked.length, 'package was', 'packages were')} not checked for ${kind === 'updates' ? 'updates' : 'vulnerabilities'}: `,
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
            leftOut: leftOut.length,
            unchecked: unchecked.length,
            unscoped: state.packages.filter((entry) => this.scopedInstalls(entry).length > 0)
              .length,
          }),
        ),
      );
      return container;
    }

    container.append(
      renderPackageList(
        packages,
        kind,
        (install) => this.inProjectScope(install),
        {
          openPackage: (id, origin) => this.choosePackage(id, origin),
          consolidatePackages: (ids, projectUris) =>
            this.host.post({ ids, projectUris, type: 'consolidatePackages' }),
          updatePackages: (ids, projectUris) =>
            this.host.post({ ids, lockOnly: false, projectUris, type: 'updatePackages' }),
        },
        this.change,
        kind === 'updates' ? (entry) => this.renderChoice(entry) : undefined,
      ),
    );
    return container;
  }

  /** A row's tick box on Updates, for a package Update all would move; none for a held one. */
  private renderChoice(entry: InstalledPackage): HTMLElement | undefined {
    const installs = this.scopedInstalls(entry).filter((install) => install.updateVersion);

    return installs.some(lockMovable)
      ? renderRowSelect(
          entry.id,
          this.chosenUpdates.has(entry.id),
          (checked) => this.chooseUpdates([entry.id], checked),
          !this.change.writable,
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
   * Update all moves only the lock, so what needs a new constraint stays listed to be updated on its
   * own. The button says how many stay, and when none can move it says so in the list, not only in a
   * tooltip.
   */
  private renderUpdateAll(packages: readonly InstalledPackage[]): HTMLElement[] {
    const installs = packages.flatMap((entry) =>
      this.scopedInstalls(entry).filter((install) => install.updateVersion),
    );
    const open = installs.filter((install) => !install.changeBlockedReason);
    const staying = open.filter((install) => install.updateRoute === 'constraint').length;
    const nothingToMove = open.length === staying;
    const change = this.change;
    const { writable } = change;
    // A package can be chosen when Update all would move it; a held one cannot (see holds.ts).
    const choosable = packages
      .filter((entry) => this.scopedInstalls(entry).some(lockMovable))
      .map((entry) => entry.id);
    this.chosenUpdates = pruneSelection(this.chosenUpdates, choosable);
    const none =
      'Update all moves only the lock, and every update here needs a new constraint or cannot be changed.';
    // Behind a button, not a hover: it has to reach the keyboard and a screen reader, and it takes
    // no line of the list until it is asked for.
    const message = !writable
      ? undefined
      : nothingToMove
        ? `${none} Update them one at a time.`
        : staying > 0
          ? `${formatCount(staying, 'update needs', 'updates need')} a new constraint, so Update all leaves ${staying === 1 ? 'it' : 'them'}: it moves only the lock. Update ${staying === 1 ? 'it' : 'them'} one at a time.`
          : undefined;
    const note = this.note('update-all-note');

    return [
      renderListHeading(
        formatCount(packages.length, 'update'),
        el(
          'span',
          { className: 'heading-actions' },
          ...renderSelectionActions({
            choosable,
            disabled: !writable,
            onSelect: (ids, selected) => this.chooseUpdates(ids, selected),
            onUpdateSelected: (ids) =>
              this.host.post({
                ids,
                lockOnly: true,
                projectUris: [
                  ...new Set(
                    packages
                      .filter((entry) => ids.includes(entry.id))
                      .flatMap((entry) => this.scopedInstalls(entry).filter(lockMovable))
                      .map((install) => install.projectUri),
                  ),
                ],
                type: 'updatePackages',
              }),
            selected: this.chosenUpdates,
          }),
          message
            ? renderInfoButton({
                ...note,
                icon: 'warning',
                tone: 'warning',
                label: nothingToMove
                  ? 'Why Update all has nothing to move'
                  : 'Why Update all leaves some updates',
              })
            : undefined,
          button(
            'Update all',
            () =>
              this.host.post({
                ids: packages
                  .filter((entry) => !allHeld(this.scopedInstalls(entry)))
                  .map((entry) => entry.id),
                lockOnly: true,
                projectUris: [...new Set(installs.map((install) => install.projectUri))],
                type: 'updatePackages',
              }),
            {
              disabled: !writable || nothingToMove,
              key: 'update-all',
              // Only a reason that is on screen too: the notices have it, and the info button has
              // the rest.
              title: titleReason(change),
            },
          ),
        ),
      ),
      ...(message
        ? [renderDisclosurePanel({ ...note, tone: 'warning' }, el('p', {}, message))]
        : []),
    ];
  }

  /**
   * Consolidate all acts on every listed package in the projects the host marked. When nothing can
   * move, the list says so; when some are left, a warning icon beside the button says how many and
   * opens the reason, so neither depends on hovering.
   */
  private renderConsolidateAll(packages: readonly InstalledPackage[]): HTMLElement[] {
    const marked = packages.flatMap((entry) => consolidating(this.scopedInstalls(entry)));
    const movable = marked.filter((install) => !consolidationBlock(install));
    const heldBack = marked.length - movable.length;
    const nothingToMove = movable.length === 0;
    const change = this.change;
    const { writable } = change;
    const none =
      'Consolidate all has nothing it can move: every change is held back or cannot be made. The reasons are on each row.';
    const message =
      writable && !nothingToMove && heldBack > 0
        ? `${formatCount(heldBack, 'project is', 'projects are')} held back or cannot be changed, so Consolidate all leaves ${heldBack === 1 ? 'it' : 'them'}. The reason is on each row.`
        : undefined;
    const note = this.note('consolidate-all-note');

    return [
      renderListHeading(
        formatCount(packages.length, 'package'),
        el(
          'span',
          { className: 'heading-actions' },
          message
            ? renderInfoButton({
                ...note,
                icon: 'warning',
                label: 'Why Consolidate all leaves some projects',
                tone: 'warning',
              })
            : undefined,
          button(
            'Consolidate all',
            () =>
              this.host.post({
                ids: packages.map((entry) => entry.id),
                projectUris: [...new Set(marked.map((install) => install.projectUri))],
                type: 'consolidatePackages',
              }),
            {
              disabled: !writable || nothingToMove,
              key: 'consolidate-all',
              title: titleReason(change),
            },
          ),
        ),
      ),
      ...(message
        ? [renderDisclosurePanel({ ...note, tone: 'warning' }, el('p', {}, message))]
        : []),
      ...(writable && nothingToMove ? [notice(none)] : []),
    ];
  }

  /** Packages Consolidate leaves out whole, which the list names rather than lets pass as aligned. */
  private leftOutOfConsolidation(state: PackageManagerState, query: string): InstalledPackage[] {
    return state.packages.filter(
      (entry) =>
        entry.consolidation?.kind === 'unavailable' &&
        entry.id.toLowerCase().includes(query) &&
        this.scopedInstalls(entry).length > 0,
    );
  }

  /**
   * The packages whose installs in scope could not be checked for what this tab is about, by name,
   * so the tab never reads as a clean bill of health for them.
   */
  private uncheckedPackages(state: PackageManagerState, kind: PackageListKind): string[] {
    if (kind !== 'updates' && kind !== 'vulnerable') {
      return [];
    }

    return state.packages
      .filter((entry) =>
        this.scopedInstalls(entry).some((install) =>
          kind === 'updates' ? install.updateGap : install.vulnerabilityGap,
        ),
      )
      .map((entry) => entry.id);
  }

  private renderBrowse(): HTMLElement {
    const container = el('div', {});
    const search = this.search;

    for (const error of search?.errors ?? []) {
      container.append(notice(error, 'error'));
    }

    if (!this.ui.query.trim()) {
      container.append(notice('Search Packagist by name, keyword or description.'));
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

    container.append(
      renderSearchResults(search.results, {
        openPackage: (id, origin) => this.choosePackage(id, origin),
      }),
    );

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
        aboutOpen: this.disclosures.isOpen('project-about'),
        advisoriesOpen: this.disclosures.isOpen('advisories'),
        alternativesOpen: this.installAlternativesOpen,
        id: details.id,
        includePrerelease: state.includePrerelease,
        loading: details.loading,
        projects: state.projects,
        selection: this.selection,
        writable: this.change.writable,
        ...(details.data ? { data: details.data } : {}),
        ...(details.error ? { error: details.error } : {}),
        ...(installed ? { installed } : {}),
        ...(this.change.reason ? { readOnlyReason: this.change.reason } : {}),
        ...(details.version ? { version: details.version } : {}),
      },
      {
        back: () => this.detailsFocus.leave(this.root, () => this.closeDetails()),
        toggleAbout: () => {
          this.disclosures.toggle('project-about');
          this.render();
        },
        toggleAdvisories: () => {
          this.disclosures.toggle('advisories');
          this.render();
        },
        install: (projectUris, alternative) => {
          const version = details.version;

          if (version && isValidVersion(version)) {
            this.host.post({
              id: details.id,
              projectUris,
              type: 'installPackage',
              version,
              ...(alternative === 'development' ? { kind: 'development' as const } : {}),
            });
          }
        },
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

  private selectTab(tab: Tab): void {
    if (tab !== 'sources' && this.addSourceOpen) {
      this.addSourceOpen = false;
      this.addSourceForm.clear();
    }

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

  private openPackage(id: string, origin: PackageListKind | 'browse' = 'installed'): void {
    this.disclosures.reset();
    const installed = this.state?.packages.find((entry) => entry.id === id);
    const scoped = installed ? this.scopedInstalls(installed) : [];
    this.selection = initialProjectSelection(
      scoped.map((install) => install.projectUri),
      this.ui.projectFilter,
      this.state?.projects ?? [],
    );
    // A list about updates opens on the version it would move to. The host accepts only concrete
    // versions, and a release in some odd spelling is not worth a rejected message.
    const target =
      origin === 'updates' || origin === 'vulnerable'
        ? scoped.find((install) => install.updateVersion)?.updateVersion
        : undefined;

    this.installAlternativesOpen = false;
    this.updateUi({ selectedId: id });
    this.requestDetails(id, target && isValidVersion(target) ? target : undefined);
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
    this.details = undefined;
    this.installAlternativesOpen = false;
    this.updateUi({ selectedId: undefined });
    this.render();
  }

  private scopedInstalls(entry: InstalledPackage): PackageInstall[] {
    return entry.installs.filter((install) => this.inProjectScope(install));
  }

  private inProjectScope(install: PackageInstall): boolean {
    return !this.ui.projectFilter || install.projectUri === this.ui.projectFilter;
  }

  private hasUpdate(entry: InstalledPackage): boolean {
    return this.scopedInstalls(entry).some((install) => install.updateVersion);
  }

  /** Listed only when a project in scope has something to do, so a filter never shows a no-op. */
  private isConsolidationCandidate(entry: InstalledPackage): boolean {
    return (
      entry.consolidation?.kind === 'needed' && consolidating(this.scopedInstalls(entry)).length > 0
    );
  }

  private isVulnerable(entry: InstalledPackage): boolean {
    return this.scopedInstalls(entry).some((install) => install.vulnerabilities.length > 0);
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

/**
 * What an empty Updates or Vulnerable list says. It only says all is well about what was checked:
 * while Packagist is still being asked it says so, and when some or all packages could not be
 * checked it says that instead of claiming a clean result.
 */
function emptyMessage(
  kind: PackageListKind,
  context: {
    readonly checking: boolean;
    readonly filtered: boolean;
    readonly leftOut: number;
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
    return context.leftOut > 0
      ? 'No package that could be compared needs consolidating.'
      : 'No package is declared with different constraints in different projects.';
  }

  const about = kind === 'updates' ? 'updates' : 'vulnerabilities';

  if (context.checking) {
    return `Checking Packagist for ${about}...`;
  }

  if (context.unchecked > 0 && context.unchecked >= context.unscoped) {
    return `No package could be checked for ${about}.`;
  }

  if (kind === 'updates') {
    return context.unchecked > 0
      ? 'All the packages that could be checked are up to date.'
      : 'All packages are up to date.';
  }

  return context.unchecked > 0
    ? 'No known vulnerabilities in the packages that could be checked.'
    : 'No known vulnerabilities were reported for the locked packages.';
}

/** An update Update all can take: through the lock, in a project that can be changed and is not held. */
function lockMovable(install: PackageInstall): boolean {
  return (
    install.updateVersion !== undefined &&
    !install.held &&
    !install.changeBlockedReason &&
    install.updateRoute !== 'constraint'
  );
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
