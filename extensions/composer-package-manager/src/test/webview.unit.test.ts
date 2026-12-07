import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  PackageVersionDetails,
  ProjectSummary,
  RepositorySource,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { CREDENTIAL_FILE_WARNING } from '../../../../src/family/webview/sourceList';
import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
import { PackageManagerApp } from '../webview/app';

const APP: ProjectSummary = {
  about: ['Platform requirements, not packages: php >=8.1.'],
  hasLock: true,
  name: 'acme/app',
  notes: [],
  packagistDisabled: false,
  packages: [],
  relativePath: 'app/composer.json',
  uri: 'file:///app/composer.json',
};
const LIBRARY: ProjectSummary = {
  about: [],
  hasLock: false,
  name: 'acme/library',
  notes: ['No composer.lock: constraints are shown, and no version is assumed to be installed.'],
  packagistDisabled: false,
  packages: [],
  relativePath: 'library/composer.json',
  uri: 'file:///library/composer.json',
};

const MONOLOG: InstalledPackage = {
  description: '<img src=x onerror="alert(1)">',
  id: 'monolog/monolog',
  installs: [
    {
      baseline: '3.12.1',
      constraint: '^3.5',
      kind: 'runtime',
      local: false,
      locked: '3.12.1',
      projectName: 'acme/app',
      projectUri: APP.uri,
      vulnerabilities: [],
    },
    {
      constraint: '^3.5',
      kind: 'development',
      local: false,
      projectName: 'acme/library',
      projectUri: LIBRARY.uri,
      vulnerabilities: [],
    },
  ],
  lookup: 'pending',
};
const OLD: InstalledPackage = {
  abandoned: 'Abandoned; use acme/new instead.',
  id: 'acme/old',
  installs: [
    {
      baseline: '1.9.0',
      constraint: '^2.0',
      kind: 'runtime',
      local: false,
      locked: '1.9.0',
      note: 'composer.lock is out of date: 1.9.0 does not satisfy ^2.0. Run composer update.',
      projectName: 'acme/app',
      projectUri: APP.uri,
      vulnerabilities: [],
    },
  ],
  lookup: 'pending',
};

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    includePrerelease: false,
    lookupInProgress: false,
    packages: [MONOLOG, OLD],
    projects: [APP, LIBRARY],
    sources: [],
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

const DETAILS: PackageDetails = {
  id: 'monolog/monolog',
  selected: {
    abandoned: 'Abandoned; use acme/new instead.',
    description: 'Sends your logs to files, sockets, inboxes and databases',
    homepage: 'https://seldaek.github.io/monolog/',
    keywords: ['log', 'logging'],
    license: 'MIT',
    requirements: [
      { constraint: '>=8.1', name: 'php' },
      { constraint: '^2.0 || ^3.0', name: 'psr/log' },
    ],
    version: '3.12.1',
  },
  versions: [
    { prerelease: false, version: '3.12.1' },
    { prerelease: true, version: '4.0.0-beta1' },
    { prerelease: false, version: '3.5.0' },
  ],
};

interface Harness {
  readonly app: PackageManagerApp;
  readonly document: Document;
  /** What the title bar's filter button was told, kept apart so `posted` is the user's intent. */
  readonly filters: WebviewToExtensionMessage[];
  readonly posted: WebviewToExtensionMessage[];
  readonly saved: PersistedUiState[];
}

function mount(persisted?: PersistedUiState): Harness {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', { pretendToBeVisual: true });
  const globals = globalThis as Record<string, unknown>;
  globals.document = dom.window.document;
  globals.window = dom.window;
  globals.HTMLElement = dom.window.HTMLElement;
  const posted: WebviewToExtensionMessage[] = [];
  const filters: WebviewToExtensionMessage[] = [];
  const saved: PersistedUiState[] = [];
  const app = new PackageManagerApp(
    dom.window.document.getElementById('app') as HTMLElement,
    {
      getState: () => persisted,
      post: (message) => (message.type === 'filtersState' ? filters : posted).push(message),
      setState: (next) => saved.push(next),
    },
    { searchDelayMs: 0 },
  );

  return { app, document: dom.window.document, filters, posted, saved };
}

const texts = (harness: Harness, selector: string): string[] =>
  [...harness.document.querySelectorAll(selector)].map((element) => element.textContent ?? '');
const click = (harness: Harness, selector: string): void =>
  (harness.document.querySelector(selector) as HTMLElement).click();

