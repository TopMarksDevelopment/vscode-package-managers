import assert from 'node:assert/strict';

/*
 * One check for every manager's webview: a disabled button may carry a tooltip only if the view says
 * the same thing in text. A tooltip cannot be reached from the keyboard, and a disabled button cannot
 * be focused at all, so what it says on hover is lost to exactly the people who need it.
 */

/** A disabled button whose tooltip says something the view does not. */
export interface HiddenTitle {
  readonly button: string;
  readonly title: string;
}

const collapse = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/**
 * The text a person can read: what is in the document except hidden panels, which are closed
 * disclosures, and the scripts and styles. Attributes (`title`, `aria-label`) are not text.
 */
export function visibleText(root: Node): string {
  const pieces: string[] = [];

  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      pieces.push(node.textContent ?? '');
      return;
    }

    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) {
      return;
    }

    const element = node as Element;

    if (element.hasAttribute?.('hidden') || ['SCRIPT', 'STYLE'].includes(element.tagName)) {
      return;
    }

    node.childNodes.forEach(walk);
  };

  walk(root);

  // A sentence can be split across elements (a note, then a link), so it counts whether or not the
  // pieces were separated by a space.
  return `${collapse(pieces.join(''))}\n${collapse(pieces.join(' '))}`;
}

const nameOf = (button: Element): string =>
  (button as HTMLElement).dataset.key ?? collapse(button.textContent ?? button.tagName);

/**
 * Every disabled button under `root` whose title is neither in the visible text nor the accessible
 * name of an icon-only control (the title is then the name, repeated), with how many were looked at.
 */
export function disabledTitleReport(root: ParentNode & Node): {
  readonly checked: number;
  readonly hidden: HiddenTitle[];
} {
  const shown = visibleText(root);
  const disabled = [...root.querySelectorAll('button')].filter(
    (button) => button.disabled || button.getAttribute('aria-disabled') === 'true',
  );

  return {
    checked: disabled.length,
    hidden: disabled.flatMap((button) => {
      const title = collapse(button.getAttribute('title') ?? '');

      return title === '' ||
        title === collapse(button.getAttribute('aria-label') ?? '\0') ||
        shown.includes(title)
        ? []
        : [{ button: nameOf(button), title }];
    }),
  };
}

/**
 * Fails, naming each button, when a disabled button's tooltip is not on screen as text. Returns how
 * many disabled buttons it looked at, so a test can show it did not pass by looking at nothing.
 */
export function assertDisabledTitlesShown(root: ParentNode & Node, context: string): number {
  const { checked, hidden } = disabledTitleReport(root);

  if (hidden.length > 0) {
    assert.fail(
      `${context}: a disabled button's tooltip is not in the visible text.\n${hidden
        .map((entry) => `  ${entry.button}: "${entry.title}"`)
        .join('\n')}`,
    );
  }

  return checked;
}
