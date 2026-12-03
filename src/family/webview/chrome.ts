import { formatCount } from '../text';
import { codicon, el } from './dom';

export type NoticeKind = 'error' | 'info' | 'progress' | 'warning';

/**
 * A notice that says something is running turns a spinner beside its words. The words are what
 * assistive technology reads, so the spinner is decorative; the stylesheet stops it when the user
 * asked VS Code for less motion.
 */
export function notice(message: string, kind: NoticeKind = 'info'): HTMLElement {
  return el(
    'p',
    { attributes: kind === 'error' ? { role: 'alert' } : {}, className: `notice ${kind}` },
    kind === 'progress' ? codicon('loading', 'codicon-modifier-spin') : undefined,
    message,
  );
}

export interface TabDefinition<Id extends string> {
  readonly id: Id;
  readonly label: string;
}

/** The panel every tab controls: one panel, whose content is the selected tab's. */
export const TAB_PANEL_ID = 'tab-panel';

export function tabId(id: string): string {
  return `tab-${id}`;
}

/**
 * The counts that ask for action, which More carries while their tab is behind it, in this order:
 * Vulnerable's in the error colour, then Updates' in the badge style. Installed and Consolidate count
 * what there is and what could be tidied, so their counts stay in the menu. One rule for every
 * manager, like `isSourcesTab`.
 */
const COUNTS_ON_MORE: readonly {
  readonly id: string;
  readonly words: readonly [singular: string, plural: string];
  readonly urgent?: true;
}[] = [
  { id: 'vulnerable', urgent: true, words: ['vulnerable', 'vulnerable'] },
  { id: 'updates', words: ['update', 'updates'] },
];

function isUrgentTab(id: string): boolean {
  return COUNTS_ON_MORE.some((entry) => entry.id === id && entry.urgent);
}

export interface TabFit {
  /** Indexes of the tabs drawn in the row, in order. */
  readonly visible: readonly number[];
  /** Indexes of the tabs behind More, in order; empty when everything fits and More is not drawn. */
  readonly overflow: readonly number[];
}

/** Measured widths are fractional and their sum gathers rounding; this much is not a real overflow. */
const FIT_TOLERANCE = 0.5;

/**
 * Which tabs fit in `available` pixels, as VS Code's own panel titles decide: every tab when they
 * all fit, otherwise as many as fit in order beside More, with the selected tab always among them,
 * taking the place of the last that fitted. Pure, so it is tested with plain numbers; the strip
 * measures and calls it.
 */
export function fitTabs(
  widths: readonly number[],
  available: number,
  moreWidth: number,
  selectedIndex: number,
): TabFit {
  const all = widths.map((_, index) => index);
  const total = widths.reduce((sum, width) => sum + width, 0);

  if (total <= available + FIT_TOLERANCE) {
    return { overflow: [], visible: all };
  }

  const room = available - moreWidth + FIT_TOLERANCE;
  const visible: number[] = [];
  let used = 0;

  for (const [index, width] of widths.entries()) {
    if (used + width > room) {
      break;
    }

    visible.push(index);
    used += width;
  }

  const selectedWidth = widths[selectedIndex];

  if (selectedWidth !== undefined && !visible.includes(selectedIndex)) {
    while (visible.length > 0 && used + selectedWidth > room) {
      used -= widths[visible.pop() as number] ?? 0;
    }

    visible.push(selectedIndex);
    visible.sort((a, b) => a - b);
  }

  return { overflow: all.filter((index) => !visible.includes(index)), visible };
}

/**
 * What the strip keeps between draws. Every state post draws the view again, so the app creates one
 * and passes it in, as it does `DisclosureState`: it holds the last measurements (so a redraw is laid
 * out at once, before the observer measures again), the observer that measures, and whether the
 * More menu is open.
 */
