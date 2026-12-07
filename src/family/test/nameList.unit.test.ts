import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { NAMES_SHOWN, namesInBrief } from '../text';
import { el } from '../webview/dom';
import {
  namedSentence,
  needsShowAll,
  renderNamedNotice,
  renderNamedText,
} from '../webview/nameList';

const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `package-${String(index + 1)}`);

describe('long lists of names', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  /** Draws the text into the page, as the view does, and gives back its container. */
  const draw = (count: number, key = 'list'): HTMLElement => {
    const container = el(
      'div',
      {},
      ...renderNamedText({ after: '.', before: 'Not checked: ', key, names: names(count) }),
    );
    document.body.replaceChildren(container);
    return container;
  };

  /**
   * Opens or closes a Show all and waits for its toggle event, which the page queues in a task of
   * its own. Waiting on the event itself, not a timer, because jsdom 31 can queue it after a
   * zero-delay timeout.
   */
  const setOpen = (details: HTMLDetailsElement, open: boolean): Promise<void> => {
    const toggled = new Promise<void>((resolve) => {
      details.addEventListener('toggle', () => resolve(), { once: true });
    });
    details.open = open;
    return toggled;
  };

  it('names every one when there are no more than five', () => {
    assert.equal(NAMES_SHOWN, 5);
    assert.equal(namesInBrief(names(5)), 'package-1, package-2, package-3, package-4, package-5');
    assert.equal(namesInBrief([]), '');
  });

  it('names the first five and how many more past that', () => {
    assert.equal(
      namesInBrief(names(213)),
      'package-1, package-2, package-3, package-4, package-5 and 208 more',
    );
    assert.equal(
      namesInBrief(['a; b', 'c', 'd', 'e', 'f', 'g'], '; '),
      'a; b; c; d; e; f and 1 more',
    );
  });

  it('draws no control for a short list, which the sentence already holds', () => {
    const container = draw(NAMES_SHOWN);

    assert.equal(container.querySelector('details'), null);
    assert.equal(
      container.textContent,
      'Not checked: package-1, package-2, package-3, package-4, package-5.',
    );
  });

  it('puts a long list behind a closed Show all, every name in it, after the sentence', () => {
    const container = draw(213);
    const details = container.querySelector('details');
    const summary = details?.querySelector('summary');

    assert.equal(
      container.querySelector('span')?.textContent,
      'Not checked: package-1, package-2, package-3, package-4, package-5 and 208 more.',
    );
    assert.equal(details?.open, false);
    // A summary is the keyboard control a screen reader calls a button; it carries the key the
    // view finds it by again when the focus is put back after a redraw.
    assert.equal(summary?.textContent, 'Show all 213');
    assert.equal(summary?.dataset.key, 'show-all:list');
    assert.deepEqual(
      [...(details?.querySelectorAll('li') ?? [])].map((item) => item.textContent),
      names(213),
    );
  });

  it('keeps an opened list open when the view is drawn again, and closed once closed', async () => {
    const first = draw(20);
    const details = first.querySelector('details');
    assert.ok(details);
    await setOpen(details, true);

    assert.equal(draw(20).querySelector('details')?.open, true);
    assert.equal(draw(20, 'another').querySelector('details')?.open, false);

    const again = draw(20).querySelector('details');
    assert.ok(again);
    await setOpen(again, false);

    assert.equal(draw(20).querySelector('details')?.open, false);
  });

  it('shows the full entry in the list when the sentence gives a shorter one', () => {
    const text = {
      before: 'Not checked: ',
      full: ['requests in a, b, c, d, e, f'],
      names: ['requests in a, b, c, d, e and 1 more'],
      separator: '; ',
    };

    assert.equal(needsShowAll(text), true);
    assert.equal(needsShowAll({ ...text, full: text.names }), false);
    assert.equal(namedSentence(text), 'Not checked: requests in a, b, c, d, e and 1 more');

    const container = el('div', {}, ...renderNamedText({ ...text, key: 'partly' }));
    assert.deepEqual(
      [...container.querySelectorAll('li')].map((item) => item.textContent),
      ['requests in a, b, c, d, e, f'],
    );
  });

  it("draws a notice in the notice's colours, and an error as an alert", () => {
    const text = { before: 'Missing: ', key: 'notice', names: names(8) };

    assert.equal(renderNamedNotice(text, 'warning').className, 'notice warning');
    assert.equal(renderNamedNotice(text, 'error').getAttribute('role'), 'alert');
    assert.ok(renderNamedNotice(text).querySelector('details.show-all'));
  });

  it('puts a name in as text, never as markup', () => {
    const container = el(
      'div',
      {},
      ...renderNamedText({ before: '', key: 'markup', names: ['<img src=x>', ...names(6)] }),
    );

    assert.equal(container.querySelector('img'), null);
    assert.equal(container.querySelector('li')?.textContent, '<img src=x>');
  });
});
