import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { JSDOM } from 'jsdom';

import {
  createTabStripState,
  DetailsFocus,
  fitTabs,
  notice,
  preserveViewState,
  renderTabStrip,
  TAB_PANEL_ID,
  tabId,
} from '../webview/chrome';
import type { TabStripState } from '../webview/chrome';
import { renderTabPanel } from '../webview/shell';

const TABS = [
  { id: 'browse', label: 'Browse' },
  { id: 'installed', label: 'Installed' },
  { id: 'vulnerable', label: 'Vulnerable' },
  { id: 'updates', label: 'Updates' },
  { id: 'consolidate', label: 'Consolidate' },
  { id: 'sources', label: 'Sources' },
] as const;
type Id = (typeof TABS)[number]['id'];

describe('fitting the tabs into the width there is', () => {
  // Six tabs of 100px, and a More button of 30.
  const SIX = [100, 100, 100, 100, 100, 100];

  it('shows every tab and no More when they all fit', () => {
    assert.deepEqual(fitTabs(SIX, 600, 30, 0), { overflow: [], visible: [0, 1, 2, 3, 4, 5] });
  });

  it('keeps the tabs that fit beside More, in order, and moves the rest into it', () => {
    // 300 leaves 270 beside More: two tabs.
    assert.deepEqual(fitTabs(SIX, 300, 30, 0), { overflow: [2, 3, 4, 5], visible: [0, 1] });
  });

  it('counts the room More takes only when there is something to put in it', () => {
    assert.deepEqual(fitTabs(SIX, 599, 30, 0).visible, [0, 1, 2, 3, 4]);
  });

  it('swaps the selected tab into view in place of the last one that fitted', () => {
    assert.deepEqual(fitTabs(SIX, 300, 30, 5), { overflow: [1, 2, 3, 4], visible: [0, 5] });
  });

  it('gives up as many tabs as a wide selected tab needs', () => {
    assert.deepEqual(fitTabs([60, 60, 60, 60, 60, 200], 300, 30, 5), {
      overflow: [1, 2, 3, 4],
      visible: [0, 5],
    });
    assert.deepEqual(fitTabs([60, 60, 60, 60, 60, 250], 300, 30, 5), {
      overflow: [0, 1, 2, 3, 4],
      visible: [5],
    });
  });

  it('shows the selected tab even when it alone is wider than the room', () => {
    assert.deepEqual(fitTabs(SIX, 50, 30, 3), { overflow: [0, 1, 2, 4, 5], visible: [3] });
  });

  it('leaves the order alone when the selected tab already fits', () => {
    assert.deepEqual(fitTabs(SIX, 300, 30, 1).visible, [0, 1]);
  });

  it('forgives the fraction of a pixel that measuring rounds away', () => {
    assert.deepEqual(fitTabs([100.3, 100.3, 100.3], 300.5, 30, 0).overflow, []);
  });
});

/** Stands in for the browser's observer, which jsdom does not have: the test says when it fires. */
class FakeResizeObserver {
  static readonly live = new Set<FakeResizeObserver>();
  private readonly targets = new Set<Element>();

  constructor(private readonly callback: () => void) {}

  observe(target: Element): void {
    this.targets.add(target);
    FakeResizeObserver.live.add(this);
  }

  disconnect(): void {
    this.targets.clear();
    FakeResizeObserver.live.delete(this);
  }

  static fire(): void {
    for (const observer of FakeResizeObserver.live) {
      observer.callback();
    }
  }
}

