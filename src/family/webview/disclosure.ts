import { codicon, el } from './dom';
import { highestSeverityLabel } from './format';
import type { Severity } from './format';

/*
 * Text that is behind a button rather than behind a hover. A hover-only tooltip cannot be reached
 * from the keyboard or by touch and a screen reader may never say it, so anything the view has to
 * tell the user goes behind one of these instead: a real button with `aria-expanded`, that opens a
 * panel in place (nothing floats over the rows), stays open until it is closed, and closes with
 * Escape, which puts the focus back on the button. The tab strip's More menu is the one exception,
 * because it is a chooser that closes once used: docs/architecture/package-manager-family.md says why.
 */

/** Which disclosures are open. Every state post draws the view again, so the app has to keep this. */
export interface DisclosureState {
  readonly isOpen: (key: string) => boolean;
  /** Forgets what is open, for when the user moves to another part of the view. */
  readonly reset: () => void;
  readonly toggle: (key: string) => void;
}

export function createDisclosureState(): DisclosureState {
  const open = new Set<string>();

  return {
    isOpen: (key) => open.has(key),
    reset: () => open.clear(),
    toggle: (key) => {
      if (!open.delete(key)) {
        open.add(key);
      }
    },
  };
}

/**
 * What a disclosure needs from the app that keeps its state: whether it is open and how to flip it,
 * which draws the view again, since every state post does.
 */
export function bindDisclosure(
  state: DisclosureState,
  key: string,
  redraw: () => void,
): DisclosureOptions {
  return {
    key,
    onToggle: () => {
      state.toggle(key);
      redraw();
    },
    open: state.isOpen(key),
  };
}

export interface DisclosureOptions {
  /** Identifies the button, so focus survives the redraw that opening causes. */
  readonly key: string;
  readonly onToggle: () => void;
  readonly open: boolean;
}

/** The id of the panel a disclosure opens, for anything that wants to point at it. */
export function disclosurePanelId(key: string): string {
  return `disclosure-${key.replace(/[^A-Za-z0-9_-]+/gu, '-')}`;
}

/** Escape closes an open panel and returns to its button, whichever of the two has the focus. */
function closeOnEscape(options: DisclosureOptions): (event: KeyboardEvent) => void {
  return (event) => {
    if (event.key !== 'Escape' || !options.open) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    options.onToggle();
    [...document.querySelectorAll<HTMLElement>('[data-key]')]
      .find((candidate) => candidate.dataset.key === options.key)
      ?.focus();
  };
}

function withEscape<Target extends HTMLElement>(
  target: Target,
  options: DisclosureOptions,
): Target {
  target.addEventListener('keydown', closeOnEscape(options));
  return target;
}

/**
 * An icon with nothing beside it, for a note that is not worth a line of its own. It has a name for
 * assistive technology, changes its background under the pointer and when open, and is borderless
 * so it sits beside a button without looking like another action.
 */
export function renderInfoButton(
  options: DisclosureOptions & {
    readonly icon: string;
    /** What it opens, said as a name: for example "Why some updates are left out". */
    readonly label: string;
    /** A warning takes the warning colour until it is opened. */
    readonly tone?: 'warning';
  },
): HTMLButtonElement {
  return withEscape(
    el(
      'button',
      {
        attributes: {
          'aria-controls': disclosurePanelId(options.key),
          'aria-expanded': String(options.open),
          'aria-label': options.label,
          type: 'button',
        },
        className: options.tone
          ? `icon-button info-button ${options.tone}`
          : 'icon-button info-button',
        key: options.key,
        onClick: options.onToggle,
        title: options.label,
      },
      codicon(options.icon),
    ),
    options,
  );
}

/**
 * The whole header is the button, so the text on the left is never squeezed by a button of its own,
 * and the chevron at the end turns when the panel is open.
 */
export function renderAccordionHeader(
  options: DisclosureOptions & { readonly children: readonly Node[] },
): HTMLButtonElement {
  return withEscape(
    el(
      'button',
      {
        attributes: {
          'aria-controls': disclosurePanelId(options.key),
          'aria-expanded': String(options.open),
          type: 'button',
        },
        className: 'accordion-header',
        key: options.key,
        onClick: options.onToggle,
      },
      ...options.children,
      codicon(options.open ? 'chevron-down' : 'chevron-right'),
    ),
    options,
  );
}

/** What the button opens. It is always in the document, and hidden while closed. */
export function renderDisclosurePanel(
  options: DisclosureOptions & { readonly tone?: 'warning' },
  ...content: (Node | string)[]
): HTMLElement {
  const panel = el(
    'div',
    {
      attributes: { id: disclosurePanelId(options.key) },
      className: options.tone ? `disclosure-panel ${options.tone}` : 'disclosure-panel',
    },
    ...content,
  );
  panel.hidden = !options.open;

  return withEscape(panel, options);
}

/**
 * An advisory notice that costs one line until it is asked for: an accordion whose header says how
 * severe the worst advisory is, in words and in colour, then what was found, and the list behind it.
 * The summary stays the page's own colour; the edge and the badge carry the severity, as each
 * entry's badge carries its own.
 */
export function renderAdvisoryNotice(
  options: DisclosureOptions & {
    /** How many advisories there are, which decides whether the badge says "most severe". */
    readonly count: number;
    /** One entry for each advisory. */
    readonly items: readonly HTMLElement[];
    /** The most severe of them. */
    readonly severity: Severity;
    readonly summary: string;
  },
): HTMLElement {
  return el(
    'div',
    {
      attributes: { role: 'note' },
      className: `advisories advisory-notice severity-${options.severity}`,
    },
    renderAccordionHeader({
      ...options,
      children: [
        // One flow of text, so the words wrap under the pill instead of beside it.
        el(
          'span',
          { className: 'accordion-text' },
          el(
            'span',
            { className: `badge vulnerable ${options.severity}` },
            highestSeverityLabel(options.severity, options.count),
          ),
          ' ',
          el('strong', {}, options.summary),
        ),
      ],
    }),
    renderDisclosurePanel(options, el('ul', { className: 'vulnerability-list' }, ...options.items)),
  );
}
