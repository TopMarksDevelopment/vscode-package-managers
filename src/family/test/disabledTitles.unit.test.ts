import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import {
  assertDisabledTitlesShown,
  disabledTitleReport,
  visibleText,
} from './support/disabledTitles';

describe('the disabled-title check', () => {
  const page = (html: string): HTMLElement => {
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
    return dom.window.document.body;
  };

  it('accepts a tooltip that the page says in text', () => {
    const body = page(
      '<p>Workspace trust is required.</p><button disabled title="Workspace trust is required.">Update</button>',
    );

    assert.equal(assertDisabledTitlesShown(body, 'untrusted'), 1);
  });

  it('refuses a tooltip that only a hover would show, naming the button', () => {
    const body = page(
      '<p>Updating a...</p><button disabled data-key="update-all" title="Wait for the current change to finish.">Update all</button>',
    );

    assert.deepEqual(disabledTitleReport(body).hidden, [
      { button: 'update-all', title: 'Wait for the current change to finish.' },
    ]);
    assert.throws(() => assertDisabledTitlesShown(body, 'busy'), /update-all/u);
  });

  it('does not count the sentence inside a closed disclosure as seen', () => {
    const body = page(
      '<div hidden>Only a project that does not declare it.</div><button disabled title="Only a project that does not declare it.">More</button>',
    );

    assert.equal(disabledTitleReport(body).hidden.length, 1);
  });

  it('finds a sentence split across elements, such as a note followed by a link', () => {
    const body = page(
      '<p>Declared in <button type="button">app/composer.json</button></p><button disabled title="Declared in app/composer.json">x</button>',
    );

    assert.equal(disabledTitleReport(body).hidden.length, 0);
  });

  it('lets an icon-only control repeat its accessible name', () => {
    const body = page(
      '<button disabled aria-label="More ways to install" title="More ways to install"></button>',
    );

    assert.equal(disabledTitleReport(body).hidden.length, 0);
  });

  it('ignores enabled buttons and disabled ones with no tooltip, and counts the disabled ones', () => {
    const body = page(
      '<button title="Update a to 1.0">Update</button><button disabled>Remove</button><button disabled title="">Add</button>',
    );

    assert.deepEqual(disabledTitleReport(body), { checked: 2, hidden: [] });
  });

  it('does not read attributes as text', () => {
    assert.doesNotMatch(
      visibleText(page('<span title="secret" aria-label="secret">shown</span>')),
      /secret/u,
    );
  });
});
