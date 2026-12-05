import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { renderUpdateAction } from '../webview/packageList';
import { renderPackageRow } from '../webview/packageRow';

describe('package list actions and rows', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  const update = (overrides: Partial<Parameters<typeof renderUpdateAction>[1]> = {}) =>
    renderUpdateAction('updates', {
      allBlocked: false,
      id: 'a/b',
      onUpdate: () => undefined,
      version: '2.0.0',
      writable: true,
      ...overrides,
    }) as HTMLButtonElement;

  describe('renderUpdateAction', () => {
    it('is enabled, and names the version it moves to, when changes are allowed', () => {
      const button = update();

      assert.equal(button.disabled, false);
      assert.equal(button.title, 'Update a/b to 2.0.0');
    });

    it('says why it is disabled when the manager cannot change anything at all', () => {
      const button = update({ readOnlyReason: 'Changes are not available yet', writable: false });

      assert.equal(button.disabled, true);
      assert.equal(button.title, 'Changes are not available yet');
    });

    it('has no title when it is disabled and no reason is given, rather than naming an update it cannot make', () => {
      assert.equal(update({ writable: false }).title, '');
      assert.equal(update({ allBlocked: true }).title, '');
    });

    it('is still disabled when every install is blocked, whatever else is true', () => {
      assert.equal(update({ allBlocked: true }).disabled, true);
    });

    it('does not run the update when it is disabled', () => {
      let ran = false;
      const button = update({
        onUpdate: () => {
          ran = true;
        },
        readOnlyReason: 'Changes are not available yet',
        writable: false,
      });

      button.click();

      assert.equal(ran, false);
    });

    it('is offered on the updates list, and on the vulnerable list only when there is a version', () => {
      const offer = (kind: Parameters<typeof renderUpdateAction>[0], version?: string) =>
        renderUpdateAction(kind, {
          allBlocked: false,
          id: 'a/b',
          onUpdate: () => undefined,
          version,
          writable: true,
        });

      assert.ok(offer('updates', undefined));
      assert.ok(offer('vulnerable', '2.0.0'));
      assert.equal(offer('vulnerable', undefined), undefined);
      assert.equal(offer('installed', '2.0.0'), undefined);
    });
  });

  describe('a package row note', () => {
    const row = (note?: string): HTMLElement =>
      renderPackageRow(
        {
          id: 'a/b',
          key: 'updates:a/b',
          placeholder: 'C',
          projects: ['app'],
          versions: ['1.0.0'],
          ...(note ? { note } : {}),
        },
        () => undefined,
      );

    it('names the first few projects in the count’s name, and how many more, for a large workspace', () => {
      const projects = Array.from({ length: 40 }, (_, index) => `p${String(index + 1)}`);
      const count = renderPackageRow(
        { id: 'a/b', key: 'installed:a/b', placeholder: 'C', projects, versions: ['1.0.0'] },
        () => undefined,
      ).querySelector('.project-count');

      assert.equal(count?.textContent, '40 projects');
      assert.equal(
        count?.getAttribute('aria-label'),
        'Installed in 40 projects: p1, p2, p3, p4, p5 and 35 more',
      );
    });

    it('shows the note in the footer, with the whole text as its tooltip', () => {
      const note = 'Needs a new constraint: 2.0.0 is outside ^1.0.';
      const shown = row(note).querySelector('.package-footer .row-note');

      assert.equal(shown?.textContent, note);
      assert.equal(shown?.getAttribute('title'), note);
    });

    it('shows nothing when there is no note', () => {
      assert.equal(row().querySelector('.row-note'), null);
    });
  });
});