export interface TabStripState {
  /** The latest row drawn, which the observer watches and a click away is judged against. */
  row?: HTMLElement;
  /** Lays out the latest row from fresh measurements. */
  measure?: () => void;
  menuOpen: boolean;
  /** What was measured last, keyed by tab id so a redraw can use it before it is measured again. */
  widths: Map<string, number>;
  available?: number;
  moreWidth: number;
  observer?: ResizeObserver;
  selected?: string;
  clickAwayListening: boolean;
  /** The latest draw's own ways to close the menu and return to More, for the click-away listener. */
  closeMenu?: () => void;
  focusMore?: () => void;
}

export function createTabStripState(): TabStripState {
  return { clickAwayListening: false, menuOpen: false, moreWidth: 0, widths: new Map() };
}

const MENU_ID = 'tab-more-menu';

/**
 * The view tabs, in one row that never scrolls: the tabs that fit stay as tabs and the rest go into
 * a More menu at the end of the row. The tablist follows the WAI-ARIA tabs pattern (one Tab stop,
 * the arrow keys, Home and End move and select); More is a menu button beside it, not in it.
 *
 * The menu floats over the rows, which nothing else here does (see `disclosure.ts`). It is a chooser,
 * not information: it closes when a view is chosen, on Escape and on a click away, so it never stays
 * over anything ([why](../../../docs/architecture/package-manager-family.md#the-tab-strip)).
 */
