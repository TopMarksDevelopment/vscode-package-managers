import { MAX_SCOPED_PROJECTS, TOO_MANY_PROJECTS } from '../projectScope';
import { formatCount } from '../text';
import { notice, TAB_PANEL_ID, tabId } from './chrome';
import type { TabDefinition } from './chrome';
import { button, codicon, el } from './dom';
import { projectLabel } from './format';

/*
 * The parts of a manager's webview app that are the same whatever it manages. Each app still owns its
 * message handling, tab set, state and wording, and passes them in; nothing here knows a manager.
 */

/** What every manager persists across webview reloads; a manager may keep more beside it. */
export interface CommonUiState<Tab extends string> {
  readonly projectFilter: string;
  readonly query: string;
  /** Present, and true, only while the user has hidden the filters; showing them is the default. */
  readonly filtersHidden?: boolean;
  readonly selectedId?: string;
  readonly tab: Tab;
}

export type UiChanges<Ui> = { readonly [Key in keyof Ui]?: Ui[Key] | undefined };

/** Webview state is untrusted until read: anything of the wrong shape falls back to the default. */
export function persistedText(value: unknown, key: string): string {
  const field =
    typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)[key]
      : undefined;
  return typeof field === 'string' ? field : '';
}

export function readPersistedUi<Tab extends string>(
  value: unknown,
  tabs: readonly TabDefinition<Tab>[],
  defaultTab: Tab,
): CommonUiState<Tab> {
  const tab = tabs.find((candidate) => candidate.id === persistedText(value, 'tab'))?.id;
  const selectedId = persistedText(value, 'selectedId');
  const hidden =
    typeof value === 'object' && value !== null && (value as Record<string, unknown>).filtersHidden;

  return {
    projectFilter: persistedText(value, 'projectFilter'),
    query: persistedText(value, 'query'),
    tab: tab ?? defaultTab,
    ...(hidden === true ? { filtersHidden: true } : {}),
    ...(selectedId ? { selectedId } : {}),
  };
}

/**
 * Applies changes to the persisted state. An omitted or undefined field keeps its value, except
 * `selectedId` and `filtersHidden`, where an explicit undefined clears it.
 */
export function applyUiChanges<Ui extends CommonUiState<string>>(
  current: Ui,
  changes: UiChanges<Ui>,
): Ui {
  const next = { ...current } as unknown as Record<string, unknown>;

  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) {
      next[key] = value;
    }
  }

  for (const key of ['filtersHidden', 'selectedId'] as const) {
    const value = key in changes ? changes[key] : current[key];

    if (value) {
      next[key] = value;
    } else {
      Reflect.deleteProperty(next, key);
    }
  }

  return next as unknown as Ui;
}

export interface Toolbar {
  readonly filters: HTMLElement;
  readonly input: HTMLInputElement;
  readonly toolbar: HTMLElement;
}

/**
 * The toolbar is created once and never re-rendered, so the search box keeps focus and IME state
 * while the rest of the view re-renders around it.
 */
export function createToolbar(initialQuery: string, onInput: () => void): Toolbar {
  const input = el('input', {
    attributes: { autocomplete: 'off', spellcheck: 'false', type: 'search' },
    key: 'query',
    onInput,
  });
  input.value = initialQuery;
  const filters = el('div', { className: 'toolbar-row filters' });
  const search = el('label', { className: 'search' }, codicon('search', 'search-icon'), input);
  const toolbar = el('header', { className: 'toolbar' }, search, filters);

  return { filters, input, toolbar };
}

/**
 * The Sources tab is about where packages come from, not about packages, so the toolbar, the
 * vulnerability banner and the lookup notice are all hidden there. One rule for every manager.
 */
export function isSourcesTab(tab: string): boolean {
  return tab === 'sources';
}

/**
 * While a package's details are open the toolbar has nothing to act on: its search filters a list
 * that is not shown and its pickers scope one. Hiding it there gives back its whole height.
 */
export function setToolbarVisibility(
  toolbar: HTMLElement,
  tab: string,
  detailing = false,
  filtersHidden?: boolean,
): void {
  toolbar.hidden = isSourcesTab(tab) || detailing || !filtersAreShown(tab, filtersHidden);
}

/**
 * The search box, the project picker and the pre-release switch are all filters, so one control
 * shows or hides the three, and hiding gives back the toolbar's height. Browse is a search over the
 * sources, so it always has its toolbar.
 */
