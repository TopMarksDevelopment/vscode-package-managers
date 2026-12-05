import type { NoticeKind } from './chrome';
import { el } from './dom';

/*
 * Sentences that name things (packages, projects, modules, files) say the first few and how many
 * more, and keep the whole list behind a "Show all" control under them. A workspace can name
 * hundreds, and a sentence that names them all pushes everything else out of the view.
 *
 * The control is a native `<details>`: a summary that the keyboard reaches and a screen reader calls
 * a button, expanded or collapsed. The view is drawn again from nothing on every state post, so which
 * lists are open is kept here, by key, and the summary carries that key so focus comes back to it.
 */

/** How many names a sentence shows before the rest go behind "Show all". */
export const NAMES_SHOWN = 5;

const openLists = new Set<string>();

/** The names for a sentence: all of them when there are few, else the first and how many more. */
export function namesInBrief(
  names: readonly string[],
  separator = ', ',
  shown = NAMES_SHOWN,
): string {
  if (names.length <= shown) {
    return names.join(separator);
  }

  return `${names.slice(0, shown).join(separator)} and ${String(names.length - shown)} more`;
}

/** A sentence that names things, and what its "Show all" list says. */
export interface NamedText {
  /** Identifies the list, so it stays open, and keeps the focus, when the view is drawn again. */
  readonly key: string;
  /** What comes before the names, such as "3 packages were not checked for updates: ". */
  readonly before: string;
  readonly names: readonly string[];
  /** What comes after the names, such as ". No version is locked." */
  readonly after?: string;
  /** Between two names in the sentence; a name that has commas of its own takes "; ". */
  readonly separator?: string;
  /**
   * What the full list says for each name, when it says more than the sentence does (a package
   * with every project it is in, where the sentence gives the first few). As long as `names`.
   */
  readonly full?: readonly string[];
}

/** The sentence alone, in brief, for a place that holds text and no control: a tooltip, a name. */
export function namedSentence(text: Omit<NamedText, 'key'>): string {
  return `${text.before}${namesInBrief(text.names, text.separator)}${text.after ?? ''}`;
}

/** Whether a "Show all" list would show anything the sentence does not. */
export function needsShowAll(text: Omit<NamedText, 'key'>): boolean {
  return (
    text.names.length > NAMES_SHOWN ||
    (text.full !== undefined && text.full.some((entry, index) => entry !== text.names[index]))
  );
}

/** The sentence, then the "Show all" control and its list when the sentence leaves names out. */
export function renderNamedText(text: NamedText): (HTMLElement | string)[] {
  const sentence = namedSentence(text);

  return needsShowAll(text) ? [el('span', {}, sentence), renderShowAll(text)] : [sentence];
}

/** A notice that names things, in the notice's own colours. */
export function renderNamedNotice(text: NamedText, kind: NoticeKind = 'info'): HTMLElement {
  return el(
    'div',
    { attributes: kind === 'error' ? { role: 'alert' } : {}, className: `notice ${kind}` },
    ...renderNamedText(text),
  );
}

function renderShowAll(text: NamedText): HTMLDetailsElement {
  const entries = text.full ?? text.names;
  const details = el(
    'details',
    { className: 'show-all' },
    el('summary', { key: `show-all:${text.key}` }, `Show all ${String(entries.length)}`),
    el('ul', { className: 'show-all-list' }, ...entries.map((entry) => el('li', {}, entry))),
  );

  details.open = openLists.has(text.key);
  details.addEventListener('toggle', () => {
    if (details.open) {
      openLists.add(text.key);
    } else {
      openLists.delete(text.key);
    }
  });

  return details;
}