describe('the tab strip', () => {
  let dom: JSDOM;
  let root: HTMLElement;
  let state: TabStripState;
  let selected: Id;
  let counts: Partial<Record<Id, number>>;
  let widths: Record<string, number>;
  let rowWidth: number;

  const document = (): Document => dom.window.document;
  // What an app does: every selection draws the view again, the way a state post does.
  const draw = (): void => {
    preserveViewState(root, () =>
      root.replaceChildren(
        renderTabStrip(
          TABS,
          selected,
          counts,
          (id) => {
            selected = id;
            draw();
          },
          state,
        ),
      ),
    );
  };
  /** Lays the strip out at a width: each tab 100px wide (unless told otherwise), More 30. */
  const layOut = (width: number): void => {
    rowWidth = width;
    FakeResizeObserver.fire();
  };
  const shown = (selector: string): string[] =>
    [...root.querySelectorAll<HTMLElement>(selector)]
      .filter((element) => !element.hidden)
      .map((element) => element.dataset.key ?? '');
  const tabs = (): string[] => shown('[role="tab"]');
  const items = (): string[] => shown('[role="menuitemradio"]');
  const more = (): HTMLButtonElement =>
    root.querySelector('[data-key="tab-more"]') as HTMLButtonElement;
  const menu = (): HTMLElement => root.querySelector('[role="menu"]') as HTMLElement;
  const focused = (): string | undefined =>
    (document().activeElement as HTMLElement | null)?.dataset.key;
  const press = (target: Element, key: string): KeyboardEvent => {
    const event = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
    target.dispatchEvent(event);
    return event;
  };
  const byKey = (key: string): HTMLElement =>
    root.querySelector(`[data-key="${key}"]`) as HTMLElement;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body><div id="root"></div><input id="elsewhere"></body>');
    Object.assign(globalThis, {
      document: dom.window.document,
      ResizeObserver: FakeResizeObserver,
      window: dom.window,
    });
    root = dom.window.document.getElementById('root') as HTMLElement;
    state = createTabStripState();
    selected = 'installed';
    counts = { installed: 24, vulnerable: 2, updates: 5 };
    widths = {};
    rowWidth = 1000;
    dom.window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const key = this.dataset.key ?? '';
      const width = this.classList.contains('tab-row')
        ? rowWidth
        : key === 'tab-more'
          ? 30
          : key.startsWith('tab:')
            ? (widths[key.slice(4)] ?? 100)
            : 0;
      return { bottom: 0, height: 0, left: 0, right: width, top: 0, width, x: 0, y: 0 } as DOMRect;
    };
  });

  afterEach(() => {
    FakeResizeObserver.live.clear();
    Reflect.deleteProperty(globalThis, 'ResizeObserver');
    dom.window.close();
  });

  it('is a tablist with a tab for each view and the selected one marked', () => {
    draw();
    const tablist = root.querySelector('[role="tablist"]') as HTMLElement;

    assert.equal(tablist.getAttribute('aria-label'), 'Package views');
    assert.deepEqual(
      [...tablist.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute('aria-selected')),
      ['false', 'true', 'false', 'false', 'false', 'false'],
    );
    // More sits beside the tablist, not in it: it is not a tab.
    assert.equal(tablist.contains(more()), false);
  });

  it('points each tab at the panel, and names the panel by its tab', () => {
    draw();
    const tab = byKey('tab:installed');

    assert.equal(tab.id, tabId('installed'));
    assert.equal(tab.getAttribute('aria-controls'), TAB_PANEL_ID);

    const panel = renderTabPanel('installed', document().createElement('div'));
    assert.equal(panel.getAttribute('role'), 'tabpanel');
    assert.equal(panel.id, TAB_PANEL_ID);
    assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
    assert.equal(panel.hasAttribute('aria-label'), false);
  });

  it('draws every tab and no More before anything is measured, as jsdom and a wide panel do', () => {
    Reflect.deleteProperty(globalThis, 'ResizeObserver');
    draw();

    assert.equal(tabs().length, 6);
    assert.equal(more().hidden, true);
  });

  it('moves what does not fit into More, and the menu holds exactly those', () => {
    draw();
    layOut(300);

    assert.deepEqual(tabs(), ['tab:browse', 'tab:installed']);
    assert.equal(more().hidden, false);
    assert.equal(more().getAttribute('aria-haspopup'), 'menu');
    assert.equal(more().getAttribute('aria-expanded'), 'false');
    more().click();
    assert.equal(more().getAttribute('aria-expanded'), 'true');
    assert.equal(menu().hidden, false);
    assert.equal(more().getAttribute('aria-controls'), menu().id);
    assert.deepEqual(items(), [
      'tab-menu:vulnerable',
      'tab-menu:updates',
      'tab-menu:consolidate',
      'tab-menu:sources',
    ]);
    // Each choice is one of a set, with its count, and none is the current one: that is a tab.
    for (const item of root.querySelectorAll('[role="menuitemradio"]:not([hidden])')) {
      assert.equal(item.getAttribute('aria-checked'), 'false');
    }
    assert.match(byKey('tab-menu:updates').textContent ?? '', /Updates\s*5/u);
  });

  it('gives More back its room when the panel is widened', () => {
    draw();
    layOut(300);
    layOut(1000);

    assert.equal(tabs().length, 6);
    assert.equal(more().hidden, true);
  });

  it('keeps the measured fit through the redraw a state post causes', () => {
    draw();
    layOut(300);
    FakeResizeObserver.live.clear();

    counts = { ...counts, updates: 6 };
    draw();

    assert.deepEqual(tabs(), ['tab:browse', 'tab:installed']);
  });

  it('swaps a tab chosen from More into the row and gives the focus back to More', () => {
    draw();
    layOut(300);
    more().click();

    byKey('tab-menu:sources').click();
    FakeResizeObserver.fire();

    assert.equal(selected, 'sources');
    assert.deepEqual(tabs(), ['tab:browse', 'tab:sources']);
    assert.equal(menu().hidden, true);
    assert.equal(focused(), 'tab-more');
  });

  it('closes the menu on Escape, from an item or from More, and gives the focus back to More', () => {
    draw();
    layOut(300);
    more().click();
    assert.equal(focused(), 'tab-menu:vulnerable', 'opening moves into the menu');

    const escape = press(byKey('tab-menu:vulnerable'), 'Escape');

    assert.equal(escape.defaultPrevented, true);
    assert.equal(menu().hidden, true);
    assert.equal(more().getAttribute('aria-expanded'), 'false');
    assert.equal(focused(), 'tab-more');
    assert.equal(selected, 'installed');
  });

  it('moves through the menu with the arrow keys, Home and End, wrapping at the ends', () => {
    draw();
    layOut(300);
    more().click();

    press(byKey('tab-menu:vulnerable'), 'ArrowDown');
    assert.equal(focused(), 'tab-menu:updates');
    press(byKey('tab-menu:updates'), 'End');
    assert.equal(focused(), 'tab-menu:sources');
    press(byKey('tab-menu:sources'), 'ArrowDown');
    assert.equal(focused(), 'tab-menu:vulnerable');
    press(byKey('tab-menu:vulnerable'), 'ArrowUp');
    assert.equal(focused(), 'tab-menu:sources');
    press(byKey('tab-menu:sources'), 'Home');
    assert.equal(focused(), 'tab-menu:vulnerable');
  });

  it('opens the menu from the keyboard on its last item with ArrowUp', () => {
    draw();
    layOut(300);
    more().focus();

    press(more(), 'ArrowUp');

    assert.equal(menu().hidden, false);
    assert.equal(focused(), 'tab-menu:sources');
  });

  it('stays open through a state post, with the focus where it was', () => {
    draw();
    layOut(300);
    more().click();
    press(byKey('tab-menu:vulnerable'), 'ArrowDown');

    counts = { ...counts, updates: 7 };
    draw();

    assert.equal(menu().hidden, false);
    assert.equal(focused(), 'tab-menu:updates');
  });

  it('closes when the user clicks away, and gives the focus back to More if it went nowhere', () => {
    draw();
    layOut(300);
    more().click();

    document().body.click();

    assert.equal(menu().hidden, true);
    assert.equal(focused(), 'tab-more');
  });

  it('leaves the focus on what the user clicked away to', () => {
    draw();
    layOut(300);
    more().click();
    const elsewhere = document().getElementById('elsewhere') as HTMLInputElement;

    elsewhere.focus();
    elsewhere.click();

    assert.equal(menu().hidden, true);
    assert.equal(document().activeElement, elsewhere);
  });

  it('is one Tab stop: the selected tab, which the arrow keys, Home and End move and select', () => {
    draw();

    assert.deepEqual(
      [...root.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => tab.tabIndex),
      [-1, 0, -1, -1, -1, -1],
    );

    byKey('tab:installed').focus();
    press(byKey('tab:installed'), 'ArrowRight');
    assert.equal(selected, 'vulnerable');
    assert.equal(focused(), 'tab:vulnerable');
    press(byKey('tab:vulnerable'), 'End');
    assert.equal(focused(), 'tab:sources');
    press(byKey('tab:sources'), 'ArrowRight');
    assert.equal(focused(), 'tab:browse', 'ArrowRight wraps to the first');
    press(byKey('tab:browse'), 'ArrowLeft');
    assert.equal(focused(), 'tab:sources', 'ArrowLeft wraps to the last');
    press(byKey('tab:sources'), 'Home');
    assert.equal(focused(), 'tab:browse');
    assert.equal(selected, 'browse');
    assert.equal(byKey('tab:browse').tabIndex, 0);
  });

  it('moves only between the tabs that are showing; the rest are behind More', () => {
    draw();
    layOut(300);
    byKey('tab:installed').focus();

    press(byKey('tab:installed'), 'ArrowRight');

    assert.equal(selected, 'browse');
    assert.equal(focused(), 'tab:browse');
  });

  it('shows Vulnerable’s count in the error colour, on its tab', () => {
    draw();

    const count = byKey('tab:vulnerable').querySelector('.count') as HTMLElement;
    assert.equal(count.textContent, '2');
    assert.ok(count.classList.contains('urgent'));
    assert.equal(byKey('tab:updates').querySelector('.count.urgent'), null);
  });

  describe('the counts on More', () => {
    /** What More shows, in order: each count's number, and whether it is in the error colour. */
    const onMore = (): string[] =>
      [...more().querySelectorAll<HTMLElement>('.count')]
        .filter((count) => !count.hidden)
        .map((count) => `${count.textContent}${count.classList.contains('urgent') ? '!' : ''}`);

    beforeEach(() => {
      counts = { consolidate: 3, installed: 24, updates: 5, vulnerable: 2 };
    });

    it('are none while everything with a count that asks for action is a tab', () => {
      draw();
      layOut(500);

      assert.deepEqual(tabs(), ['tab:browse', 'tab:installed', 'tab:vulnerable', 'tab:updates']);
      // Consolidate is behind More with a count, which is tidying, not something waiting.
      assert.deepEqual(onMore(), []);
      assert.equal(more().getAttribute('aria-label'), 'More package views');
    });

    it('show Updates’ count in the badge style once Updates is behind More, and say it', () => {
      draw();
      layOut(400);

      assert.deepEqual(tabs(), ['tab:browse', 'tab:installed', 'tab:vulnerable']);
      assert.deepEqual(onMore(), ['5']);
      assert.equal(more().getAttribute('aria-label'), 'More package views, 5 updates');
    });

    it('show Vulnerable’s count in the error colour, then Updates’, when both are behind it', () => {
      draw();
      layOut(300);

      assert.deepEqual(onMore(), ['2!', '5']);
      assert.equal(
        more().getAttribute('aria-label'),
        'More package views, 2 vulnerable, 5 updates',
      );
    });

    it('show only Vulnerable’s when Updates is the selected tab, swapped into the row', () => {
      selected = 'updates';
      draw();
      layOut(300);

      assert.deepEqual(tabs(), ['tab:browse', 'tab:updates']);
      assert.deepEqual(onMore(), ['2!']);
      assert.equal(more().getAttribute('aria-label'), 'More package views, 2 vulnerable');
    });

    it('say one update in the singular', () => {
      counts = { updates: 1 };
      draw();
      layOut(300);

      assert.equal(more().getAttribute('aria-label'), 'More package views, 1 update');
    });

    it('are none when nothing behind More has one', () => {
      counts = { installed: 24 };
      draw();
      layOut(300);

      assert.deepEqual(onMore(), []);
      assert.equal(more().getAttribute('aria-label'), 'More package views');
    });
  });
});