export function renderTabStrip<Id extends string>(
  tabs: readonly TabDefinition<Id>[],
  selected: Id,
  counts: Readonly<Partial<Record<Id, number>>>,
  onSelect: (id: Id) => void,
  state: TabStripState,
): HTMLElement {
  // A selection made anywhere (a tab, the host's showTab) is a move on: the menu has done its job.
  if (state.selected !== selected) {
    state.menuOpen = false;
    state.selected = selected;
  }

  const choose = (id: Id, refocus: () => void): void => {
    state.menuOpen = false;
    onSelect(id);
    refocus();
  };
  const countOf = (tab: TabDefinition<Id>): HTMLElement | undefined => {
    const count = counts[tab.id];
    return count
      ? el('span', { className: isUrgentTab(tab.id) ? 'count urgent' : 'count' }, String(count))
      : undefined;
  };

  const tabButtons = tabs.map((tab) =>
    el(
      'button',
      {
        attributes: {
          'aria-controls': TAB_PANEL_ID,
          'aria-selected': String(selected === tab.id),
          id: tabId(tab.id),
          role: 'tab',
          tabindex: selected === tab.id ? '0' : '-1',
          type: 'button',
        },
        className: selected === tab.id ? 'tab selected' : 'tab',
        key: `tab:${tab.id}`,
        onClick: () => choose(tab.id, () => undefined),
      },
      tab.label,
      countOf(tab),
    ),
  );
  const tablist = el(
    'div',
    { attributes: { 'aria-label': 'Package views', role: 'tablist' }, className: 'tabs' },
    ...tabButtons,
  );
  tablist.addEventListener('keydown', (event) => {
    const showing = tabs.filter((_, index) => !tabButtons[index]?.hidden);
    const at = showing.findIndex((tab) => tab.id === selected);
    const next = {
      ArrowLeft: showing[(at - 1 + showing.length) % showing.length],
      ArrowRight: showing[(at + 1) % showing.length],
      End: showing.at(-1),
      Home: showing[0],
    }[event.key];

    if (!next) {
      return;
    }

    event.preventDefault();
    choose(next.id, () =>
      state.row?.querySelector<HTMLElement>(`[data-key="tab:${next.id}"]`)?.focus(),
    );
  });

  // Each count More can carry, drawn once and shown only while its tab is behind More.
  const moreCounts = COUNTS_ON_MORE.flatMap((entry) => {
    const index = tabs.findIndex((tab) => tab.id === entry.id);
    const tab = tabs[index];
    const badge = tab && countOf(tab);
    return badge ? [{ badge, count: counts[tab.id] ?? 0, index, words: entry.words }] : [];
  });
  const more = el(
    'button',
    {
      attributes: {
        'aria-controls': MENU_ID,
        'aria-expanded': String(state.menuOpen),
        'aria-haspopup': 'menu',
        'aria-label': 'More package views',
        title: 'More package views',
        type: 'button',
      },
      className: 'icon-button tab-more',
      key: 'tab-more',
      onClick: () => setMenu(!state.menuOpen, 'first'),
    },
    codicon('ellipsis'),
    ...moreCounts.map((entry) => entry.badge),
  );
  more.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.menuOpen) {
      event.preventDefault();
      event.stopPropagation();
      setMenu(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setMenu(true, event.key === 'ArrowDown' ? 'first' : 'last');
    }
  });

  const items = tabs.map((tab) =>
    el(
      'button',
      {
        attributes: {
          'aria-checked': 'false',
          role: 'menuitemradio',
          tabindex: '-1',
          type: 'button',
        },
        className: 'tab-menu-item',
        key: `tab-menu:${tab.id}`,
        onClick: () => choose(tab.id, () => focusMore()),
      },
      el('span', { className: 'tab-menu-label' }, tab.label),
      countOf(tab),
    ),
  );
  const menu = el(
    'div',
    {
      attributes: { 'aria-label': 'More package views', id: MENU_ID, role: 'menu' },
      className: 'tab-menu',
    },
    ...items,
  );
  menu.hidden = !state.menuOpen;
  menu.addEventListener('keydown', (event) => {
    const showing = items.filter((item) => !item.hidden);
    const at = showing.indexOf(document.activeElement as HTMLButtonElement);
    const target = {
      ArrowDown: showing[(at + 1) % showing.length],
      ArrowUp: showing[(at - 1 + showing.length) % showing.length],
      End: showing.at(-1),
      Home: showing[0],
    }[event.key];

    if (target) {
      event.preventDefault();
      target.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setMenu(false);
      focusMore();
    } else if (event.key === 'Tab') {
      // Tab leaves the menu for wherever it goes next, as a menu does; it does not stay open behind.
      setMenu(false);
    }
  });

  const row = el('div', { className: 'tab-row' }, tablist, more, menu);

  function focusMore(): void {
    const current = state.row?.querySelector<HTMLElement>('[data-key="tab-more"]');
    (current && !current.hidden
      ? current
      : state.row?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]')
    )?.focus();
  }

  function setMenu(open: boolean, focus?: 'first' | 'last'): void {
    state.menuOpen = open;
    menu.hidden = !open;
    more.setAttribute('aria-expanded', String(open));

    if (open && focus) {
      const showing = items.filter((item) => !item.hidden);
      (focus === 'first' ? showing[0] : showing.at(-1))?.focus();
    }
  }

  /** Shows the tabs a fit keeps, puts the rest in the menu, and says on More what is behind it. */
  function apply(fit: TabFit): void {
    for (const [index, button] of tabButtons.entries()) {
      button.hidden = !fit.visible.includes(index);
    }

    for (const [index, item] of items.entries()) {
      item.hidden = !fit.overflow.includes(index);
    }

    more.hidden = fit.overflow.length === 0;
    const said = ['More package views'];

    for (const entry of moreCounts) {
      entry.badge.hidden = !fit.overflow.includes(entry.index);

      if (!entry.badge.hidden) {
        said.push(formatCount(entry.count, ...entry.words));
      }
    }

    // The badges are numbers alone, so the name says what each one counts.
    more.setAttribute('aria-label', said.join(', '));

    if (more.hidden && state.menuOpen) {
      setMenu(false);
    }
  }

  function lastFit(): TabFit {
    const widths = tabs.map((tab) => state.widths.get(tab.id));

    if (state.available === undefined || widths.some((width) => width === undefined)) {
      return { overflow: [], visible: tabs.map((_, index) => index) };
    }

    return fitTabs(
      widths as number[],
      state.available,
      state.moreWidth,
      tabs.findIndex((tab) => tab.id === selected),
    );
  }

  /** Measures each tab and More at their natural width, then lays the row out from that. */
  function measure(): void {
    for (const button of tabButtons) {
      button.hidden = false;
    }

    more.hidden = false;

    // Measured with every count it can carry, so one appearing later cannot push a tab out of line.
    for (const entry of moreCounts) {
      entry.badge.hidden = false;
    }

    for (const [index, tab] of tabs.entries()) {
      state.widths.set(tab.id, tabButtons[index]?.getBoundingClientRect().width ?? 0);
    }

    state.moreWidth = more.getBoundingClientRect().width;
    state.available = contentWidth(row);
    apply(lastFit());
  }

  apply(lastFit());
  state.row = row;
  state.measure = measure;
  state.closeMenu = () => setMenu(false);
  state.focusMore = focusMore;
  observe(state);
  listenForClickAway(state);

  return row;
}

