import { button, codicon, el } from './dom';

/**
 * The top of a package's details: the way back, the icon and the name on one row, where they used
 * to take a row for the button and another for the title. The way back is an icon with a name of
 * its own, so it costs a few characters of the title's width and no line.
 */
export function renderDetailsHeader(options: {
  readonly icon: HTMLElement;
  readonly onBack: () => void;
  /** The line under the name: the licence, the feed. */
  readonly subtitle: string;
  readonly title: string;
}): HTMLElement {
  const back = button('', options.onBack, {
    attributes: { 'aria-label': 'Back to the list' },
    className: 'icon-button back-button',
    key: 'details-back',
    title: 'Back to the list',
  });
  back.append(codicon('arrow-left'));

  return el(
    'header',
    { className: 'details-header' },
    back,
    options.icon,
    el(
      'div',
      { className: 'details-title' },
      el('h2', {}, options.title),
      el('div', { className: 'package-metadata' }, options.subtitle),
    ),
  );
}
