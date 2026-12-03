import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import type { SourceRowModel } from '../webview/sourceList';
import { disclosurePanelId } from '../webview/disclosure';
import {
  CREDENTIAL_FILE_WARNING,
  openFileButton,
  renderSourceFilesNote,
  renderSourceList,
  SOURCE_FILES_NOTE,
} from '../webview/sourceList';

const ROW: SourceRowModel = {
  actions: [],
  location: 'https://example.test/index.json',
  name: 'example',
  origin: 'Declared in NuGet.Config',
};

describe('the source list', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  const states = (rows: readonly SourceRowModel[]): (string | undefined)[] =>
    [...renderSourceList('Sources', rows).querySelectorAll('.source')].map(
      (row) => row.querySelector('.source-state')?.textContent,
    );

  it('says whether a source is on in a word, not by the colour of a dot alone', () => {
    assert.deepEqual(
      states([{ ...ROW, status: { enabled: true } }, { ...ROW, status: { enabled: false } }, ROW]),
      ['Enabled', 'Disabled', undefined],
    );
  });

  it('hides the dot from assistive technology, since the word beside it says the same', () => {
    const list = renderSourceList('Sources', [{ ...ROW, status: { enabled: true } }]);
    const dot = list.querySelector('.source-status');

    assert.equal(dot?.getAttribute('aria-hidden'), 'true');
    assert.equal(dot?.getAttribute('role'), null);
  });

  it('leaves the state to its word: nothing about it is said only on hover', () => {
    const list = renderSourceList('Sources', [{ ...ROW, status: { enabled: false } }]);

    assert.equal(list.querySelector('.source-state')?.hasAttribute('title'), false);
  });

  it('names what an Open button opens in a few words, and leaves the warning to the note it points at', () => {
    let opened = 0;
    const open = openFileButton({
      key: 'source-open:x',
      name: 'Open NuGet.Config',
      onOpen: () => (opened += 1),
    });

    assert.equal(open.textContent, 'Open');
    assert.equal(open.getAttribute('aria-label'), 'Open NuGet.Config');
    assert.equal(open.getAttribute('aria-describedby'), disclosurePanelId(SOURCE_FILES_NOTE));
    assert.equal(open.hasAttribute('title'), false, 'the warning is not a hover');
    open.click();
    assert.equal(opened, 1);
  });

  it('keeps the visible label inside the accessible name when a button says more than Open', () => {
    const open = openFileButton({
      key: 'k',
      label: 'Open global auth.json',
      name: 'Open global auth.json',
      onOpen: () => undefined,
    });

    assert.ok(open.getAttribute('aria-label')?.startsWith(open.textContent ?? '?'));
  });

  describe('the note about what Open shows', () => {
    const draw = (open: boolean, lines?: readonly string[]) => {
      const note = renderSourceFilesNote({
        onToggle: () => undefined,
        open,
        ...(lines ? { lines } : {}),
      });
      document.body.append(note.button, note.panel);
      return note;
    };

    it('is the panel an Open button points at, so the warning is described once and not in every name', () => {
      const note = draw(false);
      const open = openFileButton({ key: 'k', name: 'Open x', onOpen: () => undefined });
      document.body.append(open);
      const described = document.getElementById(open.getAttribute('aria-describedby') ?? '');

      assert.equal(described, note.panel);
      assert.equal(note.panel.textContent, CREDENTIAL_FILE_WARNING);
    });

    it('is a warning icon with a name, closed until it is asked for, and opens in place', () => {
      const closed = draw(false);
      const opened = draw(true);

      assert.equal(closed.button.getAttribute('aria-label'), 'Why Open can show credentials');
      assert.equal(closed.button.getAttribute('aria-expanded'), 'false');
      assert.equal(closed.panel.hidden, true);
      assert.equal(opened.button.getAttribute('aria-expanded'), 'true');
      assert.equal(opened.panel.hidden, false);
      assert.equal(opened.button.getAttribute('aria-controls'), opened.panel.id);
      assert.match(opened.button.className, /warning/u);
      assert.match(opened.panel.className, /warning/u);
    });

    it('gives a file that needs more said its own line', () => {
      const note = draw(true, ['auth.json holds your credentials.']);

      assert.deepEqual(
        [...note.panel.querySelectorAll('p')].map((line) => line.textContent),
        [CREDENTIAL_FILE_WARNING, 'auth.json holds your credentials.'],
      );
    });
  });
});