/** One observer for the life of the view, moved to each new row; it fires once on every observe. */
function observe(state: TabStripState): void {
  const Observer = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;

  if (!Observer || !state.row) {
    return;
  }

  state.observer ??= new Observer(() => state.measure?.());
  state.observer.disconnect();
  state.observer.observe(state.row);
}

/**
 * A click outside the row closes the menu. The focus goes back to More only when the click left it
 * nowhere (on the page, or in the menu that just closed), so a click into the search box keeps it.
 */
function listenForClickAway(state: TabStripState): void {
  if (state.clickAwayListening) {
    return;
  }

  state.clickAwayListening = true;
  // Installed once; each draw replaces `closeMenu` and `focusMore`, so it reads them from the state.
  document.addEventListener('click', (event) => {
    if (!state.menuOpen || !state.row || state.row.contains(event.target as Node)) {
      return;
    }

    state.closeMenu?.();
    const active = document.activeElement;

    if (!active || active === document.body || state.row.contains(active)) {
      state.focusMore?.();
    }
  });
}

/** The width inside an element's padding, which is the room the row has for tabs and More. */
function contentWidth(element: HTMLElement): number {
  const style = window.getComputedStyle(element);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return element.getBoundingClientRect().width - padding;
}

/**
 * Re-renders from scratch while keeping what the user was doing: the focused control (found again
 * by its `data-key`) and the page scroll. The tab strip never scrolls, so it has nothing to keep.
 */
export function preserveViewState(root: HTMLElement, render: () => void): void {
  const focusKey = activeKey();
  const scrollY = window.scrollY;

  render();

  if (focusKey) {
    focusByKey(root, focusKey, { preventScroll: true });
  }

  if (window.scrollY !== scrollY) {
    window.scrollTo(0, scrollY);
  }
}

function focusByKey(root: HTMLElement, key: string, options?: FocusOptions): void {
  [...root.querySelectorAll<HTMLElement>('[data-key]')]
    .find((candidate) => candidate.dataset.key === key)
    ?.focus(options);
}

/**
 * Opening a package's details replaces the list the user was tabbing through, and the control they
 * were on goes with it, so the next Tab would start again at the top of the view. Focus goes to the
 * details' way back instead, and returns to the row that opened them when they close.
 */
export class DetailsFocus {
  private opener: string | undefined;

  /** Runs `open`, which draws the details, for a package the user chose. */
  enter(root: HTMLElement, open: () => void): void {
    // Opening another package from inside the details leaves the row that began it as the way back.
    if (!root.querySelector('.details')) {
      this.opener = activeKey();
    }

    open();
    focusByKey(root, 'details-back');
  }

  /** Runs `close`, which draws the list again. */
  leave(root: HTMLElement, close: () => void): void {
    const opener = this.opener;
    this.opener = undefined;
    close();

    if (opener) {
      focusByKey(root, opener);
    }
  }
}

function activeKey(): string | undefined {
  return (document.activeElement as HTMLElement | null)?.dataset?.key;
}
