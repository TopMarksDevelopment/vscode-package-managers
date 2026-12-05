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
import { formatCount } from '../../../../src/family/text';
import {
  renderSourceFilesNote,
  SOURCE_FILES_NOTE,
} from '../../../../src/family/webview/sourceList';
import {
  bindDisclosure,
  createDisclosureState,
  renderDisclosurePanel,
  renderInfoButton,
} from '../../../../src/family/webview/disclosure';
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
  renderLoadingRow,
  renderLoadingRows,
  renderListHeading,
  renderLoadMore,
  renderPrereleaseToggle,
  renderVulnerabilityBanner,
  renderProjectFilter,
  renderStatusNotices,
  renderTabPanel,
  setProjectsSelected,
  setSearchPlaceholder,
  setToolbarVisibility,
} from '../../../../src/family/webview/shell';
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
import { renderDetails } from './details';
import { isWorkspaceRoot } from '../shared/roots';
import { AddRegistryForm } from './addRegistry';
import type { AddRegistryRequest } from './addRegistry';
import { hasOpenButton, renderRegistrySources } from './sources';
import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';
import {
  consolidating,
  consolidationBlock,
  renderInstalledList,
  renderSearchResults,
} from './lists';

export type Tab = PackageTab;

/** The tabs that list installed crates, as opposed to searching for new ones. */
type ListTab = 'consolidate' | 'installed' | 'updates' | 'vulnerable';

/** This version's tabs; Consolidate and Sources come later. */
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

const UNTRUSTED_CHANGES = 'Trust this workspace to install, update or remove crates.';

const UNTRUSTED =
  'The workspace is not trusted, so its own .cargo/config.toml is ignored: crates are looked up on crates.io and as your own Cargo configuration says. Trust is also needed to install, update or remove crates.';

/**
 * The Cargo package manager webview. It renders host-computed state and sends intent messages;
 * request ids ensure a slow response for an older search or crate never replaces a newer one. It
 * validates nothing for the host: the host checks every message it is sent.
 */