describe('Composer PackageManagerApp', () => {
  it('offers the tabs for browsing, checking and changing packages, and for where they come from', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(
      texts(harness, '.tab').map((label) => label.replace(/\d+$/u, '')),
      ['Browse', 'Installed', 'Vulnerable', 'Updates', 'Consolidate', 'Sources'],
    );
    assert.deepEqual(texts(harness, '.tab .count'), ['2']);
    assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
  });

  it('shows the locked version, or the constraint when nothing is locked, and renders text as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['monolog/monolog', 'acme/old']);
    assert.deepEqual(texts(harness, '.package-versions .version.current'), ['2 versions', '1.9.0']);
    assert.equal(harness.document.querySelector('.package-description img'), null);
    assert.match(texts(harness, '.package-description')[0] ?? '', /<img src=x/u);
  });

  it('marks an abandoned package and a stale lock on the row', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    const row = [...harness.document.querySelectorAll('.package-row')][1] as HTMLElement;

    assert.equal(
      row.querySelector('.status-mark.deprecated')?.getAttribute('title'),
      'Abandoned; use acme/new instead.',
    );
    assert.match(
      row.querySelector('.status-mark.issue')?.getAttribute('title') ?? '',
      /composer\.lock is out of date/u,
    );
  });

  it('scopes the list to the chosen project and filters by name', () => {
    const harness = mount({ projectFilter: LIBRARY.uri, query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['monolog/monolog']);
    assert.deepEqual(texts(harness, '.package-versions .version.current'), ['^3.5']);

    const filtered = mount({ projectFilter: '', query: 'old', tab: 'installed' });
    filtered.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(filtered, '.package-name'), ['acme/old']);
  });

  it('says when no project or no dependency was found', () => {
    const none = mount();
    none.app.handleMessage({ state: state({ packages: [], projects: [] }), type: 'state' });
    assert.match(none.document.body.textContent ?? '', /No composer\.json files were found/u);

    const empty = mount();
    empty.app.handleMessage({ state: state({ packages: [] }), type: 'state' });
    assert.match(empty.document.body.textContent ?? '', /No dependencies were found/u);
  });

  it('asks for workspace trust to change packages, and says nothing once it is granted', () => {
    const trusted = mount();
    trusted.app.handleMessage({ state: state(), type: 'state' });

    assert.equal(trusted.document.querySelector('.notice'), null);

    const untrusted = mount();
    untrusted.app.handleMessage({ state: state({ trusted: false }), type: 'state' });

    assert.match(
      texts(untrusted, '.notice')[0] ?? '',
      /Workspace trust is required to install, update or remove packages\./u,
    );
  });

  it('shows discovery warnings and a loading state before the first state', () => {
    const harness = mount();

    assert.match(harness.document.body.textContent ?? '', /Discovering projects/u);

    harness.app.handleMessage({
      state: state({ warnings: ['app/composer.json is not a valid composer.json: oops'] }),
      type: 'state',
    });

    assert.match(texts(harness, '.notice')[0] ?? '', /not a valid composer\.json/u);
  });

  describe('Browse', () => {
    it('searches after a pause, ignores a superseded response and shows what is installed', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      const input = harness.document.querySelector('input[type="search"]') as HTMLInputElement;

      input.value = 'monolog';
      input.dispatchEvent(
        new (harness.document.defaultView as Window & typeof globalThis).Event('input'),
      );

      return new Promise<void>((resolve) =>
        setTimeout(() => {
          const search = harness.posted.find((message) => message.type === 'search');
          assert.ok(search && search.type === 'search');
          assert.equal(search.query, 'monolog');
          assert.equal(search.skip, 0);

          harness.app.handleMessage({
            append: false,
            errors: [],
            hasMore: true,
            requestId: search.requestId + 99,
            results: [{ id: 'stale/result', installedProjects: [], installedVersions: [] }],
            type: 'searchResults',
          });
          assert.equal(harness.document.querySelector('.package-row'), null);

          harness.app.handleMessage({
            append: false,
            errors: [],
            hasMore: true,
            requestId: search.requestId,
            results: [
              {
                description: 'Logging',
                downloads: 1_500_000,
                id: 'monolog/monolog',
                installedProjects: ['acme/app'],
                installedVersions: ['3.12.1'],
              },
              { id: 'symfony/monolog-bridge', installedProjects: [], installedVersions: [] },
            ],
            type: 'searchResults',
          });

          assert.deepEqual(texts(harness, '.package-name'), [
            'monolog/monolog',
            'symfony/monolog-bridge',
          ]);
          assert.match(texts(harness, '.package-publisher')[0] ?? '', /1\.5M downloads/u);
          assert.deepEqual(texts(harness, '.package-versions'), ['3.12.1', '']);
          assert.ok(harness.document.querySelector('[data-key="load-more"]'));
          resolve();
        }, 20),
      );
    });

    it('shows a failed search as an error, not as no results', () => {
      const harness = mount({ projectFilter: '', query: 'x', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      const search = harness.posted.find((message) => message.type === 'search');
      assert.ok(search && search.type === 'search');

      harness.app.handleMessage({
        append: false,
        errors: ['Packagist answered 503 for The search.'],
        hasMore: false,
        requestId: search.requestId,
        results: [],
        type: 'searchResults',
      });

      assert.match(texts(harness, '.notice.error')[0] ?? '', /answered 503/u);
    });

    it('asks for the next page from the number of results already shown', () => {
      const harness = mount({ projectFilter: '', query: 'x', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      const first = harness.posted.find((message) => message.type === 'search');
      assert.ok(first && first.type === 'search');
      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: true,
        requestId: first.requestId,
        results: [{ id: 'a/b', installedProjects: [], installedVersions: [] }],
        type: 'searchResults',
      });

      click(harness, '[data-key="load-more"]');

      const next = harness.posted.filter((message) => message.type === 'search').at(-1);
      assert.ok(next && next.type === 'search');
      assert.equal(next.skip, 1);
    });
  });

  describe('details', () => {
    function openDetails(): Harness {
      const harness = mount();
      harness.app.handleMessage({ state: state(), type: 'state' });
      click(harness, '[data-key="installed:monolog/monolog"]');
      const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
      assert.ok(request && request.type === 'loadPackageDetails');
      harness.app.handleMessage({
        details: DETAILS,
        requestId: request.requestId,
        type: 'packageDetails',
      });
      return harness;
    }

    it('shows the constraint and locked version of each project, with its notes', () => {
      const harness = openDetails();

      assert.deepEqual(texts(harness, '.project-name'), ['acme/app', 'acme/library']);
      assert.deepEqual(texts(harness, '.project-choice .version'), ['^3.5 → 3.12.1', '^3.5']);
      const notes = texts(harness, '.project-note').join('\n');
      assert.match(notes, /Declared in app\/composer\.json/u);
      assert.match(notes, /No composer\.lock/u);
      // The platform is a fact about the project, not about this package, so it is not on the row.
      assert.doesNotMatch(notes, /Platform requirements/u);
    });

    it('says what is true of the projects once, behind a button, and not on every row', () => {
      const harness = openDetails();
      const about = harness.document.querySelector('[data-key="project-about"]') as HTMLElement;
      const panel = harness.document.getElementById('disclosure-project-about') as HTMLElement;

      assert.equal(about.getAttribute('aria-label'), 'About these projects');
      assert.equal(about.getAttribute('aria-expanded'), 'false');
      assert.equal(panel.hidden, true);

      about.click();

      assert.equal(
        (harness.document.querySelector('[data-key="project-about"]') as HTMLElement).getAttribute(
          'aria-expanded',
        ),
        'true',
      );
      assert.equal(
        (harness.document.getElementById('disclosure-project-about') as HTMLElement).textContent,
        'acme/app: Platform requirements, not packages: php >=8.1.',
      );
    });

    it('has the way back as an icon beside the name, with a name of its own', () => {
      const harness = openDetails();
      const back = harness.document.querySelector('[data-key="details-back"]') as HTMLElement;

      assert.equal(back.getAttribute('aria-label'), 'Back to the list');
      assert.ok(back.querySelector('.codicon-arrow-left'));
      assert.equal(back.parentElement, harness.document.querySelector('.details-header'));
      assert.equal(harness.document.querySelector('.details-nav'), null);
    });

    it('lists requirements with their platform requirements, and the metadata', () => {
      const harness = openDetails();

      assert.deepEqual(texts(harness, '.dependency-list li'), [
        'php (>=8.1)',
        'psr/log (^2.0 || ^3.0)',
      ]);
      assert.match(harness.document.body.textContent ?? '', /Sends your logs to files/u);
      assert.match(texts(harness, '.metadata')[0] ?? '', /MIT/u);
      assert.equal(
        harness.document.querySelector('.metadata a')?.getAttribute('href'),
        'https://seldaek.github.io/monolog/',
      );
      assert.match(texts(harness, '.notice.warning')[0] ?? '', /Abandoned; use acme\/new/u);
    });

    it('hides pre-releases from the version picker until they are wanted or installed', () => {
      const harness = openDetails();
      const options = (): string[] => texts(harness, '[data-key="details-version"] option');

      assert.deepEqual(options(), ['3.12.1 (installed)', '3.5.0']);

      harness.app.handleMessage({ state: state({ includePrerelease: true }), type: 'state' });
      harness.app.handleMessage({
        details: DETAILS,
        requestId: (harness.posted.at(-1) as { requestId: number }).requestId,
        type: 'packageDetails',
      });

      assert.deepEqual(options(), ['3.12.1 (installed)', '4.0.0-beta1', '3.5.0']);
    });

    it('asks for the chosen version and goes back to the list', () => {
      const harness = openDetails();
      const select = harness.document.querySelector(
        '[data-key="details-version"]',
      ) as HTMLSelectElement;

      select.value = '3.5.0';
      select.dispatchEvent(
        new (harness.document.defaultView as Window & typeof globalThis).Event('change'),
      );

      assert.deepEqual(harness.posted.at(-1), {
        id: 'monolog/monolog',
        requestId: (harness.posted.at(-1) as { requestId: number }).requestId,
        type: 'loadPackageDetails',
        version: '3.5.0',
      });

      click(harness, '[data-key="details-back"]');
      assert.ok(harness.document.querySelector('.package-list'));
    });

    it('shows a lookup failure beside what is already known about the package', () => {
      const harness = mount();
      harness.app.handleMessage({ state: state(), type: 'state' });
      click(harness, '[data-key="installed:acme/old"]');
      const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
      assert.ok(request && request.type === 'loadPackageDetails');

      harness.app.handleMessage({
        error: 'Not found on Packagist. It may be private or come from another repository.',
        requestId: request.requestId,
        type: 'packageDetails',
      });

      assert.match(texts(harness, '.notice.error')[0] ?? '', /Not found on Packagist/u);
      assert.deepEqual(texts(harness, '.project-name'), ['acme/app', 'acme/library']);
    });
  });

  it('restores the persisted tab and open package once the first state arrives', () => {
    const harness = mount({
      projectFilter: '',
      query: '',
      selectedId: 'monolog/monolog',
      tab: 'installed',
    });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(
      harness.posted.filter((message) => message.type === 'loadPackageDetails'),
      [{ id: 'monolog/monolog', requestId: 1, type: 'loadPackageDetails' }],
    );
  });

  it('opens the tab the host asks for and ignores one it lacks', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    for (const tab of ['browse', 'vulnerable', 'updates', 'consolidate', 'sources'] as const) {
      harness.app.handleMessage({ tab, type: 'showTab' });
      assert.equal(harness.saved.at(-1)?.tab, tab);
    }

    harness.app.handleMessage({ tab: 'nowhere', type: 'showTab' });
    assert.equal(harness.saved.at(-1)?.tab, 'sources');
  });

  it('tells the host about the prerelease switch', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    click(harness, '.prerelease input');

    assert.deepEqual(harness.posted.at(-1), {
      includePrerelease: true,
      type: 'setIncludePrerelease',
    });
  });

  describe('the space the chrome gives back', () => {
    const VULNERABLE: InstalledPackage = {
      ...MONOLOG,
      highestSeverity: 'high',
      installs: [
        {
          ...(MONOLOG.installs[0] as InstalledPackage['installs'][number]),
          vulnerabilities: [{ id: 'PKSA-1', severity: 'high' }],
        },
      ],
    };
    const toolbar = (harness: Harness): HTMLElement =>
      harness.document.querySelector('.toolbar') as HTMLElement;
    const filtersState = (harness: Harness): WebviewToExtensionMessage | undefined =>
      harness.filters.at(-1);
    const setFilters = (harness: Harness, shown: boolean): void =>
      harness.app.handleMessage({ shown, type: 'setFilters' });
    const mountInstalled = (persisted?: Partial<PersistedUiState>): Harness => {
      const harness = mount({ projectFilter: '', query: '', tab: 'installed', ...persisted });
      harness.app.handleMessage({ state: state({ packages: [VULNERABLE] }), type: 'state' });
      return harness;
    };

    it('shows the filters by default, and tells the host its button applies', () => {
      const harness = mountInstalled();

      assert.equal(toolbar(harness).hidden, false);
      assert.deepEqual(filtersState(harness), {
        available: true,
        shown: true,
        type: 'filtersState',
      });
      // The button is the host's now: beside the tabs there is only More and its menu.
      assert.deepEqual(
        [...(harness.document.querySelector('.tab-row')?.children ?? [])].map(
          (child) => child.className,
        ),
        ['tabs', 'icon-button tab-more', 'tab-menu'],
      );
      assert.equal(harness.document.querySelector('.tab-bar'), null);
    });

    it('hides the whole toolbar and forgets the search text, but not the project or pre-release', () => {
      const harness = mountInstalled({ projectFilter: APP.uri, query: 'monolog' });
      harness.app.handleMessage({
        state: state({ includePrerelease: true, packages: [VULNERABLE] }),
        type: 'state',
      });

      setFilters(harness, false);

      assert.equal(toolbar(harness).hidden, true);
      assert.equal((harness.document.querySelector('.search input') as HTMLInputElement).value, '');
      // Hiding the controls does not undo a choice the user made with them.
      assert.deepEqual(harness.saved.at(-1), {
        filtersHidden: true,
        projectFilter: APP.uri,
        query: '',
        tab: 'installed',
      });
      assert.equal(
        harness.posted.some((message) => message.type === 'setIncludePrerelease'),
        false,
      );
      assert.deepEqual(filtersState(harness), {
        available: true,
        shown: false,
        type: 'filtersState',
      });
      // Nothing is filtered by what was typed once the box is gone.
      assert.equal(texts(harness, '.package-name').length, 1);

      const reloaded = mount(harness.saved.at(-1));
      reloaded.app.handleMessage({ state: state({ packages: [VULNERABLE] }), type: 'state' });
      assert.equal(toolbar(reloaded).hidden, true);
    });

    it('shows the filters again, puts the caret in the search box and saves the default', () => {
      const harness = mountInstalled({ filtersHidden: true });

      setFilters(harness, true);

      assert.equal(toolbar(harness).hidden, false);
      assert.equal(harness.document.activeElement, harness.document.querySelector('.search input'));
      assert.equal('filtersHidden' in (harness.saved.at(-1) ?? {}), false);
    });

    it('does nothing when asked for the state it is already in', () => {
      const harness = mountInstalled();
      const saves = harness.saved.length;

      setFilters(harness, true);

      assert.equal(harness.saved.length, saves);
    });

    it('always has its toolbar on Browse, where the search is the point, and offers no button', () => {
      const harness = mountInstalled({ filtersHidden: true });

      harness.app.handleMessage({ tab: 'browse', type: 'showTab' });

      assert.equal(toolbar(harness).hidden, false);
      assert.deepEqual(filtersState(harness), {
        available: false,
        shown: false,
        type: 'filtersState',
      });
      // A request to hide them where they cannot be hidden is ignored.
      setFilters(harness, false);
      assert.equal(harness.saved.at(-1)?.filtersHidden, true);

      harness.app.handleMessage({ tab: 'installed', type: 'showTab' });
      assert.equal(toolbar(harness).hidden, true);
    });

    it('shows the filters when the search is used on Browse, so typed text is never out of sight', () => {
      const typed = mountInstalled({ filtersHidden: true, tab: 'browse' });
      const input = typed.document.querySelector('.search input') as HTMLInputElement;
      input.value = 'monolog';
      const view = typed.document.defaultView as Window & typeof globalThis;
      input.dispatchEvent(new view.Event('input', { bubbles: true }));

      assert.equal('filtersHidden' in (typed.saved.at(-1) ?? {}), false);
    });

    it('offers no button on Sources, whose toolbar is hidden', () => {
      const harness = mountInstalled();

      harness.app.handleMessage({ tab: 'sources', type: 'showTab' });

      assert.equal(filtersState(harness)?.type, 'filtersState');
      assert.equal((filtersState(harness) as { available: boolean }).available, false);
      assert.equal(toolbar(harness).hidden, true);
    });

    it('hides the toolbar while a package is open, and brings it back with the list', () => {
      const harness = mountInstalled();
      const toolbar = harness.document.querySelector('.toolbar') as HTMLElement;

      assert.equal(toolbar.hidden, false);
      click(harness, '[data-key="installed:monolog/monolog"]');
      assert.equal(toolbar.hidden, true);
      click(harness, '[data-key="details-back"]');
      assert.equal(toolbar.hidden, false);
    });

    it('shows the vulnerability banner on the lists of what is installed, and nowhere else', () => {
      const harness = mountInstalled();
      const banner = (): Element | null => harness.document.querySelector('.vulnerability-banner');

      for (const tab of ['installed', 'updates', 'consolidate'] as const) {
        harness.app.handleMessage({ tab, type: 'showTab' });
        assert.ok(banner(), tab);
      }

      for (const tab of ['browse', 'vulnerable', 'sources'] as const) {
        harness.app.handleMessage({ tab, type: 'showTab' });
        assert.equal(banner(), null, tab);
      }

      harness.app.handleMessage({ tab: 'installed', type: 'showTab' });
      click(harness, '[data-key="installed:monolog/monolog"]');
      assert.equal(banner(), null);
    });

    it('draws no project picker when there is one project, and keeps the prerelease switch', () => {
      const harness = mount();
      harness.app.handleMessage({ state: state({ projects: [APP] }), type: 'state' });

      assert.equal(harness.document.querySelector('[data-key="project-filter"]'), null);
      assert.ok(harness.document.querySelector('.prerelease input'));

      harness.app.handleMessage({ state: state(), type: 'state' });
      assert.ok(harness.document.querySelector('[data-key="project-filter"]'));
    });
  });

  describe('checks', () => {
    const NOTE = 'Needs a new constraint: 2.0.0 is outside ^1.0.';
    const UNCHECKED = 'No composer.lock, so no installed version is known.';
    const MISSING = 'Not found on Packagist. It may be private or come from another repository.';
    const install = (
      projectName: string,
      projectUri: string,
      overrides: Partial<InstalledPackage['installs'][number]> = {},
    ): InstalledPackage['installs'][number] => ({
      baseline: '1.0.0',
      constraint: '^1.0',
      kind: 'runtime',
      local: false,
      locked: '1.0.0',
      projectName,
      projectUri,
      vulnerabilities: [],
      ...overrides,
    });

    const VULNERABLE: InstalledPackage = {
      highestSeverity: 'critical',
      id: 'acme/vuln',
      installs: [
        install('acme/app', APP.uri, {
          baseline: '1.1.0',
          locked: '1.1.0',
          updateNote: NOTE,
          updateVersion: '2.0.0',
          vulnerabilities: [
            {
              advisoryUrl: 'https://packagist.org/security-advisories/PKSA-1',
              cve: 'CVE-2026-0001',
              id: 'PKSA-1',
              severity: 'critical',
              title: 'Code injection',
            },
            { id: 'PKSA-2', severity: 'low', title: 'Information leak' },
          ],
        }),
        install('acme/library', LIBRARY.uri, {
          baseline: '1.9.0',
          locked: '1.9.0',
          updateVersion: '2.0.0',
        }),
      ],
      lookup: 'found',
      updateVersion: '2.0.0',
    };
    const OUTDATED: InstalledPackage = {
      id: 'acme/outdated',
      installs: [install('acme/app', APP.uri, { updateVersion: '1.4.0' })],
      lookup: 'found',
      updateVersion: '1.4.0',
    };
    const CURRENT: InstalledPackage = {
      id: 'acme/current',
      installs: [install('acme/app', APP.uri)],
      lookup: 'found',
    };
    const PRIVATE: InstalledPackage = {
      id: 'acme/internal',
      installs: [install('acme/app', APP.uri, { updateGap: MISSING, vulnerabilityGap: MISSING })],
      lookup: 'notFound',
      lookupMessage: MISSING,
    };
    const NO_LOCK: InstalledPackage = {
      id: 'acme/unlocked',
      installs: [
        {
          constraint: '^1.0',
          kind: 'runtime',
          local: false,
          projectName: 'acme/library',
          projectUri: LIBRARY.uri,
          updateGap: UNCHECKED,
          vulnerabilities: [],
          vulnerabilityGap: UNCHECKED,
        },
      ],
      lookup: 'found',
    };
    // In name order, as the host sends them.
    const CHECKED = [CURRENT, PRIVATE, OUTDATED, NO_LOCK, VULNERABLE];

    function open(
      tab: PersistedUiState['tab'],
      overrides: Partial<PackageManagerState> = {},
      persisted: Partial<PersistedUiState> = {},
    ): Harness {
      const harness = mount({ projectFilter: '', query: '', tab, ...persisted });
      harness.app.handleMessage({
        state: state({ packages: CHECKED, ...overrides }),
        type: 'state',
      });
      return harness;
    }

    describe('tabs and banner', () => {
      it('counts the packages each list would show', () => {
        const harness = open('installed');

        assert.deepEqual(
          texts(harness, '.tab').map((label) => label.replace('Browse', 'Browse0')),
          ['Browse0', 'Installed5', 'Vulnerable1', 'Updates2', 'Consolidate', 'Sources'],
        );
      });

      it('scopes the counts to the chosen project', () => {
        const harness = open('installed', {}, { projectFilter: LIBRARY.uri });

        // Installed in two packages, with an update for one; the vulnerable one has no advisory here.
        assert.deepEqual(texts(harness, '.tab .count'), ['2', '1']);
      });

      it('warns that packages have known vulnerabilities, until the Vulnerable tab is open', () => {
        const harness = open('installed');
        const banner = harness.document.querySelector('.vulnerability-banner');

        assert.match(banner?.textContent ?? '', /1 locked package has known vulnerabilities\./u);
        assert.ok(banner?.classList.contains('severe'));

        click(harness, '[data-key="show-vulnerable"]');

        assert.equal(harness.saved.at(-1)?.tab, 'vulnerable');
        assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
      });

      it('shows no banner when no locked package has a vulnerability', () => {
        const harness = open('installed', { packages: [OUTDATED, CURRENT] });

        assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
      });

      it('says Packagist is being asked, on every tab but Browse', () => {
        const checking = /Checking Packagist for updates and vulnerabilities/u;

        for (const tab of ['installed', 'vulnerable', 'updates'] as const) {
          assert.match(
            open(tab, { lookupInProgress: true }).document.body.textContent ?? '',
            checking,
            tab,
          );
        }

        assert.doesNotMatch(
          open('browse', { lookupInProgress: true }).document.body.textContent ?? '',
          checking,
        );
        assert.doesNotMatch(open('updates').document.body.textContent ?? '', checking);
      });
    });

    describe('Updates', () => {
      it('lists the packages that have an update, with the version they would move to', () => {
        const harness = open('updates');

        assert.deepEqual(texts(harness, '.package-name'), ['acme/outdated', 'acme/vuln']);
        assert.deepEqual(texts(harness, '.package-versions .version.target'), ['1.4.0', '2.0.0']);
        assert.match(texts(harness, '.list-heading')[0] ?? '', /2 updates/u);
      });

      it('says in the row when an update needs a new constraint, and nothing when it does not', () => {
        const harness = open('updates');
        const rows = [...harness.document.querySelectorAll('.package-row')];

        assert.equal(rows[0]?.querySelector('.row-note'), null);
        assert.equal(rows[1]?.querySelector('.row-note')?.textContent, NOTE);
      });

      it('names the packages it could not check, and does not claim they are up to date', () => {
        const harness = open('updates');
        const warning = texts(harness, '.notice.warning').join('\n');

        assert.match(
          warning,
          /2 packages were not checked for updates: acme\/internal, acme\/unlocked\./u,
        );
      });

      it('shows the reason a package was not checked on its row in Installed', () => {
        const harness = open('installed');
        const marks = new Map(
          [...harness.document.querySelectorAll('.package-row')].map((row) => [
            row.querySelector('.package-name')?.textContent,
            row.querySelector('.status-mark.unchecked')?.getAttribute('title'),
          ]),
        );

        assert.equal(
          marks.get('acme/internal'),
          `Not checked for updates or vulnerabilities: ${MISSING}`,
        );
        assert.equal(
          marks.get('acme/unlocked'),
          `Not checked for updates or vulnerabilities: ${UNCHECKED}`,
        );
        assert.equal(marks.get('acme/current'), undefined);
      });

      it('leaves the not-checked notice to the tabs it is about, because Installed marks each row', () => {
        const harness = open('installed');

        assert.doesNotMatch(texts(harness, '.notice').join('\n'), /not checked for/u);
      });

      it('is scoped to the chosen project', () => {
        const harness = open('updates', {}, { projectFilter: LIBRARY.uri });

        assert.deepEqual(texts(harness, '.package-name'), ['acme/vuln']);
        assert.deepEqual(texts(harness, '.package-versions .version.current'), ['1.9.0']);
        assert.match(
          texts(harness, '.notice.warning').join('\n'),
          /1 package was not checked for updates: acme\/unlocked\./u,
        );
      });

      it('says so, rather than "up to date", while Packagist is still being asked', () => {
        const harness = open('updates', { lookupInProgress: true, packages: [CURRENT] });

        assert.match(
          harness.document.body.textContent ?? '',
          /Checking Packagist for updates\.\.\./u,
        );
        assert.doesNotMatch(harness.document.body.textContent ?? '', /up to date/u);
      });

      it('says everything is up to date only when everything was checked', () => {
        const clean = open('updates', { packages: [CURRENT] });
        const partial = open('updates', { packages: [CURRENT, PRIVATE] });
        const none = open('updates', { packages: [PRIVATE, NO_LOCK] });

        assert.match(clean.document.body.textContent ?? '', /All packages are up to date\./u);
        assert.match(
          partial.document.body.textContent ?? '',
          /All the packages that could be checked are up to date\./u,
        );
        assert.match(
          none.document.body.textContent ?? '',
          /No package could be checked for updates\./u,
        );
      });

      it('opens a package on the version its update moves to, when that version is one the host accepts', () => {
        const harness = open('updates');
        click(harness, '[data-key="updates:acme/vuln"]');

        assert.deepEqual(harness.posted.at(-1), {
          id: 'acme/vuln',
          requestId: 1,
          type: 'loadPackageDetails',
          version: '2.0.0',
        });

        const odd = open('updates', {
          packages: [
            {
              ...OUTDATED,
              installs: [install('acme/app', APP.uri, { updateVersion: '1.0.0-RC.1.2' })],
              updateVersion: '1.0.0-RC.1.2',
            },
          ],
        });
        click(odd, '[data-key="updates:acme/outdated"]');

        assert.deepEqual(odd.posted.at(-1), {
          id: 'acme/outdated',
          requestId: 1,
          type: 'loadPackageDetails',
        });
      });
    });

    describe('Vulnerable', () => {
      it('lists only the packages with an advisory for a locked version', () => {
        const harness = open('vulnerable');

        assert.deepEqual(texts(harness, '.package-name'), ['acme/vuln']);
        assert.deepEqual(texts(harness, '.package-versions .version.current'), ['1.1.0']);
      });

      it('marks the row with the highest severity and counts each advisory once', () => {
        const harness = open('vulnerable');
        const mark = harness.document.querySelector('.status-mark.vulnerable');

        assert.ok(mark?.classList.contains('critical'));
        assert.match(
          mark?.getAttribute('aria-label') ?? '',
          /2 known vulnerabilities, the most severe critical/u,
        );
      });

      it('counts an advisory that affects two projects once, and takes the severity of what is in scope', () => {
        const advisory = { id: 'PKSA-9', severity: 'moderate', title: 'Shared' } as const;
        const shared: InstalledPackage = {
          ...OUTDATED,
          highestSeverity: 'moderate',
          installs: [
            install('acme/app', APP.uri, { vulnerabilities: [advisory] }),
            install('acme/library', LIBRARY.uri, {
              vulnerabilities: [
                advisory,
                { id: 'PKSA-10', severity: 'critical', title: 'Library only' },
              ],
            }),
          ],
        };
        const all = open('vulnerable', { packages: [shared] });
        const app = open('vulnerable', { packages: [shared] }, { projectFilter: APP.uri });

        assert.match(
          all.document.querySelector('.status-mark.vulnerable')?.getAttribute('aria-label') ?? '',
          /2 known vulnerabilities, the most severe critical/u,
        );
        assert.match(
          app.document.querySelector('.status-mark.vulnerable')?.getAttribute('aria-label') ?? '',
          /Known vulnerability, moderate/u,
        );
      });

      it('names the packages it could not check, and never lists them as safe', () => {
        const harness = open('vulnerable');
        const warning = texts(harness, '.notice.warning').join('\n');

        assert.match(
          warning,
          /2 packages were not checked for vulnerabilities: acme\/internal, acme\/unlocked\./u,
        );
        assert.deepEqual(texts(harness, '.package-name'), ['acme/vuln']);
      });

      it('does not claim there are none when nothing, or only some of it, could be checked', () => {
        const clean = open('vulnerable', { packages: [CURRENT] });
        const partial = open('vulnerable', { packages: [CURRENT, PRIVATE] });
        const none = open('vulnerable', { packages: [PRIVATE, NO_LOCK] });

        assert.match(
          clean.document.body.textContent ?? '',
          /No known vulnerabilities were reported for the locked packages\./u,
        );
        assert.match(
          partial.document.body.textContent ?? '',
          /No known vulnerabilities in the packages that could be checked\./u,
        );
        assert.match(
          none.document.body.textContent ?? '',
          /No package could be checked for vulnerabilities\./u,
        );
        assert.doesNotMatch(none.document.body.textContent ?? '', /were reported/u);
      });

      it('says so, rather than "none", while Packagist is still being asked', () => {
        const harness = open('vulnerable', { lookupInProgress: true, packages: [CURRENT] });

        assert.match(
          harness.document.body.textContent ?? '',
          /Checking Packagist for vulnerabilities\.\.\./u,
        );
        assert.doesNotMatch(harness.document.body.textContent ?? '', /No known vulnerabilities/u);
      });
    });

    describe('details', () => {
      function openVulnerable(): Harness {
        const harness = open('vulnerable');
        click(harness, '[data-key="vulnerable:acme/vuln"]');
        const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
        assert.ok(request && request.type === 'loadPackageDetails');
        harness.app.handleMessage({
          details: { ...DETAILS, id: 'acme/vuln' },
          requestId: request.requestId,
          type: 'packageDetails',
        });
        return harness;
      }

      it('lists each advisory for the locked version, most severe first, linked and with its CVE', () => {
        const harness = openVulnerable();
        const items = [...harness.document.querySelectorAll('.advisories .vulnerability-list li')];

        assert.equal(items.length, 2);
        assert.match(items[0]?.textContent ?? '', /Critical severity/u);
        assert.match(items[0]?.textContent ?? '', /Code injection/u);
        assert.match(items[0]?.textContent ?? '', /CVE-2026-0001/u);
        assert.match(items[0]?.textContent ?? '', /1\.1\.0 in acme\/app/u);
        assert.equal(
          items[0]?.querySelector('a')?.getAttribute('href'),
          'https://packagist.org/security-advisories/PKSA-1',
        );
        assert.match(items[1]?.textContent ?? '', /Low severity/u);
        assert.equal(items[1]?.querySelector('a'), null);
      });

      it('keeps the advisories behind an accordion header, so they cost one line until they are asked for', () => {
        const harness = openVulnerable();
        const button = (): HTMLButtonElement =>
          harness.document.querySelector('[data-key="advisories"]') as HTMLButtonElement;
        const panel = (): HTMLElement =>
          harness.document.getElementById('disclosure-advisories') as HTMLElement;

        // The whole header is the button, so its name is the summary, not a label beside it.
        assert.match(button().textContent ?? '', /known vulnerabilities/u);
        assert.ok(button().contains(button().querySelector('strong')));
        assert.ok(button().querySelector('.codicon-chevron-right'));
        assert.equal(button().getAttribute('aria-expanded'), 'false');
        assert.equal(button().getAttribute('aria-controls'), 'disclosure-advisories');
        assert.equal(panel().hidden, true);
        assert.match(texts(harness, '.advisories strong')[0] ?? '', /known vulnerabilities/u);
        // How severe the worst is, said before it is opened, in words and in the edge.
        assert.match(button().querySelector('.badge')?.textContent ?? '', /severe|severity/u);
        assert.ok(harness.document.querySelector('.advisory-notice[class*="severity-"]'));
        // The words are the page's colour: only the edge and the badges say how serious it is.
        assert.equal(harness.document.querySelector('.advisories.notice'), null);

        button().click();

        assert.equal(button().getAttribute('aria-expanded'), 'true');
        assert.ok(button().querySelector('.codicon-chevron-down'));
        assert.equal(panel().hidden, false);
        assert.equal(panel().querySelectorAll('li').length, 2);

        const view = harness.document.defaultView as Window & typeof globalThis;
        panel().dispatchEvent(
          new view.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }),
        );

        assert.equal(panel().hidden, true);
        assert.equal(harness.document.activeElement, button());
      });

      it('says per project what could not be checked and what an update needs', () => {
        const harness = openVulnerable();
        const notes = texts(harness, '.project-note').join('\n');

        assert.match(notes, /Needs a new constraint: 2\.0\.0 is outside \^1\.0\./u);

        const unlocked = open('installed', { packages: [NO_LOCK] });
        click(unlocked, '[data-key="installed:acme/unlocked"]');

        assert.match(
          texts(unlocked, '.project-note').join('\n'),
          /Not checked for updates or vulnerabilities: No composer\.lock/u,
        );
      });

      it('shows no advisory section for a package without vulnerabilities', () => {
        const harness = open('installed');
        click(harness, '[data-key="installed:acme/current"]');
        harness.app.handleMessage({
          details: { ...DETAILS, id: 'acme/current' },
          requestId: (harness.posted.at(-1) as { requestId: number }).requestId,
          type: 'packageDetails',
        });

        assert.equal(harness.document.querySelector('.advisories'), null);
      });
    });
  });

  describe('Sources', () => {
    const IN_APP = { name: 'acme/app', uri: APP.uri };
    const NO_ID =
      'It is declared without an id, so Composer cannot name it to remove it. Edit composer.json.';
    const GLOBAL = 'This view does not edit the global config.json.';
    const SOURCES: readonly RepositorySource[] = [
      {
        hasCredential: true,
        id: 'acme',
        key: `${APP.uri}#0`,
        options: 'only acme/*',
        place: 'repo.acme.test',
        project: IN_APP,
        queried: true,
        scope: 'project',
        type: 'composer',
      },
      {
        hasCredential: false,
        key: `${APP.uri}#1`,
        place: 'github.com',
        project: IN_APP,
        queried: false,
        reason: 'Not queried: vcs repositories cannot be queried without Composer.',
        removeBlockedReason: NO_ID,
        scope: 'project',
        type: 'vcs',
      },
      {
        hasCredential: false,
        key: 'global#0',
        queried: true,
        removeBlockedReason: GLOBAL,
        scope: 'global',
        type: 'composer',
      },
      {
        enabled: true,
        hasCredential: false,
        key: 'packagist',
        queried: true,
        scope: 'default',
        type: 'composer',
      },
    ];
    const SECRET = 'PLANTED-form-S3CR3T-3e8a';
    const TRUST = 'Workspace trust is required to install, update or remove packages.';

    function openSources(overrides: Partial<PackageManagerState> = {}): Harness {
      const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
      harness.app.handleMessage({
        state: state({ sources: SOURCES, ...overrides }),
        type: 'state',
      });
      return harness;
    }

    const field = (
      harness: Harness,
      name: 'address' | 'id' | 'project' | 'type',
    ): HTMLInputElement =>
      harness.document.querySelector(`[data-key="source-add-${name}"]`) as HTMLInputElement;
    const submit = (harness: Harness): HTMLButtonElement =>
      harness.document.querySelector('[data-key="source-add-submit"]') as HTMLButtonElement;
    /** What the form says Add is waiting for, in the form: the button has no tooltip for it. */
    const waiting = (harness: Harness): string =>
      harness.document.querySelector('[data-key="source-add-reason"]')?.textContent ?? '';

    /** An event of the page the element is in, which is what jsdom's listeners are given. */
    const happen = (target: HTMLElement, name: string): void => {
      const { Event } = target.ownerDocument.defaultView as Window & typeof globalThis;

      target.dispatchEvent(new Event(name, { bubbles: true }));
    };

    function type(input: HTMLInputElement, value: string): void {
      input.value = value;
      happen(input, 'input');
    }

    function fill(harness: Harness, id: string, address: string, project?: string): void {
      type(field(harness, 'id'), id);
      type(field(harness, 'address'), address);

      if (project !== undefined) {
        const select = field(harness, 'project');
        select.value = project;
        happen(select, 'change');
      }
    }

    it('lists each repository with its type, where it is declared and whether a credential is set', () => {
      const harness = openSources();

      assert.deepEqual(texts(harness, '.source .source-name'), [
        'acme',
        'vcs repository',
        'composer repository',
        'Packagist',
      ]);
      assert.deepEqual(texts(harness, '.source .source-location'), [
        'composer · repo.acme.test',
        'vcs · github.com',
        'composer',
        'composer (the public repository)',
      ]);
      assert.deepEqual(texts(harness, '.source .source-origin'), [
        'Declared in acme/app · only acme/* · a credential is set for its host',
        `Declared in acme/app · Not queried: vcs repositories cannot be queried without Composer. · ${NO_ID}`,
        `Declared in your global config.json · ${GLOBAL}`,
        'Used unless a project switches it off, and for Browse',
      ]);
    });

    it('says in a word whether Packagist is on, with a dot for Packagist alone', () => {
      const on = openSources();
      const off = openSources({
        sources: [
          ...SOURCES.slice(0, 3),
          {
            enabled: false,
            hasCredential: false,
            key: 'packagist',
            queried: true,
            reason: 'Switched off in acme/app.',
            scope: 'default',
            type: 'composer',
          },
        ],
      });

      assert.equal(on.document.querySelectorAll('.source-status').length, 1);
      assert.deepEqual(texts(on, '.source-state'), ['Enabled']);
      assert.deepEqual(texts(off, '.source-state'), ['Disabled']);
      assert.equal(
        on.document.querySelector('.source.enabled .source-name')?.textContent,
        'Packagist',
      );
      assert.equal(
        off.document.querySelector('.source.disabled .source-name')?.textContent,
        'Packagist',
      );
      assert.match(texts(off, '.source-origin').at(-1) ?? '', /Switched off in acme\/app\./u);
    });

    it('hides the toolbar, the vulnerability banner and the lookup notice', () => {
      const harness = openSources({ lookupInProgress: true });

      assert.equal(harness.document.querySelector<HTMLElement>('.toolbar')?.hidden, true);
      assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
      assert.doesNotMatch(texts(harness, '.notice').join('\n'), /Checking Packagist/u);
    });

    it('says so when no composer.json was found, and still lists Packagist', () => {
      const harness = openSources({ projects: [], sources: [SOURCES[3] as RepositorySource] });

      assert.deepEqual(texts(harness, '.source .source-name'), ['Packagist']);
    });

    it('opens the global files by name, and asks the host to choose where Packagist is used', () => {
      const harness = openSources();

      click(harness, '[data-key="open-global-config"]');
      click(harness, '[data-key="open-global-auth"]');
      click(harness, '[data-key="source-packagist"]');

      assert.deepEqual(harness.posted, [
        { file: 'config', type: 'openUserFile' },
        { file: 'auth', type: 'openUserFile' },
        { type: 'choosePackagist' },
      ]);
    });

    describe('the note about what Open shows', () => {
      const AUTH_LINE =
        'auth.json holds your credentials for private repositories, and opening it shows them.';
      const noteButton = (harness: Harness): HTMLButtonElement | null =>
        harness.document.querySelector('[data-key="source-files-note"]');

      it('names Open global auth.json in a few words and points it at the note, which has a line for auth.json', () => {
        const harness = openSources();
        const auth = harness.document.querySelector<HTMLButtonElement>(
          '[data-key="open-global-auth"]',
        );
        const panel = harness.document.getElementById(auth?.getAttribute('aria-describedby') ?? '');

        assert.equal(auth?.textContent, 'Open global auth.json');
        assert.equal(auth?.getAttribute('aria-label'), 'Open global auth.json');
        assert.equal(auth?.hasAttribute('title'), false);
        assert.ok(panel, 'the button points at something that exists');
        assert.deepEqual(
          [...panel.querySelectorAll('p')].map((line) => line.textContent),
          [CREDENTIAL_FILE_WARNING, AUTH_LINE],
        );
        assert.equal(noteButton(harness)?.getAttribute('aria-controls'), panel.id);
      });

      it('sits beside the heading, opens on a click, stays open through a state post and is forgotten with the tab', () => {
        const harness = openSources();
        const panel = (): HTMLElement =>
          harness.document.getElementById('disclosure-source-files-note') as HTMLElement;

        assert.equal(
          noteButton(harness)?.nextElementSibling,
          harness.document.querySelector('[data-key="source-add"]'),
        );
        assert.equal(
          noteButton(harness)?.getAttribute('aria-label'),
          'Why Open can show credentials',
        );
        assert.equal(panel().hidden, true);

        noteButton(harness)?.click();
        assert.equal(panel().hidden, false);
        harness.app.handleMessage({ state: state({ sources: SOURCES }), type: 'state' });
        assert.equal(panel().hidden, false);

        click(harness, '[data-key="tab:installed"]');
        click(harness, '[data-key="tab:sources"]');
        assert.equal(panel().hidden, true);
      });

      it('closes with Escape and puts the focus back on its icon', () => {
        const harness = openSources();
        noteButton(harness)?.click();
        const view = harness.document.defaultView as Window & typeof globalThis;
        const panel = (): HTMLElement =>
          harness.document.getElementById('disclosure-source-files-note') as HTMLElement;

        panel().dispatchEvent(
          new view.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }),
        );

        assert.equal(panel().hidden, true);
        assert.equal(harness.document.activeElement, noteButton(harness));
      });

      it("names a repository's Open for its composer.json, which holds no credential, and does not point it at the note", () => {
        const harness = openSources();
        const open = harness.document.querySelector(
          '[data-key="source-open:' + APP.uri + '#1"]',
        ) as HTMLButtonElement;

        assert.equal(open.getAttribute('aria-label'), "Open acme/app's composer.json");
        assert.equal(open.hasAttribute('aria-describedby'), false);
        assert.equal(open.hasAttribute('title'), false);
      });
    });

    it('disables choosing where Packagist is used, with the reason, when nothing can change', () => {
      const harness = openSources({ trusted: false });
      const choose = harness.document.querySelector<HTMLButtonElement>(
        '[data-key="source-packagist"]',
      );

      assert.equal(choose?.disabled, true);
      assert.equal(choose?.title, TRUST);
    });

    describe('Remove and Open', () => {
      it('removes a repository the host said can be removed, from the project that declares it', () => {
        const harness = openSources();
        const remove = harness.document.querySelector<HTMLButtonElement>(
          '[data-key="source-remove:' + APP.uri + '#0"]',
        );

        assert.equal(remove?.textContent, 'Remove');
        assert.equal(remove?.disabled, false);
        assert.match(remove?.getAttribute('aria-label') ?? '', /Remove acme from acme\/app/u);
        assert.equal(remove?.title, '');
        remove?.click();

        assert.deepEqual(harness.posted, [
          { id: 'acme', projectUri: APP.uri, type: 'removeSource' },
        ]);
      });

      it('offers Open instead, and says why, for a repository that cannot be removed', () => {
        const harness = openSources();
        const rows = [...harness.document.querySelectorAll('.source')];
        const buttonsOf = (row: Element | undefined): string[] =>
          [...(row?.querySelectorAll('.source-actions button') ?? [])].map(
            (found) => found.textContent ?? '',
          );

        assert.deepEqual(buttonsOf(rows[0]), ['Remove']);
        assert.deepEqual(buttonsOf(rows[1]), ['Open']);
        assert.match(rows[1]?.textContent ?? '', /declared without an id/u);
        assert.deepEqual(buttonsOf(rows[2]), []);
        assert.deepEqual(buttonsOf(rows[3]), ['Choose projects…']);

        (rows[1]?.querySelector('.source-actions button') as HTMLElement).click();
        assert.deepEqual(harness.posted, [{ type: 'openFile', uri: APP.uri }]);
      });

      it('disables Remove, with the reason in the list and on the button, when nothing can be changed', () => {
        // A change that is running is the progress notice, and the button says nothing more.
        const cases: [Partial<PackageManagerState>, string, string][] = [
          [{ trusted: false }, TRUST, TRUST],
          [
            { changesBlockedReason: 'Composer 2 was not found.' },
            'Composer 2 was not found.',
            'Composer 2 was not found.',
          ],
          [{ operation: 'Updating acme/one' }, '', 'Updating acme/one...'],
        ];

        for (const [overrides, title, listed] of cases) {
          const harness = openSources(overrides);
          const remove = harness.document.querySelector<HTMLButtonElement>(
            '[data-key^="source-remove:"]',
          );

          assert.equal(remove?.disabled, true, listed);
          assert.equal(remove?.title, title);
          assert.ok(texts(harness, '.notice').join('\n').includes(listed), listed);
          remove?.click();
          assert.deepEqual(harness.posted, [], listed);
        }
      });
    });

    describe('Add', () => {
      const BLOCKED_REASON = 'Composer 2 was not found.';

      it('has an Add control that opens a small form for an id, an address and a project', () => {
        const harness = openSources();

        assert.equal(harness.document.querySelector('.source-form'), null);
        click(harness, '[data-key="source-add"]');

        assert.notEqual(harness.document.querySelector('.source-form'), null);
        assert.equal(field(harness, 'id').tagName, 'INPUT');
        assert.equal(field(harness, 'address').tagName, 'INPUT');
        assert.equal(field(harness, 'project').tagName, 'SELECT');
        assert.equal(harness.document.activeElement, field(harness, 'id'));
        assert.deepEqual(
          [...field(harness, 'project').querySelectorAll('option')].map((option) => option.text),
          ['Choose a project', 'acme/app', 'acme/library'],
        );
      });

      it('says that credentials belong in auth.json, and where the repository will be searched', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');

        const note = texts(harness, '.source-form-note').join('\n');

        assert.match(note, /Credentials belong in auth\.json, not in the address/u);
        assert.match(note, /user name or password is refused/u);
        assert.match(note, /searched before the repositories the project already declares/u);
      });

      it('keeps Add disabled, saying what is missing, until there is an id, an address and a project', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');

        assert.equal(submit(harness).disabled, true);
        assert.match(waiting(harness), /Choose a project/u);

        fill(harness, '', 'https://repo.acme.test/', APP.uri);
        assert.equal(submit(harness).disabled, true);
        assert.match(
          waiting(harness),
          /Enter an id of letters, digits, dots, hyphens and underscores, at most 64, and not only digits/u,
        );

        for (const id of ['a b', '--unset', '0', 'a/b', 'x'.repeat(65)]) {
          fill(harness, id, 'https://repo.acme.test/');
          assert.equal(submit(harness).disabled, true, id);
        }

        fill(harness, 'acme-private', '   ');
        assert.equal(submit(harness).disabled, true);
        assert.match(waiting(harness), /Enter the repository address/u);

        fill(harness, 'acme-private', 'https://repo.acme.test/');
        assert.equal(submit(harness).disabled, false);
        assert.equal(waiting(harness), '');
        assert.equal(
          harness.document.querySelector('[data-key="source-add-reason"]')?.hasAttribute('hidden'),
          true,
        );
        assert.equal(submit(harness).title, '', 'Add has no tooltip: the reason is in the form');
      });

      it('sends the project, the id and the address as typed, then closes and empties the form', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, ' acme-private ', ' https://repo.acme.test/packages ', LIBRARY.uri);

        submit(harness).click();

        assert.deepEqual(harness.posted, [
          {
            address: 'https://repo.acme.test/packages',
            id: 'acme-private',
            projectUri: LIBRARY.uri,
            type: 'addSource',
          },
        ]);
        assert.equal(harness.document.querySelector('.source-form'), null);
        assert.equal(harness.document.activeElement?.getAttribute('data-key'), 'source-add');

        click(harness, '[data-key="source-add"]');
        assert.equal(field(harness, 'id').value, '');
        assert.equal(field(harness, 'address').value, '');
        assert.equal(field(harness, 'project').value, '');
      });

      it('adds a git repository or a local folder when the type says so, and words the form for it', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        const choose = (type: string): void => {
          field(harness, 'type').value = type;
          happen(field(harness, 'type'), 'change');
        };

        assert.deepEqual(
          [...field(harness, 'type').querySelectorAll('option')].map((option) => option.value),
          ['composer', 'vcs', 'path'],
        );
        assert.equal(field(harness, 'type').value, 'composer');

        choose('vcs');
        fill(harness, 'fork', 'git@github.com:acme/x.git', APP.uri);
        assert.match(texts(harness, '.source-form-note').join(' '), /git@host:owner\/repo\.git/u);
        submit(harness).click();

        click(harness, '[data-key="source-add"]');
        assert.equal(field(harness, 'type').value, 'composer', 'the form starts again as composer');
        choose('path');
        assert.equal(field(harness, 'address').getAttribute('aria-label'), 'Repository folder');
        assert.equal(texts(harness, '.source-field span').includes('Folder'), true);
        fill(harness, 'local', '   ', APP.uri);
        assert.match(waiting(harness), /Enter the repository folder/u);
        fill(harness, 'local', '../packages/*', APP.uri);
        submit(harness).click();

        assert.deepEqual(harness.posted, [
          {
            address: 'git@github.com:acme/x.git',
            id: 'fork',
            projectUri: APP.uri,
            repositoryType: 'vcs',
            type: 'addSource',
          },
          {
            address: '../packages/*',
            id: 'local',
            projectUri: APP.uri,
            repositoryType: 'path',
            type: 'addSource',
          },
        ]);
      });

      it('preselects the project when there is only one', () => {
        const harness = openSources({ projects: [APP] });
        click(harness, '[data-key="source-add"]');

        assert.equal(field(harness, 'project').value, APP.uri);
        assert.deepEqual(
          [...field(harness, 'project').querySelectorAll('option')].map((option) => option.text),
          ['acme/app'],
        );

        fill(harness, 'acme', 'https://repo.acme.test/');
        assert.equal(submit(harness).disabled, false);
      });

      it('does not send anything when cancelled, and forgets what was typed', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', `https://repo.acme.test/?key=${SECRET}`, APP.uri);

        click(harness, '[data-key="source-add-cancel"]');

        assert.deepEqual(harness.posted, []);
        assert.equal(harness.document.querySelector('.source-form'), null);

        click(harness, '[data-key="source-add"]');
        assert.equal(field(harness, 'address').value, '');
      });

      it('keeps what was typed, and the focus, when the host sends a new state', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', 'https://repo.acme.test/', APP.uri);
        field(harness, 'address').focus();

        harness.app.handleMessage({
          state: state({ lookupInProgress: true, sources: SOURCES }),
          type: 'state',
        });
        harness.app.handleMessage({
          state: state({ sources: [...SOURCES].reverse() }),
          type: 'state',
        });

        assert.equal(field(harness, 'id').value, 'acme');
        assert.equal(field(harness, 'address').value, 'https://repo.acme.test/');
        assert.equal(field(harness, 'project').value, APP.uri);
        assert.equal(harness.document.activeElement, field(harness, 'address'));
      });

      it('keeps the chosen project when the list of projects is sent again, and drops it when it is gone', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', 'https://repo.acme.test/', LIBRARY.uri);

        harness.app.handleMessage({ state: state({ sources: SOURCES }), type: 'state' });
        assert.equal(field(harness, 'project').value, LIBRARY.uri);

        harness.app.handleMessage({
          state: state({ projects: [APP], sources: SOURCES }),
          type: 'state',
        });
        assert.equal(field(harness, 'project').value, APP.uri);
      });

      it('never keeps what was typed in the state the webview saves, nor shows it as text', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', `https://deploy:${SECRET}@repo.acme.test/`, APP.uri);
        click(harness, '[data-key="tab:installed"]');
        click(harness, '[data-key="tab:sources"]');
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', `https://deploy:${SECRET}@repo.acme.test/`, APP.uri);
        submit(harness).click();

        assert.equal(JSON.stringify(harness.saved).includes(SECRET), false);
        assert.equal((harness.document.body.textContent ?? '').includes(SECRET), false);
        assert.equal(harness.document.body.innerHTML.includes(SECRET), false);
      });

      it('closes the form, and forgets what was typed, when the tab is left', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', `https://repo.acme.test/?key=${SECRET}`, APP.uri);

        click(harness, '[data-key="tab:installed"]');
        click(harness, '[data-key="tab:sources"]');

        assert.equal(harness.document.querySelector('.source-form'), null);
        click(harness, '[data-key="source-add"]');
        assert.equal(field(harness, 'address').value, '');
      });

      it('disables the control, with the reason in the list and on the button, when nothing can be changed', () => {
        const cases: [Partial<PackageManagerState>, string, string][] = [
          [{ trusted: false }, TRUST, TRUST],
          [{ changesBlockedReason: BLOCKED_REASON }, BLOCKED_REASON, BLOCKED_REASON],
          [{ operation: 'Updating acme/one' }, '', 'Updating acme/one...'],
        ];

        for (const [overrides, title, listed] of cases) {
          const harness = openSources(overrides);
          const add = harness.document.querySelector<HTMLButtonElement>('[data-key="source-add"]');

          assert.equal(add?.disabled, true, listed);
          assert.equal(add?.title, title);
          assert.ok(texts(harness, '.notice').join('\n').includes(listed), listed);
        }
      });

      it('disables the form that is open when the workspace stops being trusted, and says why', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', 'https://repo.acme.test/', APP.uri);
        assert.equal(submit(harness).disabled, false);

        harness.app.handleMessage({
          state: state({ sources: SOURCES, trusted: false }),
          type: 'state',
        });

        assert.equal(submit(harness).disabled, true);
        assert.equal(waiting(harness), TRUST);
        assert.equal(field(harness, 'id').disabled, true);
        assert.equal(field(harness, 'id').value, 'acme');
        submit(harness).click();
        assert.deepEqual(harness.posted, []);
      });

      it('says there is nothing to add to when no composer.json was found', () => {
        const harness = openSources({ projects: [] });
        const add = harness.document.querySelector<HTMLButtonElement>('[data-key="source-add"]');

        assert.equal(add?.disabled, true);
        assert.equal(add?.title, 'No composer.json was found in this workspace.');
        assert.ok(
          texts(harness, '.notice').includes('No composer.json was found in this workspace.'),
          'said in the list too',
        );
      });

      it('submits with the Enter key, as a form does, without leaving the page', () => {
        const harness = openSources();
        click(harness, '[data-key="source-add"]');
        fill(harness, 'acme', 'https://repo.acme.test/', APP.uri);

        const form = harness.document.querySelector('form') as HTMLFormElement;
        const event = new (harness.document.defaultView as Window & typeof globalThis).Event(
          'submit',
          { bubbles: true, cancelable: true },
        );
        form.dispatchEvent(event);

        assert.equal(event.defaultPrevented, true);
        assert.equal(harness.posted.length, 1);
      });
    });
  });

  describe('changes', () => {
    const TRUST = 'Workspace trust is required to install, update or remove packages.';
    const NO_COMPOSER =
      'Composer was not found on the PATH. Install Composer 2, or set topMarksComposerPackageManager.composerPath.';
    const TWICE =
      'acme/twice is declared in both require and require-dev, so a change cannot tell which to use.';
    const MAJOR_NOTE = 'Needs a new constraint: 2.0.0 is outside ^1.0.';
    const entry = (
      projectName: string,
      projectUri: string,
      overrides: Partial<InstalledPackage['installs'][number]> = {},
    ): InstalledPackage['installs'][number] => ({
      baseline: '1.0.0',
      constraint: '^1.0',
      kind: 'runtime',
      local: false,
      locked: '1.0.0',
      projectName,
      projectUri,
      vulnerabilities: [],
      ...overrides,
    });

    const LOCK: InstalledPackage = {
      id: 'acme/lock',
      installs: [
        entry('acme/app', APP.uri, { updateRoute: 'lock', updateVersion: '1.4.0' }),
        entry('acme/library', LIBRARY.uri, { updateRoute: 'lock', updateVersion: '1.4.0' }),
      ],
      lookup: 'found',
      updateVersion: '1.4.0',
    };
    const MAJOR: InstalledPackage = {
      id: 'acme/major',
      installs: [
        entry('acme/app', APP.uri, {
          updateNote: MAJOR_NOTE,
          updateRoute: 'constraint',
          updateVersion: '2.0.0',
        }),
      ],
      lookup: 'found',
      updateVersion: '2.0.0',
    };
    const BLOCKED: InstalledPackage = {
      id: 'acme/twice',
      installs: [
        entry('acme/app', APP.uri, {
          changeBlockedReason: TWICE,
          updateRoute: 'lock',
          updateVersion: '1.4.0',
        }),
      ],
      lookup: 'found',
      updateVersion: '1.4.0',
    };

    function open(
      tab: PersistedUiState['tab'],
      packages: InstalledPackage[],
      overrides: Partial<PackageManagerState> = {},
      persisted: Partial<PersistedUiState> = {},
    ): Harness {
      const harness = mount({ projectFilter: '', query: '', tab, ...persisted });
      harness.app.handleMessage({ state: state({ packages, ...overrides }), type: 'state' });
      return harness;
    }

    const button = (harness: Harness, key: string): HTMLButtonElement =>
      harness.document.querySelector(`[data-key="${key}"]`) as HTMLButtonElement;

    describe('Update and Update all', () => {
      it('updates one package in the projects it would move in', () => {
        const harness = open('updates', [LOCK]);

        click(harness, '[data-key="update:acme/lock"]');

        assert.deepEqual(harness.posted, [
          {
            ids: ['acme/lock'],
            lockOnly: false,
            projectUris: [APP.uri, LIBRARY.uri],
            type: 'updatePackages',
          },
        ]);
      });

      it('asks Update all for a lock-only update of every listed package', () => {
        const harness = open('updates', [LOCK, MAJOR]);

        click(harness, '[data-key="update-all"]');

        assert.deepEqual(harness.posted, [
          {
            ids: ['acme/lock', 'acme/major'],
            lockOnly: true,
            projectUris: [APP.uri, LIBRARY.uri],
            type: 'updatePackages',
          },
        ]);
      });

      it('offers a tick box only where Update all would move the package, and sends the chosen ones', () => {
        const harness = open('updates', [LOCK, MAJOR]);

        assert.equal(harness.document.querySelector('[data-key="select:acme/major"]'), null);
        click(harness, '[data-key="select:acme/lock"]');
        click(harness, '[data-key="update-selected"]');

        assert.deepEqual(harness.posted.at(-1), {
          ids: ['acme/lock'],
          lockOnly: true,
          projectUris: [APP.uri, LIBRARY.uri],
          type: 'updatePackages',
        });
      });

      it('marks a held package, leaves it out of Update all, and disables its Update with the reason', () => {
        const held: InstalledPackage = {
          ...LOCK,
          installs: LOCK.installs.map((install) => ({ ...install, held: 'here' as const })),
        };
        const harness = open('updates', [held, MAJOR]);

        assert.equal(harness.document.querySelector('[data-key="select:acme/lock"]'), null);
        assert.equal(button(harness, 'update:acme/lock').disabled, true);
        assert.match(harness.document.body.textContent ?? '', /Held: Update all, Update selected/u);
        // What is left needs a new constraint, which Update all never writes: nothing to move.
        assert.equal(button(harness, 'update-all').disabled, true);
      });

      it('scopes both to the chosen project', () => {
        const harness = open('updates', [LOCK, MAJOR], {}, { projectFilter: LIBRARY.uri });

        click(harness, '[data-key="update-all"]');
        click(harness, '[data-key="update:acme/lock"]');

        assert.deepEqual(harness.posted, [
          {
            ids: ['acme/lock'],
            lockOnly: true,
            projectUris: [LIBRARY.uri],
            type: 'updatePackages',
          },
          {
            ids: ['acme/lock'],
            lockOnly: false,
            projectUris: [LIBRARY.uri],
            type: 'updatePackages',
          },
        ]);
      });

      it('updates a package with a new major on its own, from its own Update', () => {
        const harness = open('updates', [MAJOR]);

        click(harness, '[data-key="update:acme/major"]');

        assert.deepEqual(harness.posted.at(-1), {
          ids: ['acme/major'],
          lockOnly: false,
          projectUris: [APP.uri],
          type: 'updatePackages',
        });
        assert.equal(button(harness, 'update:acme/major').disabled, false);
      });

      describe('the note about what Update all leaves', () => {
        const note = (harness: Harness): HTMLButtonElement => button(harness, 'update-all-note');
        const panel = (harness: Harness): HTMLElement =>
          harness.document.getElementById('disclosure-update-all-note') as HTMLElement;
        const escape = (harness: Harness, target: Element): void => {
          const view = harness.document.defaultView as Window & typeof globalThis;

          target.dispatchEvent(
            new view.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }),
          );
        };

        it('is a warning icon beside the button, with a name, that opens the message on a click', () => {
          const harness = open('updates', [LOCK, MAJOR]);
          const all = button(harness, 'update-all');

          assert.equal(all.disabled, false);
          assert.equal(all.nextElementSibling, null);
          assert.equal(note(harness).nextElementSibling, all);
          assert.equal(
            note(harness).getAttribute('aria-label'),
            'Why Update all leaves some updates',
          );
          assert.equal(note(harness).getAttribute('aria-expanded'), 'false');
          assert.equal(note(harness).getAttribute('aria-controls'), panel(harness).id);
          assert.ok(note(harness).querySelector('.codicon-warning'));
          // It is a warning, so the icon and the message it opens are drawn as one.
          assert.ok(note(harness).classList.contains('warning'));
          assert.ok(panel(harness).classList.contains('warning'));
          assert.equal(panel(harness).hidden, true);

          note(harness).click();

          assert.equal(note(harness).getAttribute('aria-expanded'), 'true');
          assert.equal(panel(harness).hidden, false);
          assert.match(
            panel(harness).textContent ?? '',
            /1 update needs a new constraint, so Update all leaves it/u,
          );
        });

        it('stays open through a state post, and closes with Escape, which returns to the icon', () => {
          const harness = open('updates', [LOCK, MAJOR]);

          note(harness).click();
          harness.app.handleMessage({ state: state({ packages: [LOCK, MAJOR] }), type: 'state' });
          assert.equal(panel(harness).hidden, false);

          escape(harness, panel(harness));

          assert.equal(panel(harness).hidden, true);
          assert.equal(note(harness).getAttribute('aria-expanded'), 'false');
          assert.equal(harness.document.activeElement, note(harness));
        });

        it('ignores Escape when it is already closed, so it can still close something else', () => {
          const harness = open('updates', [LOCK, MAJOR]);
          const view = harness.document.defaultView as Window & typeof globalThis;
          const event = new view.KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Escape',
          });

          note(harness).dispatchEvent(event);

          assert.equal(event.defaultPrevented, false);
        });

        it('is forgotten when the user goes to another tab', () => {
          const harness = open('updates', [LOCK, MAJOR]);

          note(harness).click();
          click(harness, '[data-key="tab:installed"]');
          click(harness, '[data-key="tab:updates"]');

          assert.equal(panel(harness).hidden, true);
        });

        it('has no note when every update can be made by Update all', () => {
          const harness = open('updates', [LOCK]);

          assert.equal(harness.document.querySelector('[data-key="update-all-note"]'), null);
        });

        it('says why Update all is disabled when every update needs a new constraint, and does nothing', () => {
          const harness = open('updates', [MAJOR]);
          const all = button(harness, 'update-all');

          assert.equal(all.disabled, true);
          assert.equal(
            note(harness).getAttribute('aria-label'),
            'Why Update all has nothing to move',
          );
          note(harness).click();
          assert.match(
            panel(harness).textContent ?? '',
            /Update all moves only the lock.*Update them one at a time/u,
          );
          all.click();
          assert.deepEqual(harness.posted, []);
        });
      });

      it('is disabled in an untrusted workspace, with the reason on each button and in the view', () => {
        const harness = open('updates', [LOCK, MAJOR], { trusted: false });
        const buttons = [
          ...harness.document.querySelectorAll<HTMLButtonElement>(
            '[data-key^="update:"], [data-key="update-all"]',
          ),
        ];

        assert.equal(buttons.length, 3);

        for (const each of buttons) {
          assert.equal(each.disabled, true, each.dataset.key);
          assert.equal(each.title, TRUST, each.dataset.key);
          each.click();
        }

        assert.match(texts(harness, '.notice').join('\n'), new RegExp(TRUST, 'u'));
        assert.deepEqual(harness.posted, []);
      });

      it('is disabled while a change runs, and the notice says which', () => {
        const harness = open('updates', [LOCK], { operation: 'Updating acme/lock' });

        assert.equal(button(harness, 'update:acme/lock').disabled, true);
        assert.equal(button(harness, 'update-all').disabled, true);
        // The progress notice is the reason; a tooltip saying "wait" would be hover-only.
        assert.equal(button(harness, 'update:acme/lock').title, '');
        assert.equal(button(harness, 'update-all').title, '');
        assert.deepEqual(texts(harness, '.notice.progress'), ['Updating acme/lock...']);
      });

      it("is disabled, with Composer's reason, when Composer cannot be used", () => {
        const harness = open('updates', [LOCK], { changesBlockedReason: NO_COMPOSER });

        assert.equal(button(harness, 'update:acme/lock').disabled, true);
        assert.equal(button(harness, 'update:acme/lock').title, NO_COMPOSER);
        assert.equal(button(harness, 'update-all').title, NO_COMPOSER);
        assert.match(texts(harness, '.notice.warning').join('\n'), /Changes are unavailable\./u);
        assert.match(texts(harness, '.notice.warning').join('\n'), new RegExp(NO_COMPOSER, 'u'));
      });

      it('keeps everything else working while changes are unavailable', () => {
        const harness = open('installed', [LOCK], { changesBlockedReason: NO_COMPOSER });

        assert.deepEqual(texts(harness, '.package-name'), ['acme/lock']);
      });

      it('disables the Update of a package that cannot be changed, and shows why on its row', () => {
        const harness = open('updates', [BLOCKED]);
        const update = button(harness, 'update:acme/twice');

        assert.equal(update.disabled, true);
        assert.equal(update.title, TWICE);
        assert.equal(texts(harness, '.row-note')[0], TWICE);
      });

      it('still updates a package in the projects it can be changed in', () => {
        const partly: InstalledPackage = {
          ...LOCK,
          installs: [
            entry('acme/app', APP.uri, {
              changeBlockedReason: TWICE,
              updateRoute: 'lock',
              updateVersion: '1.4.0',
            }),
            LOCK.installs[1] as InstalledPackage['installs'][number],
          ],
        };
        const harness = open('updates', [partly]);

        assert.equal(button(harness, 'update:acme/lock').disabled, false);
      });

      it('offers Update on the Vulnerable tab for a version that moves off the affected one', () => {
        const vulnerable: InstalledPackage = {
          ...LOCK,
          highestSeverity: 'high',
          installs: [
            entry('acme/app', APP.uri, {
              updateRoute: 'lock',
              updateVersion: '1.4.0',
              vulnerabilities: [{ id: 'PKSA-1', severity: 'high', title: 'Bad' }],
            }),
          ],
        };
        const harness = open('vulnerable', [vulnerable]);

        click(harness, '[data-key="update:acme/lock"]');

        assert.deepEqual(harness.posted.at(-1), {
          ids: ['acme/lock'],
          lockOnly: false,
          projectUris: [APP.uri],
          type: 'updatePackages',
        });
      });
    });

    describe('Consolidate', () => {
      const AHEAD_REASON =
        'It is locked at 1.9.0, which ~1.8.0 does not allow, so consolidating would downgrade it.';
      const LEFT_OUT_REASON =
        '^1.0 || ^2.0 in acme/library cannot be compared or written, because only exact, caret, tilde and wildcard constraints can.';
      const DRIFT: InstalledPackage = {
        consolidation: { constraint: '^1.6', kind: 'needed' },
        id: 'acme/drift',
        installs: [
          entry('acme/app', APP.uri, {
            consolidation: { constraint: '^1.6', kind: 'move' },
            constraint: '^1.2',
          }),
          entry('acme/library', LIBRARY.uri, { constraint: '^1.6' }),
        ],
        lookup: 'found',
      };
      const OTHER: InstalledPackage = {
        consolidation: { constraint: '~2.1', kind: 'needed' },
        id: 'acme/other',
        installs: [
          entry('acme/app', APP.uri, { constraint: '~2.1' }),
          entry('acme/library', LIBRARY.uri, {
            consolidation: { constraint: '~2.1', kind: 'move' },
            constraint: '^2.0',
          }),
        ],
        lookup: 'found',
      };
      const AHEAD: InstalledPackage = {
        consolidation: { constraint: '~1.8.0', kind: 'needed' },
        id: 'acme/ahead',
        installs: [
          entry('acme/app', APP.uri, {
            baseline: '1.9.0',
            consolidation: { kind: 'hold', reason: AHEAD_REASON },
            constraint: '^1.2',
            locked: '1.9.0',
          }),
          entry('acme/library', LIBRARY.uri, { constraint: '~1.8.0' }),
        ],
        lookup: 'found',
      };
      const LEFT_OUT: InstalledPackage = {
        consolidation: { kind: 'unavailable', reason: LEFT_OUT_REASON },
        id: 'acme/odd',
        installs: [
          entry('acme/app', APP.uri, { constraint: '^1.6' }),
          entry('acme/library', LIBRARY.uri, { constraint: '^1.0 || ^2.0' }),
        ],
        lookup: 'found',
      };
      const AGREED: InstalledPackage = {
        id: 'acme/agreed',
        installs: [entry('acme/app', APP.uri), entry('acme/library', LIBRARY.uri)],
        lookup: 'found',
      };

      const open = (
        packages: InstalledPackage[],
        overrides: Partial<PackageManagerState> = {},
        persisted: Partial<PersistedUiState> = {},
      ): Harness => {
        const harness = mount({ projectFilter: '', query: '', tab: 'consolidate', ...persisted });
        harness.app.handleMessage({ state: state({ packages, ...overrides }), type: 'state' });
        return harness;
      };
      const key = (harness: Harness, name: string): HTMLButtonElement =>
        harness.document.querySelector(`[data-key="${name}"]`) as HTMLButtonElement;

      it('lists the packages declared with different constraints, and what each would move to', () => {
        const harness = open([AGREED, DRIFT, LEFT_OUT]);

        assert.deepEqual(texts(harness, '.package-name'), ['acme/drift']);
        assert.deepEqual(texts(harness, '.version.current'), ['2 versions']);
        assert.equal(
          harness.document.querySelector('.version.current')?.getAttribute('title'),
          '^1.2, ^1.6',
        );
        assert.deepEqual(texts(harness, '.version.target'), ['^1.6']);
        assert.equal(texts(harness, '.list-heading span')[0], '1 package');
      });

      it('counts them on the tab, and has no count when there are none', () => {
        const withDrift = open([AGREED, DRIFT, OTHER, LEFT_OUT]);
        const without = open([AGREED]);

        const label = (harness: Harness): string | undefined =>
          texts(harness, '.tab').find((text) => text.startsWith('Consolidate'));

        assert.equal(label(withDrift), 'Consolidate2');
        assert.equal(label(without), 'Consolidate');
      });

      it('consolidates one package in the projects that would move', () => {
        const harness = open([DRIFT]);

        click(harness, '[data-key="consolidate-package:acme/drift"]');

        assert.deepEqual(harness.posted, [
          { ids: ['acme/drift'], projectUris: [APP.uri], type: 'consolidatePackages' },
        ]);
      });

      it('asks Consolidate all for every listed package, in every project that would move', () => {
        const harness = open([DRIFT, OTHER]);

        click(harness, '[data-key="consolidate-all"]');

        assert.deepEqual(harness.posted, [
          {
            ids: ['acme/drift', 'acme/other'],
            projectUris: [APP.uri, LIBRARY.uri],
            type: 'consolidatePackages',
          },
        ]);
      });

      it('lists a package for a chosen project only when that project would move', () => {
        const app = open([DRIFT, OTHER], {}, { projectFilter: APP.uri });
        const library = open([DRIFT, OTHER], {}, { projectFilter: LIBRARY.uri });

        assert.deepEqual(texts(app, '.package-name'), ['acme/drift']);
        assert.deepEqual(texts(library, '.package-name'), ['acme/other']);

        click(app, '[data-key="consolidate-all"]');
        assert.deepEqual(app.posted, [
          { ids: ['acme/drift'], projectUris: [APP.uri], type: 'consolidatePackages' },
        ]);
      });

      it('names a package it left out, with why, and never lists it as a row', () => {
        const harness = open([DRIFT, LEFT_OUT]);

        assert.deepEqual(texts(harness, '.package-name'), ['acme/drift']);
        assert.match(
          texts(harness, '.notice.warning').join('\n'),
          new RegExp(
            `acme/odd: ${LEFT_OUT_REASON.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`,
            'u',
          ),
        );
      });

      it('says what it can and cannot claim when nothing is listed', () => {
        assert.match(
          texts(open([AGREED]), '.notice').join('\n'),
          /No package is declared with different constraints/u,
        );
        assert.match(
          texts(open([LEFT_OUT]), '.notice').join('\n'),
          /No package that could be compared needs consolidating/u,
        );
        assert.match(
          texts(open([AGREED], {}, { query: 'zzz' }), '.notice').join('\n'),
          /No packages match the filter/u,
        );
      });

      it('disables Consolidate for a package every move of which is held, and says why on its row', () => {
        const harness = open([AHEAD]);
        const consolidate = key(harness, 'consolidate-package:acme/ahead');

        assert.equal(consolidate.disabled, true);
        assert.equal(consolidate.title, AHEAD_REASON);
        assert.equal(texts(harness, '.row-note')[0], AHEAD_REASON);
        assert.equal(key(harness, 'consolidate-all').disabled, true);
        assert.match(
          texts(harness, '.notice').join('\n'),
          /Consolidate all has nothing it can move.*reasons are on each row/u,
        );
        consolidate.click();
        assert.deepEqual(harness.posted, []);
      });

      it('disables Consolidate for a package declared in both sections, and says why on its row', () => {
        const twice: InstalledPackage = {
          ...DRIFT,
          installs: [
            entry('acme/app', APP.uri, {
              changeBlockedReason: TWICE,
              consolidation: { constraint: '^1.6', kind: 'move' },
              constraint: '^1.2',
            }),
            entry('acme/library', LIBRARY.uri, { constraint: '^1.6' }),
          ],
        };
        const harness = open([twice]);

        assert.equal(key(harness, 'consolidate-package:acme/drift').disabled, true);
        assert.equal(key(harness, 'consolidate-package:acme/drift').title, TWICE);
        assert.equal(texts(harness, '.row-note')[0], TWICE);
      });

      it('still consolidates a package in the projects that can move when another is held', () => {
        const partly: InstalledPackage = {
          ...DRIFT,
          installs: [
            ...(AHEAD.installs.slice(0, 1) as PackageInstall[]),
            entry('acme/library', LIBRARY.uri, {
              consolidation: { constraint: '^1.6', kind: 'move' },
              constraint: '^1.0',
            }),
          ],
        };
        const harness = open([partly]);

        assert.equal(key(harness, 'consolidate-package:acme/drift').disabled, false);
        click(harness, '[data-key="consolidate-package:acme/drift"]');
        assert.deepEqual(harness.posted.at(-1), {
          ids: ['acme/drift'],
          projectUris: [APP.uri, LIBRARY.uri],
          type: 'consolidatePackages',
        });
      });

      it('is disabled in an untrusted workspace, with the reason on each button and in the view', () => {
        const harness = open([DRIFT], { trusted: false });

        for (const name of ['consolidate-package:acme/drift', 'consolidate-all']) {
          assert.equal(key(harness, name).disabled, true, name);
          assert.equal(key(harness, name).title, TRUST, name);
        }

        assert.match(texts(harness, '.notice').join('\n'), new RegExp(TRUST, 'u'));
      });

      it('is disabled while a change runs, and the notice says which', () => {
        const harness = open([DRIFT], { operation: 'Consolidating acme/drift' });

        assert.equal(key(harness, 'consolidate-package:acme/drift').disabled, true);
        assert.equal(key(harness, 'consolidate-all').disabled, true);
        assert.equal(key(harness, 'consolidate-package:acme/drift').title, '');
        assert.equal(key(harness, 'consolidate-all').title, '');
        assert.deepEqual(texts(harness, '.notice.progress'), ['Consolidating acme/drift...']);
      });

      it("is disabled, with Composer's reason, when Composer cannot be used", () => {
        const harness = open([DRIFT], { changesBlockedReason: NO_COMPOSER });

        assert.equal(key(harness, 'consolidate-package:acme/drift').title, NO_COMPOSER);
        assert.equal(key(harness, 'consolidate-all').title, NO_COMPOSER);
        assert.match(texts(harness, '.notice.warning').join('\n'), new RegExp(NO_COMPOSER, 'u'));
      });

      it('opens the package from its row, without choosing a version for it', () => {
        const harness = open([DRIFT]);

        click(harness, '.row-main');

        assert.deepEqual(harness.posted.at(-1), {
          id: 'acme/drift',
          requestId: 1,
          type: 'loadPackageDetails',
        });
      });
    });

    describe('Install and Uninstall', () => {
      function details(
        packages: InstalledPackage[],
        overrides: Partial<PackageManagerState> = {},
        selected = DETAILS.selected,
      ): Harness {
        const harness = open('installed', packages, overrides);
        click(harness, `[data-key="installed:${packages[0]?.id ?? ''}"]`);
        const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
        assert.ok(request && request.type === 'loadPackageDetails');
        harness.app.handleMessage({
          details: { ...DETAILS, id: packages[0]?.id ?? '', ...(selected ? { selected } : {}) },
          requestId: request.requestId,
          type: 'packageDetails',
        });
        harness.posted.length = 0;
        return harness;
      }

      const TWO: InstalledPackage = {
        id: 'acme/two',
        installs: [entry('acme/app', APP.uri), entry('acme/library', LIBRARY.uri)],
        lookup: 'found',
      };
      const ONE: InstalledPackage = {
        id: 'acme/one',
        installs: [entry('acme/app', APP.uri)],
        lookup: 'found',
      };

      it('installs the chosen version into the selected projects', () => {
        const harness = details([TWO]);

        assert.equal(button(harness, 'details-install').textContent, 'Update 3.12.1');
        click(harness, '[data-key="details-install"]');

        assert.deepEqual(harness.posted, [
          {
            id: 'acme/two',
            projectUris: [APP.uri, LIBRARY.uri],
            type: 'installPackage',
            version: '3.12.1',
          },
        ]);
      });

      describe('when a project is already on the chosen version', () => {
        const onChosen = { baseline: '3.12.1', locked: '3.12.1' };
        const moved: InstalledPackage = {
          ...ONE,
          installs: [entry('acme/app', APP.uri, onChosen)],
        };

        it('disables Update, and says why in the button, once the update has been applied', () => {
          const harness = details([ONE]);

          assert.equal(button(harness, 'details-install').textContent, 'Update 3.12.1');
          assert.equal(button(harness, 'details-install').disabled, false);

          // What the refresh after a successful update sends: the lock now holds the chosen version.
          harness.app.handleMessage({ state: state({ packages: [moved] }), type: 'state' });

          assert.equal(button(harness, 'details-install').textContent, 'Already on 3.12.1');
          assert.equal(button(harness, 'details-install').disabled, true);
          assert.equal(button(harness, 'details-uninstall').disabled, false);
        });

        it('applies only to the selected projects that are not on it', () => {
          const harness = details([
            {
              ...TWO,
              installs: [entry('acme/app', APP.uri, onChosen), entry('acme/library', LIBRARY.uri)],
            },
          ]);

          assert.equal(button(harness, 'details-install').textContent, 'Update 3.12.1');
          click(harness, '[data-key="details-install"]');

          assert.deepEqual(harness.posted, [
            {
              id: 'acme/two',
              projectUris: [LIBRARY.uri],
              type: 'installPackage',
              version: '3.12.1',
            },
          ]);
        });

        it('does not count a project with no lock, because nothing says what is installed there', () => {
          const harness = details([
            {
              ...ONE,
              installs: [
                {
                  constraint: '^1.0',
                  kind: 'runtime',
                  local: false,
                  projectName: 'acme/app',
                  projectUri: APP.uri,
                  vulnerabilities: [],
                },
              ],
            },
          ]);

          assert.equal(button(harness, 'details-install').textContent, 'Update 3.12.1');
          assert.equal(button(harness, 'details-install').disabled, false);
        });
      });

      it('offers a dev dependency behind a disclosure, for the selected projects that do not declare the package', () => {
        const harness = details([ONE]);

        assert.equal(
          harness.document.querySelector('[data-key="details-install-development"]'),
          null,
        );
        assert.equal(
          button(harness, 'details-install-more').getAttribute('aria-expanded'),
          'false',
        );
        // No project that could take it is selected, so there is nothing for the button to open.
        assert.equal(button(harness, 'details-install-more').disabled, true);
        assert.match(
          button(harness, 'details-install-more').title,
          /does not declare the package/u,
        );

        click(harness, `[data-key="project:${LIBRARY.uri}"]`);
        assert.equal(button(harness, 'details-install-more').disabled, false);
        click(harness, '[data-key="details-install-more"]');

        assert.equal(button(harness, 'details-install-more').getAttribute('aria-expanded'), 'true');
        assert.equal(
          button(harness, 'details-install-development').textContent,
          'Install 3.12.1 as a dev dependency',
        );
        assert.equal(button(harness, 'details-install-development').disabled, false);

        click(harness, '[data-key="details-install-development"]');

        assert.deepEqual(harness.posted, [
          {
            id: 'acme/one',
            kind: 'development',
            projectUris: [LIBRARY.uri],
            type: 'installPackage',
            version: '3.12.1',
          },
        ]);
      });

      it('keeps the disclosure open through a state post, and closes it with the details', () => {
        const harness = details([ONE]);

        click(harness, `[data-key="project:${LIBRARY.uri}"]`);
        click(harness, '[data-key="details-install-more"]');
        harness.app.handleMessage({ state: state({ packages: [ONE] }), type: 'state' });

        assert.ok(harness.document.querySelector('[data-key="details-install-development"]'));

        click(harness, '[data-key="details-back"]');
        click(harness, `[data-key="installed:acme/one"]`);

        assert.equal(
          harness.document.querySelector('[data-key="details-install-development"]'),
          null,
        );
      });

      it('uninstalls from the selected projects that declare the package', () => {
        const harness = details([TWO]);

        click(harness, `[data-key="project:${LIBRARY.uri}"]`);
        click(harness, '[data-key="details-uninstall"]');

        assert.deepEqual(harness.posted, [
          { id: 'acme/two', projectUris: [APP.uri], type: 'uninstallPackage' },
        ]);
      });

      it('installs into a project that lacks the package, and uninstalls only where it is declared', () => {
        const harness = details([ONE]);

        click(harness, `[data-key="project:${LIBRARY.uri}"]`);

        assert.equal(button(harness, 'details-install').textContent, 'Install / Update 3.12.1');
        click(harness, '[data-key="details-install"]');
        click(harness, '[data-key="details-uninstall"]');

        assert.deepEqual(harness.posted, [
          {
            id: 'acme/one',
            projectUris: [APP.uri, LIBRARY.uri],
            type: 'installPackage',
            version: '3.12.1',
          },
          { id: 'acme/one', projectUris: [APP.uri], type: 'uninstallPackage' },
        ]);
      });

      it('says why beside both buttons, and on them, when the workspace is untrusted', () => {
        const harness = details([TWO], { trusted: false });

        for (const key of ['details-install', 'details-uninstall']) {
          assert.equal(button(harness, key).disabled, true, key);
          assert.equal(button(harness, key).title, TRUST, key);
          button(harness, key).click();
        }

        assert.equal(texts(harness, '[data-key="read-only-reason"]').join(), TRUST);
        assert.deepEqual(harness.posted, []);
      });

      it('says why, in one place, while a change runs or when Composer cannot be used', () => {
        const busy = details([TWO], { operation: 'Removing acme/two' });
        const missing = details([TWO], { changesBlockedReason: NO_COMPOSER });

        assert.equal(button(busy, 'details-install').disabled, true);
        assert.match(texts(busy, '[data-key="read-only-reason"]').join(), /Removing acme\/two/u);
        assert.equal(button(missing, 'details-uninstall').disabled, true);
        assert.equal(texts(missing, '[data-key="read-only-reason"]').join(), NO_COMPOSER);
        assert.equal(
          texts(missing, '.notice').filter((text) => text.includes(NO_COMPOSER)).length,
          1,
        );
      });

      it('says why in the project, and leaves it out of both actions, when it declares a package twice', () => {
        const twice: InstalledPackage = {
          id: 'acme/twice',
          installs: [
            entry('acme/app', APP.uri, { changeBlockedReason: TWICE }),
            entry('acme/app', APP.uri, { changeBlockedReason: TWICE, kind: 'development' }),
            entry('acme/library', LIBRARY.uri),
          ],
          lookup: 'found',
        };
        const harness = details([twice]);

        assert.match(texts(harness, '.project-note').join('\n'), new RegExp(TWICE, 'u'));
        click(harness, '[data-key="details-install"]');
        click(harness, '[data-key="details-uninstall"]');

        assert.deepEqual(
          harness.posted.map((message) => message.type === 'installPackage' && message.projectUris),
          [[LIBRARY.uri], false],
        );
        assert.deepEqual(harness.posted.at(-1), {
          id: 'acme/twice',
          projectUris: [LIBRARY.uri],
          type: 'uninstallPackage',
        });
      });

      it('does not send a version the host would refuse, and says so', () => {
        const harness = details(
          [TWO],
          {},
          {
            ...(DETAILS.selected as PackageVersionDetails),
            version: '1.0.0-RC.1.2',
          },
        );

        assert.equal(button(harness, 'details-install').disabled, true);
        assert.match(
          texts(harness, '.notice').join('\n'),
          /1\.0\.0-RC\.1\.2.*cannot be passed to Composer/u,
        );
        button(harness, 'details-install').click();
        assert.deepEqual(harness.posted, []);
      });
    });

    describe('a disabled button', () => {
      const STATES: [string, Partial<PackageManagerState>][] = [
        ['untrusted', { trusted: false }],
        ['busy', { operation: 'Updating acme/lock' }],
        ['blocked', { changesBlockedReason: NO_COMPOSER }],
      ];
      const VULNERABLE: InstalledPackage = {
        id: 'acme/vulnerable',
        installs: [
          entry('acme/app', APP.uri, {
            updateRoute: 'lock',
            updateVersion: '1.4.0',
            vulnerabilities: [{ id: 'PKSA-1', severity: 'high' }],
          }),
        ],
        lookup: 'found',
        updateVersion: '1.4.0',
      };
      const DRIFT: InstalledPackage = {
        consolidation: { constraint: '^1.6', kind: 'needed' },
        id: 'acme/drift',
        installs: [
          entry('acme/app', APP.uri, {
            consolidation: { constraint: '^1.6', kind: 'move' },
            constraint: '^1.2',
          }),
          entry('acme/library', LIBRARY.uri, {
            consolidation: { kind: 'hold', reason: 'It is locked ahead of the constraint.' },
            constraint: '^1.0',
          }),
        ],
        lookup: 'found',
      };
      const ONLY_HELD: InstalledPackage = {
        consolidation: { constraint: '~1.8.0', kind: 'needed' },
        id: 'acme/held',
        installs: [
          entry('acme/app', APP.uri, {
            consolidation: { kind: 'hold', reason: 'It is locked ahead of the constraint.' },
            constraint: '^1.2',
          }),
          entry('acme/library', LIBRARY.uri, { constraint: '~1.8.0' }),
        ],
        lookup: 'found',
      };
      const PACKAGES = [LOCK, MAJOR, BLOCKED, VULNERABLE, DRIFT, ONLY_HELD];
      const SOURCES: readonly RepositorySource[] = [
        {
          hasCredential: false,
          id: 'acme',
          key: `${APP.uri}#0`,
          place: 'repo.acme.test',
          project: { name: 'acme/app', uri: APP.uri },
          queried: true,
          scope: 'project',
          type: 'composer',
        },
        {
          hasCredential: false,
          key: `${APP.uri}#1`,
          project: { name: 'acme/app', uri: APP.uri },
          queried: false,
          removeBlockedReason: 'It is declared without an id. Edit composer.json.',
          scope: 'project',
          type: 'vcs',
        },
        {
          enabled: true,
          hasCredential: false,
          key: 'packagist',
          queried: true,
          scope: 'default',
          type: 'composer',
        },
      ];

      const openPackage = (harness: Harness, id: string): void => {
        click(harness, `[data-key="installed:${id}"]`);
        const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
        assert.ok(request && request.type === 'loadPackageDetails');
        harness.app.handleMessage({
          details: { ...DETAILS, id },
          requestId: request.requestId,
          type: 'packageDetails',
        });
      };

      it('has a tooltip only when the view says the same in text, on every tab and in every state', () => {
        let checked = 0;

        for (const [name, overrides] of STATES) {
          for (const tab of [
            'installed',
            'vulnerable',
            'updates',
            'consolidate',
            'sources',
          ] as const) {
            const harness = open(tab, PACKAGES, { sources: SOURCES, ...overrides });

            checked += assertDisabledTitlesShown(harness.document.body, `${name}, ${tab}`);
          }

          for (const id of ['acme/lock', 'acme/twice', 'acme/drift']) {
            const harness = open('installed', PACKAGES, overrides);

            openPackage(harness, id);
            checked += assertDisabledTitlesShown(harness.document.body, `${name}, ${id} open`);
          }
        }

        // The check is only worth something if it looked at the buttons that are disabled.
        assert.ok(checked > 60, `looked at ${checked} disabled buttons`);
      });

      it('has the Add form say why it is waiting, with no tooltip of its own, in every state', () => {
        for (const [name, overrides] of STATES) {
          const harness = open('sources', PACKAGES, { sources: SOURCES });
          click(harness, '[data-key="source-add"]');
          harness.app.handleMessage({
            state: state({ packages: PACKAGES, sources: SOURCES, ...overrides }),
            type: 'state',
          });

          assert.ok(assertDisabledTitlesShown(harness.document.body, `${name}, Add form open`) > 0);
          assert.notEqual(
            harness.document.querySelector('[data-key="source-add-reason"]')?.textContent,
            '',
            name,
          );
        }
      });
    });

    describe('Consolidate all, when it leaves some projects', () => {
      const HELD = 'It is locked ahead of the constraint.';
      const MIXED: InstalledPackage = {
        consolidation: { constraint: '^1.6', kind: 'needed' },
        id: 'acme/mixed',
        installs: [
          entry('acme/app', APP.uri, {
            consolidation: { constraint: '^1.6', kind: 'move' },
            constraint: '^1.2',
          }),
          entry('acme/library', LIBRARY.uri, {
            consolidation: { kind: 'hold', reason: HELD },
            constraint: '^1.0',
          }),
        ],
        lookup: 'found',
      };
      const note = (harness: Harness): HTMLButtonElement => button(harness, 'consolidate-all-note');
      const panel = (harness: Harness): HTMLElement =>
        harness.document.getElementById('disclosure-consolidate-all-note') as HTMLElement;

      it('says how many it leaves behind a warning icon beside the button, not in a tooltip', () => {
        const harness = open('consolidate', [MIXED]);
        const all = button(harness, 'consolidate-all');

        assert.equal(all.disabled, false);
        assert.equal(all.title, '');
        assert.equal(note(harness).nextElementSibling, all);
        assert.equal(
          note(harness).getAttribute('aria-label'),
          'Why Consolidate all leaves some projects',
        );
        assert.equal(note(harness).getAttribute('aria-expanded'), 'false');
        assert.equal(panel(harness).hidden, true);
        assert.match(note(harness).className, /warning/u);

        note(harness).click();

        assert.equal(note(harness).getAttribute('aria-expanded'), 'true');
        assert.equal(panel(harness).hidden, false);
        assert.equal(
          panel(harness).textContent,
          '1 project is held back or cannot be changed, so Consolidate all leaves it. The reason is on each row.',
        );
        assert.equal(note(harness).getAttribute('aria-controls'), panel(harness).id);
        assert.equal(texts(harness, '.row-note')[0], HELD);
      });

      it('has no icon when nothing is left, and the notice says so when nothing can move', () => {
        const clean = open('consolidate', [{ ...MIXED, installs: MIXED.installs.slice(0, 1) }]);

        assert.equal(button(clean, 'consolidate-all-note'), null);

        const held = open('consolidate', [{ ...MIXED, installs: MIXED.installs.slice(1) }]);

        assert.equal(button(held, 'consolidate-all-note'), null);
        assert.equal(button(held, 'consolidate-all').disabled, true);
        assert.match(texts(held, '.notice').join('\n'), /Consolidate all has nothing it can move/u);
      });

      it('shows no icon, and keeps the panel closed, while changes are unavailable', () => {
        const harness = open('consolidate', [MIXED], { trusted: false });

        assert.equal(button(harness, 'consolidate-all-note'), null);
      });

      it('closes with Escape and puts the focus back on the icon', () => {
        const harness = open('consolidate', [MIXED]);
        note(harness).click();
        const view = harness.document.defaultView as Window & typeof globalThis;

        panel(harness).dispatchEvent(
          new view.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }),
        );

        assert.equal(panel(harness).hidden, true);
        assert.equal(harness.document.activeElement, note(harness));
      });
    });
  });

  describe('projects of the same name', () => {
    it('tell their paths apart in the project picker and in the add form, in text', () => {
      const twin: ProjectSummary = {
        ...LIBRARY,
        name: 'acme/app',
        relativePath: 'library/composer.json',
        uri: 'file:///twin/composer.json',
      };
      const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
      harness.app.handleMessage({ state: state({ projects: [APP, twin] }), type: 'state' });

      assert.deepEqual(
        [...harness.document.querySelectorAll('[data-key="project-filter"] option')].map(
          (option) => option.textContent,
        ),
        ['All projects', 'acme/app (app/composer.json)', 'acme/app (library/composer.json)'],
      );
      assert.equal(harness.document.querySelector('option[title]'), null);

      const form = mount({ projectFilter: '', query: '', tab: 'sources' });
      form.app.handleMessage({ state: state({ projects: [APP, twin] }), type: 'state' });
      click(form, '[data-key="source-add"]');

      assert.deepEqual(
        [...form.document.querySelectorAll('[data-key="source-add-project"] option')].map(
          (option) => option.textContent,
        ),
        ['Choose a project', 'acme/app (app/composer.json)', 'acme/app (library/composer.json)'],
      );
    });

    it('keep the plain name when it is the only one', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.deepEqual(
        [...harness.document.querySelectorAll('[data-key="project-filter"] option')].map(
          (option) => option.textContent,
        ),
        ['All projects', 'acme/app', 'acme/library'],
      );
    });
  });
});
