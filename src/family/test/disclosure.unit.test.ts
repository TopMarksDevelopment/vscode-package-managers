import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import {
  bindDisclosure,
  createDisclosureState,
  disclosurePanelId,
  renderAdvisoryNotice,
  renderAccordionHeader,
  renderDisclosurePanel,
  renderInfoButton,
} from '../webview/disclosure';
import { renderDetailsHeader } from '../webview/detailsHeader';
import { el } from '../webview/dom';

describe('disclosures', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, {
      KeyboardEvent: dom.window.KeyboardEvent,
      document: dom.window.document,
      window: dom.window,
    });
  });

  afterEach(() => {
    dom.window.close();
  });

  const escape = (target: Element): KeyboardEvent => {
    const event = new dom.window.KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Escape',
    });

    target.dispatchEvent(event);
    return event;
  };

  it('remembers what is open until it is reset', () => {
    const state = createDisclosureState();

    assert.equal(state.isOpen('a'), false);
    state.toggle('a');
    state.toggle('b');
    state.toggle('b');
    assert.deepEqual([state.isOpen('a'), state.isOpen('b')], [true, false]);
    state.reset();
    assert.equal(state.isOpen('a'), false);
  });

  it('lets an app bind a disclosure to its state, drawing again after each change', () => {
    const state = createDisclosureState();
    let drawn = 0;
    const bound = (): ReturnType<typeof bindDisclosure> =>
      bindDisclosure(state, 'files', () => (drawn += 1));

    assert.deepEqual([bound().key, bound().open], ['files', false]);
    bound().onToggle();
    assert.deepEqual([bound().open, drawn], [true, 1]);
    bound().onToggle();
    assert.deepEqual([bound().open, drawn], [false, 2]);
  });

  it('names the id of a panel the same way for the panel and for whatever points at it', () => {
    const panel = renderDisclosurePanel({ key: 'a b', onToggle: () => undefined, open: false });

    assert.equal(panel.id, disclosurePanelId('a b'));
    assert.equal(disclosurePanelId('a b'), 'disclosure-a-b');
  });

  it('draws an icon button with a name, the state and the panel it controls', () => {
    const button = renderInfoButton({
      icon: 'warning',
      key: 'why',
      label: 'Why some are left',
      onToggle: () => undefined,
      open: false,
    });
    const panel = renderDisclosurePanel({ key: 'why', onToggle: () => undefined, open: false });

    assert.equal(button.getAttribute('aria-label'), 'Why some are left');
    assert.equal(button.title, 'Why some are left');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.getAttribute('aria-controls'), panel.id);
    assert.equal(button.dataset.key, 'why');
    assert.ok(button.querySelector('.codicon-warning'));
    assert.equal(panel.hidden, true);
  });

  it('makes the whole header the button, with a chevron that turns when it is open', () => {
    const closed = renderAccordionHeader({
      children: [el('strong', {}, 'Two known vulnerabilities.')],
      key: 'k',
      onToggle: () => undefined,
      open: false,
    });
    const open = renderAccordionHeader({
      children: [el('strong', {}, 'Two known vulnerabilities.')],
      key: 'k',
      onToggle: () => undefined,
      open: true,
    });

    assert.equal(closed.tagName, 'BUTTON');
    assert.equal(closed.textContent, 'Two known vulnerabilities.');
    assert.equal(closed.getAttribute('aria-expanded'), 'false');
    assert.ok(closed.querySelector('.codicon-chevron-right'));
    assert.equal(open.getAttribute('aria-expanded'), 'true');
    assert.ok(open.querySelector('.codicon-chevron-down'));
    // The chevron is last, so it sits at the end of the header and the words take the room.
    assert.ok(open.lastElementChild?.classList.contains('codicon-chevron-down'));
  });

  it('takes the warning colour for an icon and its panel only when it is a warning', () => {
    const options = { key: 'k', onToggle: () => undefined, open: true };

    assert.ok(
      renderInfoButton({
        ...options,
        icon: 'warning',
        label: 'Why',
        tone: 'warning',
      }).classList.contains('warning'),
    );
    assert.equal(
      renderInfoButton({ ...options, icon: 'info', label: 'About' }).classList.contains('warning'),
      false,
    );
    assert.ok(renderDisclosurePanel({ ...options, tone: 'warning' }).classList.contains('warning'));
    assert.equal(renderDisclosurePanel(options).classList.contains('warning'), false);
  });

  it('toggles on a click and closes on Escape from the panel, returning to the button', () => {
    let open = true;
    const options = {
      key: 'k',
      onToggle: () => {
        open = !open;
      },
      get open() {
        return open;
      },
    };
    const button = renderInfoButton({ ...options, icon: 'info', label: 'About' });
    const panel = renderDisclosurePanel(options, el('p', {}, 'text'));
    dom.window.document.body.append(button, panel);

    button.click();
    assert.equal(open, false);
    open = true;

    const event = escape(panel);

    assert.equal(open, false);
    assert.equal(event.defaultPrevented, true);
    assert.equal(dom.window.document.activeElement, button);
  });

  it('leaves Escape alone when nothing is open, so it can close what is', () => {
    let toggled = 0;
    const options = { key: 'k', onToggle: () => (toggled += 1), open: false };
    const button = renderInfoButton({ ...options, icon: 'info', label: 'About' });

    const event = escape(button);

    assert.equal(toggled, 0);
    assert.equal(event.defaultPrevented, false);
  });

  it('gives an advisory notice one line, which is the button, and the list behind it', () => {
    const notice = renderAdvisoryNotice({
      count: 2,
      items: [el('li', {}, 'one'), el('li', {}, 'two')],
      key: 'advisories',
      onToggle: () => undefined,
      open: false,
      severity: 'critical',
      summary: 'Two known vulnerabilities.',
    });

    assert.equal(notice.getAttribute('role'), 'note');
    assert.equal(notice.querySelector('strong')?.textContent, 'Two known vulnerabilities.');
    // The worst severity is in the header, in words and in a class that colours it, closed.
    assert.equal(
      notice.querySelector('button.accordion-header')?.textContent,
      'Most severe: Critical Two known vulnerabilities.',
    );
    assert.ok(notice.classList.contains('severity-critical'));
    assert.ok(notice.querySelector('.accordion-header .badge.vulnerable.critical'));
    assert.equal(notice.querySelectorAll('button').length, 1);
    assert.equal((notice.querySelector('.disclosure-panel') as HTMLElement).hidden, true);
    assert.equal(notice.querySelectorAll('.vulnerability-list li').length, 2);
  });
});

describe('the details header', () => {
  it('puts the way back, the icon and the name on one row', () => {
    const dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
    let back = 0;
    const header = renderDetailsHeader({
      icon: el('span', { className: 'package-icon' }),
      onBack: () => (back += 1),
      subtitle: 'MIT',
      title: 'monolog/monolog',
    });

    (header.querySelector('[data-key="details-back"]') as HTMLButtonElement).click();

    assert.equal(back, 1);
    assert.equal(header.querySelector('h2')?.textContent, 'monolog/monolog');
    assert.equal(header.querySelector('.package-metadata')?.textContent, 'MIT');
    assert.equal(header.children.length, 3);
    dom.window.close();
  });
});