export class PackageManagerApp {
  private readonly addRegistryForm: AddRegistryForm;
  private addRegistryOpen = false;
  private readonly body: HTMLElement;
  private details: DetailsState | undefined;
  private readonly disclosures = createDisclosureState();
  private readonly detailsFocus = new DetailsFocus();
  private readonly filters: HTMLElement;
  private installAlternativesOpen = false;
  private readonly input: HTMLInputElement;
  private nextRequestId = 1;
  private readonly reportFilters: ReturnType<typeof createFiltersReporter>;
  private search: SearchState | undefined;
  private readonly searchAfterPause = createDebouncer();
  private selection = new Set<string>();
  /** The crates chosen on Updates; checked against the list each time it is drawn. */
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
    this.addRegistryForm = new AddRegistryForm({
      add: (request) => this.addRegistry(request),
      cancel: () => this.closeAddRegistry(),
    });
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
    setSearchPlaceholder(this.input, browsing ? 'Search crates.io' : 'Filter crates');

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
    this.reportFilters(
      filtersToggleState(this.ui.tab, this.details !== undefined, this.ui.filtersHidden),
    );
  }

  private renderTabs(): HTMLElement {
    const packages = this.state?.packages ?? [];

    return renderTabStrip(
      TABS,
      this.ui.tab,
      {
        consolidate: packages.filter((entry) => this.isConsolidationCandidate(entry)).length,
        installed: packages.filter((entry) => this.scopedInstalls(entry).length > 0).length,
        updates: packages.filter((entry) => this.hasUpdate(entry)).length,
        vulnerable: packages.filter((entry) => this.isVulnerable(entry)).length,
      },
      (tab) => this.selectTab(tab),
      this.tabStrip,
    );
  }

  private renderNotices(): HTMLElement[] {
    const state = this.state;

    const notices = renderStatusNotices(
      {
        detailing: this.details !== undefined,
        discovering: 'Discovering Cargo projects...',
        tab: this.ui.tab,
        untrusted: UNTRUSTED,
        state: state && {
          failed: state.status === 'error',
          loading: state.status === 'loading',
          lookup:
            state.lookupInProgress && this.ui.tab !== 'browse' && this.ui.tab !== 'consolidate'
              ? 'Checking crates.io for updates and OSV for vulnerabilities...'
              : undefined,
          operation: state.operation,
          trusted: state.trusted,
          warnings: state.warnings,
        },
      },
      state && this.ui.tab !== 'vulnerable' ? this.renderVulnerabilityBanner(state) : undefined,
    );

    // An open crate says why changes are unavailable beside its own buttons, so not here as well.
    if (state?.trusted && state.changesBlockedReason && this.details === undefined) {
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

    const blocked = state.trusted ? state.changesBlockedReason : UNTRUSTED_CHANGES;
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

  /** Why one install cannot be updated from the list, or undefined. */
  private updateBlock = (install: PackageInstall): string | undefined => {
    const project = this.state?.projects.find((candidate) => candidate.uri === install.projectUri);

    return (
      heldReason(install.held) ??
      project?.changeBlockedReason ??
      (install.updateRoute === 'requirement' ? install.requirementBlockedReason : undefined)
    );
  };

  private renderVulnerabilityBanner(state: PackageManagerState): HTMLElement | undefined {
    const vulnerable = state.packages.filter((entry) =>
      entry.installs.some((install) => install.vulnerabilities.length > 0),
    );

    return renderVulnerabilityBanner(
      vulnerable.length,
      vulnerable.some(
        (entry) => entry.highestSeverity === 'critical' || entry.highestSeverity === 'high',
      ),
      ['locked crate', 'locked crates'],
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

    return this.ui.tab === 'browse'
      ? this.renderBrowse()
      : this.renderInstalled(state, this.ui.tab);
  }

  /**
   * Where crates come from: crates.io and the registries and sources the configuration declares.
   * Reading only. The warning about what Open shows is drawn when, and only when, a row has an Open.
   */
  private renderSourcesTab(state: PackageManagerState): HTMLElement {
    const files = hasOpenButton(state.sources)
      ? renderSourceFilesNote({ ...this.note(SOURCE_FILES_NOTE) })
      : undefined;
    const change = this.configChange;
    const roots = state.projects.filter(isWorkspaceRoot);
    const unavailable =
      change.reason ??
      (roots.length === 0 ? 'No Cargo.toml was found in this workspace.' : undefined);

    this.addRegistryForm.update({ blockedReason: unavailable, roots });

    return el(
      'div',
      {},
      renderListHeading(
        formatCount(state.sources.length, 'source'),
        el(
          'span',
          { className: 'heading-actions' },
          files?.button,
          button('Add registry', () => this.openAddRegistry(), {
            attributes: { 'aria-expanded': String(this.addRegistryOpen) },
            disabled: unavailable !== undefined,
            key: 'registry-add',
            title: change.busy ? undefined : unavailable,
          }),
        ),
      ),
      files?.panel,
      this.addRegistryOpen ? this.addRegistryForm.element : undefined,
      renderRegistrySources(
        state.sources,
        {
          open: (uri) => this.host.post({ type: 'openFile', uri }),
          openUserConfig: () => this.host.post({ type: 'openUserConfig' }),
          remove: (key) => this.host.post({ key, type: 'removeRegistry' }),
        },
        change,
      ),
    );
  }

  /**
   * Whether the Cargo configuration can be edited now: it needs a trusted workspace and no change
   * running, but not Cargo, since no Cargo command is run for it.
   */
  private get configChange(): ChangeState {
    const state = this.state;

    if (!state) {
      return { writable: false };
    }

    if (!state.trusted) {
      return { reason: 'Trust this workspace to change its Cargo configuration.', writable: false };
    }

    return state.operation
      ? {
          busy: true,
          reason: `Wait for the current change to finish: ${state.operation}.`,
          writable: false,
        }
      : { writable: true };
  }

  private openAddRegistry(): void {
    this.addRegistryOpen = true;
    this.render();
    this.addRegistryForm.focus();
  }

  /** The address is not kept once the form is gone, whether it was sent or not. */
  private closeAddRegistry(): void {
    this.addRegistryOpen = false;
    this.addRegistryForm.clear();
    this.render();
    this.root.querySelector<HTMLElement>('[data-key="registry-add"]')?.focus();
  }

  private addRegistry(request: AddRegistryRequest): void {
    this.host.post({ ...request, type: 'addRegistry' });
    this.closeAddRegistry();
  }

  private renderInstalled(state: PackageManagerState, kind: ListTab): HTMLElement {
    const container = el('div', {});

    if (state.projects.length === 0) {
      container.append(notice('No Cargo.toml files were found in this workspace.'));
      return container;
    }

    const query = this.ui.query.trim().toLowerCase();
    const packages = state.packages.filter(
      (entry) =>
        entry.id.toLowerCase().includes(query) &&
        this.scopedInstalls(entry).length > 0 &&
        (kind !== 'updates' || this.hasUpdate(entry)) &&
        (kind !== 'vulnerable' || this.isVulnerable(entry)) &&
        (kind !== 'consolidate' || this.isConsolidationCandidate(entry)),
    );
    const unchecked = this.uncheckedCrates(state, kind);

    container.append(...this.renderLockNotices(state));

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
            before: `${formatCount(unchecked.length, 'crate was', 'crates were')} not checked for ${kind === 'updates' ? 'updates' : 'vulnerabilities'}: `,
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
      renderInstalledList(
        packages,
        kind,
        (install) => this.inProjectScope(install),
        {
          consolidatePackages: (ids, projectUris) =>
            this.host.post({ ids, projectUris, type: 'consolidatePackages' }),
          openPackage: (id, origin) => this.choosePackage(id, origin),
          updatePackages: (ids, projectUris) =>
            this.host.post({ ids, lockOnly: false, projectUris, type: 'updatePackages' }),
        },
        this.change,
        this.updateBlock,
        this.consolidateBlock,
        kind === 'updates' ? (entry) => this.renderChoice(entry) : undefined,
      ),
    );
    return container;
  }

  /** A row's tick box on Updates, for a crate Update all would move; none for a held one. */
  private renderChoice(entry: InstalledPackage): HTMLElement | undefined {
    const installs = this.scopedInstalls(entry).filter((install) => install.updateVersion);
    const movable = installs.some(
      (install) =>
        !this.updateBlockForLock(install) &&
        (install.updateRoute === 'lock' || install.lockUpdateVersion !== undefined),
    );

    return movable && !allHeld(installs)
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
   * Update all moves only the lock, so what needs a new requirement stays listed to be updated on
   * its own. The button says how many stay, and when none can move it says so in the list, not only
   * in a tooltip.
   */
  private renderUpdateAll(packages: readonly InstalledPackage[]): HTMLElement[] {
    const installs = packages.flatMap((entry) =>
      this.scopedInstalls(entry).filter((install) => install.updateVersion),
    );
    const movable = installs.filter(
      (install) =>
        !this.updateBlockForLock(install) &&
        (install.updateRoute === 'lock' || install.lockUpdateVersion !== undefined),
    );
    const staying = installs.length - movable.length;
    const nothingToMove = movable.length === 0;
    const change = this.change;
    const { writable } = change;
    // A crate can be chosen when Update all would move it; a held one cannot (see holds.ts).
    const movableIn = (ids: ReadonlySet<string>): string[] => [
      ...new Set(
        movable
          .filter((install) =>
            packages.some((entry) => ids.has(entry.id) && entry.installs.includes(install)),
          )
          .map((install) => install.projectUri),
      ),
    ];
    const choosable = packages
      .filter((entry) => this.scopedInstalls(entry).some((install) => movable.includes(install)))
      .map((entry) => entry.id);
    this.chosenUpdates = pruneSelection(this.chosenUpdates, choosable);
    const none =
      'Update all moves only the lock, and every update here needs a new requirement or cannot be changed.';
    // Behind a button, not a hover: it has to reach the keyboard and a screen reader, and it takes
    // no line of the list until it is asked for.
    const message = !writable
      ? undefined
      : nothingToMove
        ? `${none} Update them one at a time.`
        : staying > 0
          ? `${formatCount(staying, 'update needs', 'updates need')} a new requirement or cannot be changed, so Update all leaves ${staying === 1 ? 'it' : 'them'}: it moves only the lock. The reason is on each row.`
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
                projectUris: movableIn(new Set(ids)),
                type: 'updatePackages',
              }),
            selected: this.chosenUpdates,
          }),
          message
            ? renderInfoButton({
                ...note,
                icon: 'warning',
                label: nothingToMove
                  ? 'Why Update all has nothing to move'
                  : 'Why Update all leaves some updates',
                tone: 'warning',
              })
            : undefined,
          button(
            'Update all',
            () =>
              this.host.post({
                ids: choosable,
                lockOnly: true,
                projectUris: [...new Set(movable.map((install) => install.projectUri))],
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
   * A project with no Cargo.lock is read-only, and says how to change that: one notice for each
   * workspace, since its members share the root's lock. The button is the user's ask for the file.
   */
  private renderLockNotices(state: PackageManagerState): HTMLElement[] {
    const change = this.change;
    const seen = new Set<string>();

    return state.projects.flatMap((project) => {
      const root = project.workspace?.uri ?? project.uri;

      if (!project.canCreateLock || seen.has(root)) {
        return [];
      }

      seen.add(root);
      const name = project.workspace?.name ?? project.name;

      return [
        el(
          'p',
          { className: 'notice' },
          `${name} has no Cargo.lock, so nothing is checked or changed there. `,
          button(
            'Create Cargo.lock',
            () => this.host.post({ projectUris: [project.uri], type: 'createLockfile' }),
            {
              className: 'secondary',
              disabled: !change.writable,
              key: `create-lock:${root}`,
              title: titleReason(change),
            },
          ),
        ),
      ];
    });
  }

  /**
   * Consolidate all acts on every listed crate in the projects the host marked. When nothing can
   * move, the list says so; when some are left, a warning icon beside the button says how many and
   * opens the reason, so neither depends on hovering.
   */
  private renderConsolidateAll(packages: readonly InstalledPackage[]): HTMLElement[] {
    const marked = packages.flatMap((entry) => consolidating(this.scopedInstalls(entry)));
    const movable = marked.filter((install) => !this.consolidateBlock(install));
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
        formatCount(packages.length, 'crate'),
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
                projectUris: [...new Set(movable.map((install) => install.projectUri))],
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

  /** Why the lock of an install cannot be moved, which only its project can say. */
  private updateBlockForLock(install: PackageInstall): string | undefined {
    return (
      heldReason(install.held) ??
      this.state?.projects.find((candidate) => candidate.uri === install.projectUri)
        ?.changeBlockedReason
    );
  }

  /**
   * The crates whose installs in scope could not be checked for what this tab is about, by name, so
   * the tab never reads as a clean bill of health for them.
   */
  private uncheckedCrates(state: PackageManagerState, kind: ListTab): string[] {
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

    for (const error of search?.errors ?? []) {
      container.append(notice(error, 'error'));
    }

    if (!this.ui.query.trim()) {
      container.append(notice('Search crates.io by name, keyword or description.'));
      return container;
    }

    if (!search || (search.loading && search.results.length === 0)) {
      container.append(renderLoadingRow());
      return container;
    }

    if (search.results.length === 0) {
      container.append(notice('No crates match the search.'));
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
        advisoriesOpen: this.disclosures.isOpen('advisories'),
        alternativesOpen: this.installAlternativesOpen,
        id: details.id,
        includePrerelease: state.includePrerelease,
        loading: details.loading,
        projects: state.projects,
        selection: this.selection,
        writable: this.change.writable,
        ...(this.change.reason ? { readOnlyReason: this.change.reason } : {}),
        ...(details.data ? { data: details.data } : {}),
        ...(details.error ? { error: details.error } : {}),
        ...(installed ? { installed } : {}),
        ...(details.version ? { version: details.version } : {}),
      },
      {
        back: () => this.detailsFocus.leave(this.root, () => this.closeDetails()),
        openFile: (uri, find) =>
          this.host.post({ type: 'openFile', uri, ...(find ? { find } : {}) }),
        selectProjects: (projectUris, selected) => {
          setProjectsSelected(this.selection, projectUris, selected);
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
              ...(alternative === 'development' || alternative === 'build'
                ? { kind: alternative }
                : {}),
            });
          }
        },
        selectVersion: (version) => this.requestDetails(details.id, version),
        toggleAdvisories: () => {
          this.disclosures.toggle('advisories');
          this.render();
        },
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
    this.details = undefined;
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

  /** A crate the user chose, as opposed to the one a restored view reopens. */
  private choosePackage(id: string, origin: 'browse' | ListTab): void {
    this.detailsFocus.enter(this.root, () => this.openPackage(id, origin));
  }

  private openPackage(id: string, origin: 'browse' | ListTab = 'installed'): void {
    const installed = this.state?.packages.find((entry) => entry.id === id);
    const scoped = installed ? this.scopedInstalls(installed) : [];
    this.selection = initialProjectSelection(
      scoped.map((install) => install.projectUri),
      this.ui.projectFilter,
      this.state?.projects ?? [],
    );
    // A crate opens on the version a project locked, when there is one the host would accept; one
    // opened from Updates opens on the version it would move to.
    const target =
      origin === 'updates'
        ? scoped.find((install) => install.updateVersion)?.updateVersion
        : scoped.find((install) => install.baseline)?.baseline;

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
    this.installAlternativesOpen = false;
    this.details = undefined;
    this.updateUi({ selectedId: undefined });
    this.render();
  }

  private scopedInstalls(entry: InstalledPackage): PackageInstall[] {
    return entry.installs.filter((install) => this.inProjectScope(install));
  }

  private inProjectScope(install: PackageInstall): boolean {
    return !this.ui.projectFilter || install.projectUri === this.ui.projectFilter;
  }

  /** Listed only when a project in scope has something to move, so a filter never shows a no-op. */
  private isConsolidationCandidate(entry: InstalledPackage): boolean {
    return (
      entry.consolidation?.kind === 'needed' && consolidating(this.scopedInstalls(entry)).length > 0
    );
  }

  /** Crates Consolidate leaves out whole, which the list names rather than lets pass as aligned. */
  private leftOutOfConsolidation(state: PackageManagerState, query: string): InstalledPackage[] {
    return state.packages.filter(
      (entry) =>
        entry.consolidation?.kind === 'unavailable' &&
        entry.id.toLowerCase().includes(query) &&
        this.scopedInstalls(entry).length > 0,
    );
  }

  /** Why one marked install cannot be moved to the target requirement, or undefined. */
  private consolidateBlock = (install: PackageInstall): string | undefined =>
    heldReason(install.held) ??
    consolidationBlock(
      install,
      this.state?.projects.find((candidate) => candidate.uri === install.projectUri)
        ?.changeBlockedReason,
    );

  private isVulnerable(entry: InstalledPackage): boolean {
    return this.scopedInstalls(entry).some((install) => install.vulnerabilities.length > 0);
  }

  private hasUpdate(entry: InstalledPackage): boolean {
    return this.scopedInstalls(entry).some((install) => install.updateVersion);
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
 * What an empty list says. An empty Updates tab only says all is well about what was checked: while
 * crates.io is still being asked it says so, and when some or all crates could not be checked it says
 * that instead of claiming a clean result.
 */
function emptyMessage(
  kind: ListTab,
  context: {
    readonly checking: boolean;
    readonly filtered: boolean;
    readonly leftOut: number;
    readonly unchecked: number;
    readonly unscoped: number;
  },
): string {
  if (context.filtered) {
    return 'No crates match the filter.';
  }

  if (kind === 'installed') {
    return 'No dependencies were found.';
  }

  if (kind === 'consolidate') {
    return context.leftOut > 0
      ? 'No crate that could be compared needs consolidating.'
      : 'No crate is declared with different requirements in different projects.';
  }

  const about = kind === 'updates' ? 'updates' : 'vulnerabilities';

  if (context.checking) {
    return kind === 'updates'
      ? 'Checking crates.io for updates...'
      : 'Checking OSV for vulnerabilities...';
  }

  if (context.unchecked > 0 && context.unchecked >= context.unscoped) {
    return `No crate could be checked for ${about}.`;
  }

  if (kind === 'updates') {
    return context.unchecked > 0
      ? 'All the crates that could be checked are up to date.'
      : 'All crates are up to date.';
  }

  return context.unchecked > 0
    ? 'No known vulnerabilities in the crates that could be checked.'
    : 'No known vulnerabilities were reported for the locked crates.';
}