export function filtersAreShown(tab: string, hidden: boolean | undefined): boolean {
  return tab === 'browse' || hidden !== true;
}

/** What the filter button in the view's title bar offers: nothing where it would change nothing. */
export interface FiltersToggleState {
  readonly available: boolean;
  /** Whether the filters are showing now, which decides whether the button shows or hides them. */
  readonly shown: boolean;
}

export function filtersToggleState(
  tab: string,
  detailing: boolean,
  hidden: boolean | undefined,
): FiltersToggleState {
  return {
    available: tab !== 'browse' && !isSourcesTab(tab) && !detailing,
    shown: hidden !== true,
  };
}

/**
 * The button lives in the host's title bar, so the host has to be told what it should offer. A
 * render follows every state post, and only a change is worth a message.
 */
export function createFiltersReporter(
  post: (state: FiltersToggleState) => void,
): (state: FiltersToggleState) => void {
  let last: FiltersToggleState | undefined;

  return (state) => {
    if (last?.available === state.available && last.shown === state.shown) {
      return;
    }

    last = state;
    post(state);
  };
}

/**
 * What hiding or showing the filters changes. Hiding forgets the text typed in the search box, which
 * has no other trace; the project and pre-release choices are settings the user made, so hiding
 * their controls does not undo them.
 */
export function filtersToggleChanges(hide: boolean): {
  readonly filtersHidden?: boolean | undefined;
  readonly query?: string;
} {
  return hide ? { filtersHidden: true, query: '' } : { filtersHidden: undefined };
}

export function setSearchPlaceholder(input: HTMLInputElement, placeholder: string): void {
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
}

export interface ProjectOption {
  readonly name: string;
  readonly relativePath: string;
  readonly uri: string;
}

/** With one project there is nothing to choose between, so no picker is drawn. */
export function renderProjectFilter(
  projects: readonly ProjectOption[],
  selectedUri: string,
  onChange: (uri: string) => void,
): HTMLElement | undefined {
  if (projects.length < 2) {
    return undefined;
  }

  const select = el('select', {
    attributes: { 'aria-label': 'Projects' },
    key: 'project-filter',
    onChange: (event) => onChange((event.target as HTMLSelectElement).value),
  });
  select.append(el('option', { attributes: { value: '' } }, 'All projects'));

  for (const project of projects) {
    const option = el(
      'option',
      { attributes: { value: project.uri } },
      projectLabel(project, projects),
    );
    option.selected = project.uri === selectedUri;
    select.append(option);
  }

  return select;
}

export function renderPrereleaseToggle(
  checked: boolean,
  onChange: (checked: boolean) => void,
): HTMLElement {
  const checkbox = el('input', {
    attributes: { type: 'checkbox' },
    key: 'prerelease',
    onChange: (event) => onChange((event.target as HTMLInputElement).checked),
  });
  checkbox.checked = checked;

  return el('label', { className: 'prerelease' }, checkbox, 'Include prerelease');
}

/** What the notices above the content say, phrased by the manager that owns the wording. */
export interface StatusNotices {
  /** Shown while discovery has not produced a state yet. */
  readonly discovering: string;
  /** Set once a state has arrived; its absence means the first state is still loading. */
  readonly state?:
    | {
        readonly failed: boolean;
        /** Shown, as progress, while a lookup runs and this tab is one that benefits from it. */
        readonly lookup?: string | undefined;
        readonly loading: boolean;
        readonly operation?: string | undefined;
        readonly trusted: boolean;
        readonly warnings: readonly string[];
      }
    | undefined;
  /** A package's details are open: the banner is about the list, so it is left out. */
  readonly detailing?: boolean;
  /** The selected tab; on Sources the lookup notice and the vulnerability banner are left out. */
  readonly tab: string;
  readonly untrusted: string;
}

export function renderStatusNotices(
  status: StatusNotices,
  vulnerabilityBanner: HTMLElement | undefined,
): HTMLElement[] {
  const state = status.state;

  if (!state || state.loading) {
    return [
      el('p', { attributes: { 'aria-live': 'polite' }, className: 'summary' }, status.discovering),
    ];
  }

  const notices: HTMLElement[] = [];

  if (!state.trusted) {
    notices.push(notice(status.untrusted));
  }

  for (const warning of state.warnings) {
    notices.push(notice(warning, state.failed ? 'error' : 'info'));
  }

  const onSources = isSourcesTab(status.tab);

  if (state.operation) {
    notices.push(notice(`${state.operation}...`, 'progress'));
  } else if (state.lookup && !onSources) {
    notices.push(notice(state.lookup, 'progress'));
  }

  if (vulnerabilityBanner && showsVulnerabilityBanner(status.tab, status.detailing === true)) {
    notices.push(vulnerabilityBanner);
  }

  return notices;
}

