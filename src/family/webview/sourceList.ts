import { disclosurePanelId, renderDisclosurePanel, renderInfoButton } from './disclosure';
import type { DisclosureOptions } from './disclosure';
import type { Child } from './dom';
import { button, el } from './dom';
import type { NamedText } from './nameList';
import { renderNamedText } from './nameList';

/** What one row of a manager's source list says, phrased by the manager from its own model. */
export interface SourceRowModel {
  /** Buttons for the row; an absent one (for example a hidden Open) is skipped. */
  readonly actions: readonly Child[];
  readonly location: string;
  readonly name: string;
  /** Where the source is declared, which also explains which actions are available. */
  readonly origin: string;
  /** What uses or is covered by it (projects, modules), on a line of its own under `origin`. */
  readonly names?: NamedText;
  /**
   * Sources that can be switched off say whether they are on, with a dot; those that cannot omit it.
   * Anything more to say about why (which file disables it) goes in `origin`, not in a tooltip.
   */
  readonly status?: { readonly enabled: boolean };
}

/** Said once for the Sources list, about every file its Open buttons show. */
export const CREDENTIAL_FILE_WARNING =
  'Open shows a configuration file in the editor. A file like that can hold credentials, and opening it shows them.';

/** The key of the one disclosure that carries the warning; the Open buttons point at its panel. */
export const SOURCE_FILES_NOTE = 'source-files-note';

/**
 * A button that opens one of the user's own configuration files. Its name says what it opens, and
 * what opening it does is said once for the whole list, in the panel `renderSourceFilesNote` draws
 * beside the list's heading, which the button points at as its description. Repeating the warning in
 * each button's name made a screen reader read it again for every row. The webview never sends a
 * path: the message names a row or a file, and the host works out which file that is.
 */
export function openFileButton(options: {
  readonly key: string;
  readonly label?: string;
  /** What is opened, as the accessible name, such as "Open ~/.npmrc". */
  readonly name: string;
  readonly onOpen: () => void;
}): HTMLButtonElement {
  return button(options.label ?? 'Open', options.onOpen, {
    attributes: {
      'aria-describedby': disclosurePanelId(SOURCE_FILES_NOTE),
      'aria-label': options.name,
    },
    className: 'secondary',
    key: options.key,
  });
}

/**
 * The warning about the files the Open buttons show, as an info button for the heading's actions and
 * the panel it opens, which goes under the heading. A list draws it only when it has an Open button,
 * since the buttons describe themselves by its panel. A manager adds a line for a file that needs
 * more said, such as Composer's `auth.json`, which holds nothing else.
 */
export function renderSourceFilesNote(
  options: Omit<DisclosureOptions, 'key'> & { readonly lines?: readonly string[] },
): { readonly button: HTMLButtonElement; readonly panel: HTMLElement } {
  const disclosure = { key: SOURCE_FILES_NOTE, onToggle: options.onToggle, open: options.open };

  return {
    button: renderInfoButton({
      ...disclosure,
      icon: 'warning',
      label: 'Why Open can show credentials',
      tone: 'warning',
    }),
    panel: renderDisclosurePanel(
      { ...disclosure, tone: 'warning' },
      el('p', {}, CREDENTIAL_FILE_WARNING),
      ...(options.lines ?? []).map((line) => el('p', {}, line)),
    ),
  };
}

/** The one source list layout every manager uses, so sources look alike across ecosystems. */
export function renderSourceList(label: string, rows: readonly SourceRowModel[]): HTMLElement {
  const list = el('ul', { attributes: { 'aria-label': label }, className: 'source-list' });

  for (const row of rows) {
    const { status } = row;

    list.append(
      el(
        'li',
        {
          className: `source ${status ? (status.enabled ? 'enabled' : 'disabled') : 'no-status'}`,
        },
        el(
          'div',
          { className: 'source-details' },
          el(
            'div',
            { className: 'source-heading' },
            el('div', { className: 'source-name' }, row.name),
            // Said in a word: a colour alone is not enough, and the dot beside it is only a reinforcement.
            status
              ? el(
                  'span',
                  { className: 'source-state' },
                  el('span', { attributes: { 'aria-hidden': 'true' }, className: 'source-status' }),
                  status.enabled ? 'Enabled' : 'Disabled',
                )
              : undefined,
          ),
          el('div', { className: 'source-location', title: row.location }, row.location),
          el('div', { className: 'source-origin', title: row.origin }, row.origin),
          row.names
            ? el('div', { className: 'source-names' }, ...renderNamedText(row.names))
            : undefined,
        ),
        el('div', { className: 'source-actions' }, ...row.actions),
      ),
    );
  }

  return list;
}