describe('a notice that says something is running', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  it('turns a spinner that assistive technology skips, beside the words it reads', () => {
    const running = notice('Updating a/b...', 'progress');
    const spinner = running.querySelector('.codicon.codicon-loading.codicon-modifier-spin');

    assert.ok(spinner, 'a progress notice has a spinner');
    assert.equal(spinner.getAttribute('aria-hidden'), 'true');
    assert.equal(running.textContent, 'Updating a/b...');
  });

  it('is the only kind of notice with one', () => {
    for (const kind of ['error', 'info', 'warning'] as const) {
      assert.equal(notice('Something', kind).querySelector('.codicon'), null, kind);
    }
  });
});

describe('focus around a package’s details', () => {
  let dom: JSDOM;
  let root: HTMLElement;

  const list = (): void => {
    root.innerHTML =
      '<button data-key="installed:a">a</button><button data-key="installed:b">b</button>';
  };
  const details = (): void => {
    root.innerHTML =
      '<section class="details"><button data-key="details-back">back</button></section>';
  };
  const focused = (): string | undefined =>
    (dom.window.document.activeElement as HTMLElement).dataset.key;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body><div id="root"></div></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
    root = dom.window.document.getElementById('root') as HTMLElement;
  });

  afterEach(() => {
    dom.window.close();
  });

  it('moves to the way back when the details open, so Tab does not start at the top', () => {
    list();
    (root.querySelector('[data-key="installed:b"]') as HTMLElement).focus();

    new DetailsFocus().enter(root, details);

    assert.equal(focused(), 'details-back');
  });

  it('returns to the row that opened them when they close', () => {
    const focus = new DetailsFocus();
    list();
    (root.querySelector('[data-key="installed:b"]') as HTMLElement).focus();
    focus.enter(root, details);

    focus.leave(root, list);

    assert.equal(focused(), 'installed:b');
  });

  it('keeps the first row as the way back when another package is opened from inside the details', () => {
    const focus = new DetailsFocus();
    list();
    (root.querySelector('[data-key="installed:a"]') as HTMLElement).focus();
    focus.enter(root, details);
    focus.enter(root, details);

    focus.leave(root, list);

    assert.equal(focused(), 'installed:a');
  });

  it('leaves focus alone when the row is gone', () => {
    const focus = new DetailsFocus();
    list();
    (root.querySelector('[data-key="installed:a"]') as HTMLElement).focus();
    focus.enter(root, details);

    focus.leave(root, () => {
      root.innerHTML = '';
    });

    assert.equal(dom.window.document.activeElement, dom.window.document.body);
  });
});