/**
 * The banner points at packages already installed, so it belongs on the tabs that list them. Browse
 * is for finding new ones, Sources is about where they come from, and an open package shows its own
 * advisories. One rule for every manager.
 */
export function showsVulnerabilityBanner(tab: string, detailing: boolean): boolean {
  return !detailing && !isSourcesTab(tab) && tab !== 'browse';
}

/**
 * Unlike the startup notification this cannot be dismissed, so a vulnerability stays visible for as
 * long as it is installed. The manager decides whether the tab already lists the packages, and
 * passes the count and severity of what it found.
 */
export function renderVulnerabilityBanner(
  count: number,
  severe: boolean,
  nouns: readonly [singular: string, plural: string],
  onShow: () => void,
): HTMLElement | undefined {
  if (count === 0) {
    return undefined;
  }

  return el(
    'p',
    { className: `notice warning vulnerability-banner${severe ? ' severe' : ''}` },
    `${formatCount(count, `${nouns[0]} has`, `${nouns[1]} have`)} known vulnerabilities. `,
    button('Show', onShow, { className: 'secondary', key: 'show-vulnerable' }),
  );
}

export function renderLoadingRows(): HTMLElement {
  return el(
    'div',
    {},
    ...Array.from({ length: 4 }, () =>
      el('div', { attributes: { 'aria-hidden': 'true' }, className: 'loading-row' }),
    ),
  );
}

export function renderLoadingRow(): HTMLElement {
  return el('div', { attributes: { 'aria-hidden': 'true' }, className: 'loading-row' });
}

/** Named by the selected tab, which is always drawn: it is never the one moved behind More. */
export function renderTabPanel(tab: string, content: HTMLElement): HTMLElement {
  return el(
    'main',
    {
      attributes: { 'aria-labelledby': tabId(tab), id: TAB_PANEL_ID, role: 'tabpanel' },
      className: 'content',
    },
    content,
  );
}

/** A count on the left and the one action that applies to the whole list on the right. */
export function renderListHeading(text: string, action?: HTMLElement): HTMLElement {
  return el('div', { className: 'list-heading' }, el('span', {}, text), action);
}

export function renderLoadMore(loading: boolean, onClick: () => void): HTMLElement {
  return button(loading ? 'Loading...' : 'Load more', onClick, {
    className: 'secondary load-more',
    disabled: loading,
    key: 'load-more',
  });
}

/** Re-arms one timer per call so a burst of keystrokes runs the action once, after the pause. */
export function createDebouncer(): (action: () => void, delayMs: number) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return (action, delayMs) => {
    clearTimeout(timer);
    timer = setTimeout(action, delayMs);
  };
}

/** Adds or removes every given project, which is how the details checkboxes and Select all work. */
export function setProjectsSelected(
  selection: Set<string>,
  projectUris: readonly string[],
  selected: boolean,
): void {
  for (const uri of projectUris) {
    if (selected) {
      selection.add(uri);
    } else {
      selection.delete(uri);
    }
  }
}

/**
 * The projects ticked when a package opens: where it is already declared, else the filtered project,
 * else the only project, else none.
 */
export function initialProjectSelection(
  declaredIn: readonly string[],
  projectFilter: string,
  projects: readonly { readonly uri: string }[],
): Set<string> {
  return new Set(
    declaredIn.length > 0
      ? declaredIn
      : projectFilter
        ? [projectFilter]
        : projects.length === 1
          ? [projects[0]?.uri ?? '']
          : [],
  );
}

/**
 * The projects a bulk change is sent for: the one the picker names, or every project, so the host
 * changes no project the list was not showing. Past the limit a message may carry, the change is not
 * offered and the reason is given instead, to be shown with the disabled actions.
 */
export function scopeUris(
  projectFilter: string,
  projects: readonly { readonly uri: string }[],
): { readonly uris: string[] } | { readonly refused: string } {
  const uris = projectFilter ? [projectFilter] : projects.map((project) => project.uri);
  return uris.length > MAX_SCOPED_PROJECTS ? { refused: TOO_MANY_PROJECTS } : { uris };
}
