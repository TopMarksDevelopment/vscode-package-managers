import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { MAX_SCOPED_PROJECTS, TOO_MANY_PROJECTS } from '../projectScope';
import { listedInstalls } from '../webview/packageList';
import {
  applyUiChanges,
  createFiltersReporter,
  filtersAreShown,
  filtersToggleChanges,
  filtersToggleState,
  initialProjectSelection,
  isSourcesTab,
  readPersistedUi,
  renderProjectFilter,
  renderStatusNotices,
  renderVulnerabilityBanner,
  scopeUris,
  setProjectsSelected,
  setToolbarVisibility,
  showsVulnerabilityBanner,
} from '../webview/shell';

const TABS = [
  { id: 'installed', label: 'Installed' },
  { id: 'browse', label: 'Browse' },
] as const;

describe('readPersistedUi', () => {
  it('falls back to the default tab and empty text for state of the wrong shape', () => {
    const expected = { projectFilter: '', query: '', tab: 'installed' };

    for (const value of [undefined, null, 'browse', 3, { tab: 'gone', query: 7 }]) {
      assert.deepEqual(readPersistedUi(value, TABS, 'installed'), expected);
    }
  });

  it('keeps a known tab, the filter, the query and the open package', () => {
    assert.deepEqual(
      readPersistedUi(
        { projectFilter: 'file:///a', query: 'left', selectedId: 'pad', tab: 'browse' },
        TABS,
        'installed',
      ),
      { projectFilter: 'file:///a', query: 'left', selectedId: 'pad', tab: 'browse' },
    );
  });
});

describe('the hidden filters in the persisted state', () => {
  it('is kept only when it is true, so the default needs nothing saved', () => {
    assert.equal(
      'filtersHidden' in readPersistedUi({ filtersHidden: false }, TABS, 'installed'),
      false,
    );
    assert.equal(
      'filtersHidden' in readPersistedUi({ filtersHidden: 'yes' }, TABS, 'installed'),
      false,
    );
    assert.equal(readPersistedUi({ filtersHidden: true }, TABS, 'installed').filtersHidden, true);
  });

  it('is cleared by an explicit undefined and kept when omitted', () => {
    const hidden = { filtersHidden: true, projectFilter: '', query: '', tab: 'installed' };

    assert.equal(applyUiChanges(hidden, { query: 'x' }).filtersHidden, true);
    assert.equal('filtersHidden' in applyUiChanges(hidden, { filtersHidden: undefined }), false);
  });

  it('forgets only the typed query when hidden, not the project, and nothing when shown', () => {
    assert.deepEqual(filtersToggleChanges(true), { filtersHidden: true, query: '' });
    assert.deepEqual(filtersToggleChanges(false), { filtersHidden: undefined });
  });

  it('is never hidden on Browse, where the filters are the search', () => {
    assert.equal(filtersAreShown('browse', true), true);
    assert.equal(filtersAreShown('installed', true), false);
    assert.equal(filtersAreShown('installed', undefined), true);
  });
});

describe('the filter button in the title bar', () => {
  it('is offered only where hiding the filters would change something', () => {
    assert.deepEqual(filtersToggleState('installed', false, undefined), {
      available: true,
      shown: true,
    });
    assert.deepEqual(filtersToggleState('updates', false, true), { available: true, shown: false });
    assert.equal(filtersToggleState('browse', false, undefined).available, false);
    assert.equal(filtersToggleState('sources', false, undefined).available, false);
    assert.equal(filtersToggleState('installed', true, undefined).available, false);
  });

  it('is reported to the host once for each change, not for each render', () => {
    const posted: unknown[] = [];
    const report = createFiltersReporter((state) => posted.push(state));

    report({ available: true, shown: true });
    report({ available: true, shown: true });
    report({ available: true, shown: false });
    report({ available: false, shown: false });
    report({ available: false, shown: false });

    assert.deepEqual(posted, [
      { available: true, shown: true },
      { available: true, shown: false },
      { available: false, shown: false },
    ]);
  });
});

describe('applyUiChanges', () => {
  const current = { feedKey: 'a', projectFilter: '', query: 'q', selectedId: 'pad', tab: 'browse' };

  it('keeps fields that are omitted or undefined', () => {
    assert.deepEqual(applyUiChanges(current, { query: undefined, tab: 'installed' }), {
      ...current,
      tab: 'installed',
    });
  });

  it('clears the open package only when selectedId is explicitly undefined', () => {
    assert.equal('selectedId' in applyUiChanges(current, { selectedId: undefined }), false);
    assert.equal(applyUiChanges(current, { query: 'x' }).selectedId, 'pad');
  });
});

describe('project selection', () => {
  const projects = [{ uri: 'a' }, { uri: 'b' }];

  it('sends a bulk change for the picked project, or for every project', () => {
    assert.deepEqual(scopeUris('b', projects), { uris: ['b'] });
    assert.deepEqual(scopeUris('', projects), { uris: ['a', 'b'] });
  });

  it('refuses, with a reason, a bulk change for more projects than a message may name', () => {
    const many = Array.from({ length: MAX_SCOPED_PROJECTS + 1 }, (_, index) => ({
      uri: `file:///p${String(index)}`,
    }));

    assert.deepEqual(scopeUris('', many), { refused: TOO_MANY_PROJECTS });
    assert.match(TOO_MANY_PROJECTS, /at most 1,000 projects\. Pick a project/u);
    assert.deepEqual(scopeUris('file:///p3', many), { uris: ['file:///p3'] });
    assert.equal(
      'uris' in scopeUris('', many.slice(0, MAX_SCOPED_PROJECTS)),
      true,
      'exactly the limit is still sent',
    );
  });

  it('prefers where the package is declared, then the filter, then a sole project', () => {
    assert.deepEqual([...initialProjectSelection(['b'], 'a', projects)], ['b']);
    assert.deepEqual([...initialProjectSelection([], 'a', projects)], ['a']);
    assert.deepEqual([...initialProjectSelection([], '', [{ uri: 'a' }])], ['a']);
    assert.deepEqual([...initialProjectSelection([], '', projects)], []);
  });

  it('adds and removes every given project', () => {
    const selection = new Set(['a']);
    setProjectsSelected(selection, ['b', 'c'], true);
    assert.deepEqual([...selection], ['a', 'b', 'c']);
    setProjectsSelected(selection, ['a', 'c'], false);
    assert.deepEqual([...selection], ['b']);
  });
});

