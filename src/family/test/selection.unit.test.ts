import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { renderPackageRow } from '../webview/packageRow';
import {
  chooseUpdates,
  holdState,
  pruneSelection,
  renderDetailsHold,
  renderHoldControl,
  renderRowSelect,
  renderSelectAll,
  renderUpdateSelected,
  withHeldBlocked,
} from '../webview/selection';

describe('choosing updates and holding packages', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  it('keeps only chosen IDs that are still listed and choosable, in list order', () => {
    assert.deepEqual([...pruneSelection(new Set(['c', 'gone', 'a']), ['a', 'b', 'c'])], ['a', 'c']);
    assert.deepEqual([...pruneSelection(new Set(['a']), [])], []);
  });

  it('gives each row a native tick box named for its package, with a key that keeps focus', () => {
    const changes: boolean[] = [];
    const box = renderRowSelect('left-pad', true, (checked) => changes.push(checked));
    document.body.append(box);

    assert.equal(box.type, 'checkbox');
    assert.equal(box.getAttribute('aria-label'), 'Select left-pad');
    assert.equal(box.dataset.key, 'select:left-pad');
    assert.equal(box.checked, true);
    box.click();
    assert.deepEqual(changes, [false]);
  });

  it('says Select all is mixed while some are chosen, and chooses all from there', () => {
    const picks: boolean[] = [];
    const some = document.body
      .appendChild(renderSelectAll(1, 3, (all) => picks.push(all)))
      .querySelector('input');
    assert.ok(some);
    assert.equal(some.indeterminate, true);
    assert.equal(some.checked, false);
    some.click();

    const all = document.body
      .appendChild(renderSelectAll(3, 3, (value) => picks.push(value)))
      .querySelector('input');
    assert.ok(all);
    assert.equal(all.checked, true);
    assert.equal(all.indeterminate, false);
    all.click();

    assert.deepEqual(picks, [true, false]);
    assert.equal(renderSelectAll(0, 0, () => undefined).querySelector('input')?.disabled, true);
    assert.equal(renderSelectAll(0, 2, () => undefined).textContent, 'Select all');
  });

  it('counts the chosen updates on the button, disabled when none is chosen and with no tooltip', () => {
    const none = renderUpdateSelected(0, () => undefined, false);
    assert.equal(none.textContent, 'Update selected (0)');
    assert.equal(none.disabled, true);
    assert.equal(none.title, '');

    const two = renderUpdateSelected(2, () => undefined, false);
    assert.equal(two.textContent, 'Update selected (2)');
    assert.equal(two.disabled, false);
    assert.equal(renderUpdateSelected(2, () => undefined, true).disabled, true);
  });

  it('says where a package is held, and offers the action that changes it', () => {
    assert.equal(holdState([]), 'none');
    assert.equal(holdState([{ held: 'here' }, {}]), 'some');
    assert.equal(holdState([{ held: 'shared' }]), 'all');

    const holds: boolean[] = [];
    const free = renderHoldControl({
      disabled: false,
      id: 'left-pad',
      installs: [{}],
      onHold: (held) => holds.push(held),
    });
    assert.deepEqual(
      [...free.querySelectorAll('button')].map((element) => element.getAttribute('aria-label')),
      ['Hold left-pad'],
    );
    free.querySelector('button')?.click();

    const some = renderHoldControl({
      disabled: false,
      id: 'left-pad',
      installs: [{ held: 'here' }, {}, {}],
      onHold: (held) => holds.push(held),
    });
    assert.match(some.textContent ?? '', /Held in 1 of 3 projects/u);
    // Partly held, the one button holds the rest.
    assert.deepEqual(
      [...some.querySelectorAll('button')].map((element) => element.textContent),
      ['Hold'],
    );

    const all = renderHoldControl({
      disabled: false,
      id: 'left-pad',
      installs: [{ held: 'here' }],
      onHold: (held) => holds.push(held),
    });
    assert.match(all.textContent ?? '', /^Held: left out of Update all/u);
    assert.match(all.textContent ?? '', /Installing a version chosen here still works/u);
    // The same button, by the same key, now releases: focus stays on it across the redraw.
    const toggle = all.querySelector<HTMLButtonElement>('button');
    assert.equal(toggle?.textContent, 'Release');
    assert.equal(toggle?.getAttribute('aria-label'), 'Release left-pad');
    assert.equal(toggle?.dataset.key, free.querySelector<HTMLButtonElement>('button')?.dataset.key);
    assert.equal(all.querySelector('.hold-state')?.getAttribute('role'), 'status');
    toggle?.click();

    assert.deepEqual(holds, [true, false]);

    // Held only through a project that shares its lock: nothing of its own to release here.
    const shared = renderHoldControl({
      disabled: false,
      id: 'left-pad',
      installs: [{ held: 'shared' }],
      onHold: (held) => holds.push(held),
    });
    assert.equal(shared.querySelector('button'), null);
    assert.match(shared.textContent ?? '', /shares a version setting with a held one/u);
  });

  it('marks a held row in words, and puts a tick box before the row button', () => {
    const select = renderRowSelect('left-pad', false, () => undefined);
    const row = renderPackageRow(
      {
        held: true,
        id: 'left-pad',
        key: 'updates:left-pad',
        placeholder: 'JS',
        projects: [],
        versions: ['1.0.0'],
      },
      () => undefined,
      undefined,
      select,
    );

    assert.equal(row.classList.contains('selectable'), true);
    assert.equal(row.firstElementChild, select);
    assert.equal(row.querySelector('.badge.held')?.textContent, 'Held');

    const plain = renderPackageRow(
      { id: 'a', key: 'a', placeholder: 'JS', projects: [], versions: [] },
      () => undefined,
    );
    assert.equal(plain.classList.contains('selectable'), false);
    assert.equal(plain.querySelector('.badge.held'), null);
  });

  it('offers no Release where a package is held only through a project sharing its lock', () => {
    const shared = renderHoldControl({
      disabled: false,
      id: 'serde',
      installs: [{ held: 'shared' }],
      onHold: () => undefined,
    });

    assert.deepEqual(
      [...shared.querySelectorAll('button')].map((element) => element.textContent),
      [],
    );
    assert.match(shared.textContent ?? '', /shares a version setting with a held one/u);
  });

  it('ticks and unticks chosen updates by ID', () => {
    const chosen = new Set(['a']);
    chooseUpdates(chosen, ['b', 'c'], true);
    chooseUpdates(chosen, ['a', 'missing'], false);

    assert.deepEqual([...chosen], ['b', 'c']);
  });

  it('sends a hold for each project shown once, and draws nothing for a package not installed', () => {
    const posted: unknown[] = [];
    const control = renderDetailsHold(
      'left-pad',
      [{ projectUri: 'a' }, { projectUri: 'a' }, { projectUri: 'b' }],
      (message) => posted.push(message),
    );
    control?.querySelector('button')?.click();

    assert.deepEqual(posted, [
      { held: true, id: 'left-pad', projectUris: ['a', 'b'], type: 'setHold' },
    ]);
    assert.equal(
      renderDetailsHold('left-pad', [], () => undefined),
      undefined,
    );
  });

  it('blocks a held install in a list by the field the manager reads, keeping a reason it has', () => {
    const entry = {
      id: 'x',
      installs: [
        { held: 'here' as const, projectUri: 'a' },
        { held: 'shared' as const, projectUri: 'b', updateBlockedReason: 'Pinned.' },
        { projectUri: 'c' },
      ],
    };
    const blocked = withHeldBlocked(entry, 'updateBlockedReason');

    assert.match(blocked.installs[0]?.updateBlockedReason ?? '', /^Held: /u);
    assert.equal(blocked.installs[1]?.updateBlockedReason, 'Pinned.');
    assert.equal(blocked.installs[2]?.updateBlockedReason, undefined);
    const free = { id: 'y', installs: [{ held: undefined, projectUri: 'a' }] };
    assert.equal(withHeldBlocked(free, 'changeBlockedReason'), free);
  });
});