/** Every block that holds a sentence the host wrote, which can name a setting, a path or a host. */
const RUNNING_TEXT = ['.notice', '.project-note'];

describe('the shared stylesheet', () => {
  const css = readFileSync(path.join(__dirname, '..', 'media', 'main.css'), 'utf8');

  it('lets the hidden attribute win over the display the rules below set', () => {
    // Without it a hidden toolbar stayed on screen on Sources, though the attribute was set.
    assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/u);
  });

  it('draws the focus ring of a filled button outside it, where its own fill cannot hide it', () => {
    const rule =
      /button:not\(([^)]*)\):focus-visible\s*\{\s*border-color:\s*transparent;\s*outline-offset:\s*2px;?\s*\}/u.exec(
        css,
      );

    // The border goes while the ring is there, or a theme that sets one shows two rings.
    assert.ok(rule, 'a rule offsets the ring of a button and clears its border');
    // These sit flush in a row, a strip or a header, and keep the ring inside.
    for (const flush of ['tab', 'row-main', 'accordion-header', 'inline-link', 'icon-button']) {
      assert.match(rule[1] ?? '', new RegExp(`\\.${flush}\\b`, 'u'), flush);
    }
  });

  it('stops every spinning icon when VS Code asks for less motion', () => {
    // The body class is VS Code's (workbench.reduceMotion); the audit checks that nothing moves under it.
    assert.match(
      css,
      /\.vscode-reduce-motion \.codicon\.codicon-modifier-spin\s*\{\s*animation:\s*none;?\s*\}/u,
    );
  });

  it('wraps running text inside a word when the word is wider than the panel', () => {
    // A setting id, a path or a host has no space to break at, and a side panel is narrow: without
    // this the end of the sentence was cut off at the panel's edge.
    for (const selector of RUNNING_TEXT) {
      const rule = new RegExp(
        `(?:^|[},])\\s*${selector.replaceAll('.', '\\.')}\\s*(?:,[^{]*)?\\{[^}]*overflow-wrap:\\s*anywhere`,
        'mu',
      );

      assert.match(css, rule, selector);
    }
  });
});