describe('Sources tab rule', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  const status = (tab: string): Parameters<typeof renderStatusNotices>[0] => ({
    discovering: 'Discovering',
    state: {
      failed: false,
      loading: false,
      lookup: 'Looking up',
      trusted: true,
      warnings: [],
    },
    tab,
    untrusted: 'Untrusted',
  });
  const banner = (): HTMLElement | undefined =>
    renderVulnerabilityBanner(1, false, ['package', 'packages'], () => undefined);
  const texts = (tab: string): string[] =>
    renderStatusNotices(status(tab), banner()).map((notice) => notice.textContent ?? '');

  it('leaves out the lookup notice and the vulnerability banner on Sources only', () => {
    assert.deepEqual(texts('sources'), []);
    assert.equal(texts('installed').length, 2);
    assert.match(texts('installed')[0] ?? '', /Looking up/u);
    assert.match(texts('installed')[1] ?? '', /known vulnerabilities/u);
  });

  it('still shows warnings and the operation on Sources', () => {
    const notices = renderStatusNotices(
      {
        ...status('sources'),
        state: {
          failed: false,
          loading: false,
          operation: 'Adding',
          trusted: true,
          warnings: ['Careful'],
        },
      },
      banner(),
    );

    assert.deepEqual(
      notices.map((notice) => notice.textContent),
      ['Careful', 'Adding...'],
    );
  });

  it('leaves out the vulnerability banner on Browse and while a package is open', () => {
    assert.equal(showsVulnerabilityBanner('installed', false), true);
    assert.equal(showsVulnerabilityBanner('browse', false), false);
    assert.equal(showsVulnerabilityBanner('installed', true), false);
    assert.equal(
      renderStatusNotices({ ...status('installed'), detailing: true }, banner()).some((notice) =>
        notice.classList.contains('vulnerability-banner'),
      ),
      false,
    );
  });

  it('draws a project picker only when there is more than one project to pick from', () => {
    const projects = [
      { name: 'a', relativePath: 'a/x', uri: 'a' },
      { name: 'b', relativePath: 'b/x', uri: 'b' },
    ];

    assert.equal(
      renderProjectFilter([], '', () => undefined),
      undefined,
    );
    assert.equal(
      renderProjectFilter(projects.slice(0, 1), '', () => undefined),
      undefined,
    );
    assert.ok(renderProjectFilter(projects, '', () => undefined));
  });

  it('names a project by its path in the picker only when another has the same name, with no tooltip', () => {
    const options = (projects: { name: string; relativePath: string; uri: string }[]): string[] =>
      [
        ...(renderProjectFilter(projects, '', () => undefined)?.querySelectorAll('option') ?? []),
      ].map((option) => `${option.textContent}|${option.hasAttribute('title')}`);

    assert.deepEqual(
      options([
        { name: 'app', relativePath: 'a/app.csproj', uri: 'a' },
        { name: 'app', relativePath: 'b/app.csproj', uri: 'b' },
        { name: 'lib', relativePath: 'lib/lib.csproj', uri: 'c' },
      ]),
      ['All projects|false', 'app (a/app.csproj)|false', 'app (b/app.csproj)|false', 'lib|false'],
    );
  });

  it('hides the toolbar by the attribute: on Sources, while detailing and with its filters hidden', () => {
    const toolbar = dom.window.document.createElement('header');

    setToolbarVisibility(toolbar, 'installed', true);
    assert.equal(toolbar.hidden, true);
    setToolbarVisibility(toolbar, 'installed');
    assert.equal(toolbar.hidden, false);
    setToolbarVisibility(toolbar, 'sources');
    assert.equal(toolbar.hidden, true);
    setToolbarVisibility(toolbar, 'browse');
    assert.equal(toolbar.hidden, false);
    setToolbarVisibility(toolbar, 'installed', false, true);
    assert.equal(toolbar.hidden, true);
    setToolbarVisibility(toolbar, 'browse', false, true);
    assert.equal(toolbar.hidden, false);
    assert.equal(isSourcesTab('sources'), true);
    assert.equal(isSourcesTab('installed'), false);
  });
});

describe('listedInstalls', () => {
  const installs = [
    { projectName: 'a', updateVersion: undefined, vulnerabilities: [{}] },
    { projectName: 'b', updateVersion: '2.0.0', vulnerabilities: [] },
  ];

  it('narrows the vulnerable list to affected installs and names the update they move to', () => {
    const vulnerable = listedInstalls(installs, 'vulnerable', () => true);
    assert.deepEqual(
      vulnerable.installs.map((install) => install.projectName),
      ['a'],
    );
    assert.equal(vulnerable.updateVersion, undefined);
  });

  it('keeps every install in scope on the other lists', () => {
    const updates = listedInstalls(installs, 'updates', (install) => install.projectName !== 'a');
    assert.deepEqual(
      updates.installs.map((install) => install.projectName),
      ['b'],
    );
    assert.equal(updates.updateVersion, '2.0.0');
  });
});
