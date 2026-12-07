import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  ProjectSummary,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { PackageManagerApp } from '../webview/app';
import { installAlternatives, sectionOfAlternative } from '../webview/details';

/** Something the host says blocks every change, whatever it is. */
const READ_ONLY = 'No change can be made just now, the host says.';

const APP: ProjectSummary = {
  kind: 'pyproject',
  lock: { kind: 'read', relativePath: 'app/uv.lock' },
  name: 'app',
  notes: ['Changes are made with uv.'],
  packages: [],
  relativePath: 'app/pyproject.toml',
  requiresPython: '>=3.9',
  sections: [
    { kind: 'group', name: 'lint' },
    { kind: 'optional', name: 'speed' },
  ],
  tool: 'uv',
  uri: 'file:///work/app/pyproject.toml',
  workspace: { name: 'root-app', uri: 'file:///work/pyproject.toml' },
};
const PINS: ProjectSummary = {
  kind: 'requirements',
  lock: { kind: 'none' },
  name: 'svc/requirements.txt',
  notes: ['A requirements file is listed and checked, never changed.'],
  packages: [],
  relativePath: 'svc/requirements.txt',
  sections: [],
  uri: 'file:///work/svc/requirements.txt',
};

const install = (overrides: Partial<PackageInstall>): PackageInstall => ({
  pinned: false,
  projectName: APP.name,
  projectUri: APP.uri,
  section: { kind: 'runtime' },
  source: 'index',
  syntax: 'pep440',
  table: 'project',
  vulnerabilities: [],
  yanked: false,
  ...overrides,
});

const ALPHA: InstalledPackage = {
  description: '<img src=x onerror="alert(1)">',
  id: 'alpha-pkg',
  installs: [
    install({ baseline: '1.3.0', requirement: '>=1.0,<2', yanked: true }),
    install({
      baseline: '1.1.0',
      line: 4,
      pinned: true,
      projectName: PINS.name,
      projectUri: PINS.uri,
      requirement: '==1.1.0',
      table: 'requirements',
    }),
  ],
  lookup: 'found',
  name: 'Alpha_Pkg',
  yanked: 'Yanked: 1.3.0 in app (<b>broken</b>). The index has withdrawn this version.',
};
const BETA: InstalledPackage = {
  id: 'beta',
  installs: [
    install({
      note: 'Only where python_version < "3.11".',
      requirement: '>=2',
      section: { kind: 'group', name: 'lint' },
      table: 'dependency-groups',
    }),
    install({ note: 'It comes from a folder, not from an index.', source: 'local' }),
  ],
  lookup: 'notAsked',
  name: 'beta',
};
const PRIVATE: InstalledPackage = {
  id: 'corp-thing',
  installs: [install({ baseline: '2.0.0', index: 'corp', requirement: '>=2' })],
  lookup: 'skipped',
  lookupMessage: 'It is pinned to the index corp, which nothing this view reads declares.',
  name: 'corp-thing',
};

const GAMMA: InstalledPackage = {
  highestSeverity: 'high',
  id: 'gamma',
  installs: [
    install({
      baseline: '1.0.0',
      heldBack: '3.0.0 needs Python >=3.12, and this project declares >=3.9.',
      requirement: '>=1',
      updateRoute: 'lock',
      updateVersion: '2.0.0',
      vulnerabilities: [
        {
          advisoryUrl: 'https://example.test/advisories/GHSA-aaaa-bbbb-cccc',
          aliases: ['PYSEC-2099-1'],
          cve: 'CVE-2099-0001',
          id: 'GHSA-aaaa-bbbb-cccc',
          severity: 'high',
          title: 'Reads a file <b>it should not</b>',
        },
      ],
    }),
  ],
  lookup: 'found',
  name: 'gamma',
  updateVersion: '2.0.0',
};

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    changesBlockedReason: READ_ONLY,
    includePrerelease: false,
    lookupInProgress: false,
    packages: [ALPHA, BETA, PRIVATE],
    projects: [APP, PINS],
    sources: [],
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

const DETAILS: PackageDetails = {
  description: 'A package <script>alert(1)</script>',
  id: 'alpha-pkg',
  license: 'MIT',
  links: [
    { label: 'Source', url: 'https://code.example.test/alpha' },
    { label: 'Evil', url: 'javascript:alert(1)' },
  ],
  name: 'Alpha_Pkg',
  selected: {
    published: '2024-03-02T10:00:00Z',
    requiresPython: '>=3.8',
    version: '1.3.0',
    wheel: false,
    yanked: true,
    yankedReason: 'broken <i>metadata</i>',
  },
  versions: [
    { prerelease: true, version: '2.0.0rc1', yanked: false },
    { prerelease: false, version: '1.4.0', yanked: false },
    { prerelease: false, version: '1.3.0', yanked: true },
    { prerelease: false, version: '1.1.0', yanked: false },
  ],
};

interface Harness {
  readonly app: PackageManagerApp;
  readonly document: Document;
  readonly posted: WebviewToExtensionMessage[];
}

function mount(persisted?: PersistedUiState): Harness {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', { pretendToBeVisual: true });
  const globals = globalThis as Record<string, unknown>;
  globals.document = dom.window.document;
  globals.window = dom.window;
  globals.HTMLElement = dom.window.HTMLElement;
  const posted: WebviewToExtensionMessage[] = [];
  const app = new PackageManagerApp(
    dom.window.document.getElementById('app') as HTMLElement,
    {
      getState: () => persisted,
      post: (message) => {
        if (message.type !== 'filtersState') {
          posted.push(message);
        }
      },
      setState: () => undefined,
    },
    { searchDelayMs: 0 },
  );

  return { app, document: dom.window.document, posted };
}

const texts = (harness: Harness, selector: string): string[] =>
  [...harness.document.querySelectorAll(selector)].map((element) => element.textContent ?? '');
const click = (harness: Harness, selector: string): void =>
  (harness.document.querySelector(selector) as HTMLElement).click();

function open(harness: Harness, id: string, details: PackageDetails = DETAILS): void {
  click(harness, `[data-key="installed:${id}"]`);
  const request = harness.posted.at(-1);
  assert.equal(request?.type, 'loadPackageDetails');
  harness.app.handleMessage({
    details,
    requestId: request?.type === 'loadPackageDetails' ? request.requestId : -1,
    type: 'packageDetails',
  });
}

describe('Python PackageManagerApp', () => {
  it('offers the tabs this version has, with how many packages each lists', () => {
    const harness = mount();
    harness.app.handleMessage({
      state: state({ packages: [ALPHA, BETA, PRIVATE, GAMMA] }),
      type: 'state',
    });

    assert.deepEqual(
      texts(harness, '.tab').map((label) => label.replace(/\d+$/u, '')),
      ['Browse', 'Installed', 'Vulnerable', 'Updates', 'Consolidate', 'Sources'],
    );
    assert.deepEqual(texts(harness, '.tab .count'), ['4', '1', '1']);
  });

  it('shows a package as its project spells it, its versions, and an index’s words as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['Alpha_Pkg', 'beta', 'corp-thing']);
    assert.deepEqual(texts(harness, '.package-versions .version.current'), [
      '2 versions',
      '2 versions',
      '2.0.0',
    ]);
    assert.equal(harness.document.querySelector('.package-row img'), null);
    assert.equal(harness.document.querySelector('.package-row b'), null);
    assert.match(
      harness.document.querySelector('.status-mark.deprecated')?.getAttribute('title') ?? '',
      /<b>broken<\/b>/u,
    );
    assert.match(harness.document.body.textContent ?? '', /<img src=x onerror/u);
  });

  it('says what is true of a declaration besides its version', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    const notes = texts(harness, '.row-note');

    assert.match(notes.join(' | '), /group lint · local/u);
    assert.match(notes.join(' | '), /index corp/u);
  });

  it('scopes the list to the chosen project, and filters by either spelling of a name', () => {
    const scoped = mount({ projectFilter: PINS.uri, query: '', tab: 'installed' });
    scoped.app.handleMessage({ state: state(), type: 'state' });
    assert.deepEqual(texts(scoped, '.package-name'), ['Alpha_Pkg']);
    assert.deepEqual(texts(scoped, '.package-versions .version.current'), ['1.1.0']);

    for (const query of ['alpha-p', 'Alpha_P', 'ALPHA_PKG']) {
      const filtered = mount({ projectFilter: '', query, tab: 'installed' });
      filtered.app.handleMessage({ state: state(), type: 'state' });
      assert.deepEqual(texts(filtered, '.package-name'), ['Alpha_Pkg'], query);
    }
  });

  it('says when no project was found, and what an untrusted workspace gets', () => {
    const none = mount();
    none.app.handleMessage({ state: state({ packages: [], projects: [] }), type: 'state' });
    assert.match(
      none.document.body.textContent ?? '',
      /No pyproject\.toml or requirements files were found/u,
    );

    const untrusted = mount();
    untrusted.app.handleMessage({ state: state({ trusted: false }), type: 'state' });
    assert.match(texts(untrusted, '.notice').join(' '), /nothing is run/u);
    assert.match(texts(untrusted, '.notice').join(' '), /not looked up at all/u);
  });

  describe('Browse', () => {
    it('explains that there is no search, and asks nothing until a name is typed', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.match(harness.document.body.textContent ?? '', /No index has a search/u);
      assert.deepEqual(harness.posted, []);
    });

    it('looks a name up and lists the package with where it is declared', () => {
      const harness = mount({ projectFilter: '', query: 'Alpha_Pkg', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.deepEqual(harness.posted.at(-1), {
        query: 'Alpha_Pkg',
        requestId: 1,
        skip: 0,
        type: 'search',
      });
      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 1,
        results: [
          {
            description: 'A package',
            id: 'alpha-pkg',
            installedProjects: ['app'],
            installedVersions: ['1.3.0'],
            latest: '1.4.0',
          },
        ],
        type: 'searchResults',
      });

      assert.deepEqual(texts(harness, '.package-name'), ['alpha-pkg']);
      assert.match(texts(harness, '.row-note')[0] ?? '', /latest 1\.4\.0/u);
      assert.equal(harness.document.querySelector('[data-key="load-more"]'), null);
    });

    it('says no package has that name, and shows an error it was given instead', () => {
      const harness = mount({ projectFilter: '', query: 'nothing-here', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 1,
        results: [],
        type: 'searchResults',
      });
      assert.match(harness.document.body.textContent ?? '', /No package has exactly this name/u);

      const failed = mount({ projectFilter: '', query: 'corp-thing', tab: 'browse' });
      failed.app.handleMessage({ state: state(), type: 'state' });
      failed.app.handleMessage({
        append: false,
        errors: ['It is pinned to the index corp, which nothing this view reads declares.'],
        hasMore: false,
        requestId: 1,
        results: [],
        type: 'searchResults',
      });
      assert.match(texts(failed, '.notice.error')[0] ?? '', /pinned to the index corp/u);
    });
  });

  it('opens a package on the version a project locked and shows its details as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    open(harness, 'alpha-pkg');

    assert.deepEqual(harness.posted.at(-1), {
      id: 'alpha-pkg',
      requestId: 1,
      type: 'loadPackageDetails',
      version: '1.3.0',
    });

    const body = harness.document.body;

    assert.match(
      body.textContent ?? '',
      /1\.3\.0 is yanked: the index has withdrawn it \(broken <i>metadata<\/i>\)/u,
    );
    assert.match(body.textContent ?? '', /Requires Python>=3\.8/u);
    assert.match(body.textContent ?? '', /Published2024-03-02/u);
    assert.match(body.textContent ?? '', /only a source distribution/u);
    assert.match(body.textContent ?? '', /A package <script>alert\(1\)<\/script>/u);
    assert.equal(body.querySelector('script'), null);
    assert.equal(body.querySelector('i'), null);
    assert.deepEqual(texts(harness, '.version-picker option'), [
      '1.4.0',
      '1.3.0 (in use, yanked)',
      '1.1.0 (in use)',
    ]);
  });

  it('draws a link only for an http or https address', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    open(harness, 'alpha-pkg');

    assert.deepEqual(
      [...harness.document.body.querySelectorAll('a')].map((anchor) => anchor.getAttribute('href')),
      ['https://code.example.test/alpha'],
    );
    assert.match(harness.document.body.textContent ?? '', /javascript:alert\(1\)/u);
  });

  it('shows each declaration with its requirement, its version and where it is', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    open(harness, 'alpha-pkg');

    const text = harness.document.body.textContent ?? '';

    assert.match(text, />=1\.0,<2 → 1\.3\.0/u);
    assert.match(text, /A member of root-app\./u);
    assert.match(text, /Changes are made with uv\./u);
    assert.doesNotMatch(text, /==1\.1\.0 → 1\.1\.0/u);
  });

  it('asks for a requirements file to be opened at a package by naming the package, not the line', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    open(harness, 'alpha-pkg');

    const buttons = [
      ...harness.document.querySelectorAll<HTMLElement>('.project-note button, .project-note a'),
    ];

    for (const button of buttons) {
      button.click();
    }

    assert.deepEqual(
      harness.posted.filter((message) => message.type === 'openFile'),
      [
        { type: 'openFile', uri: APP.uri },
        { find: 'Alpha_Pkg', type: 'openFile', uri: PINS.uri },
      ],
    );
  });

  it('changes nothing while the host says no change can be made, and says why in text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    open(harness, 'alpha-pkg');

    assert.ok((harness.document.body.textContent ?? '').includes(READ_ONLY));

    for (const key of ['details-install', 'details-uninstall']) {
      const button = harness.document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`);

      assert.equal(button?.disabled, true, key);
    }

    assert.deepEqual(
      harness.posted.filter((message) =>
        ['installPackage', 'uninstallPackage', 'updatePackages'].includes(message.type),
      ),
      [],
    );
  });

  it('says why a package that is not asked about has no details', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:corp-thing"]');
    harness.app.handleMessage({
      error: 'It is pinned to the index corp, which nothing this view reads declares.',
      requestId: 1,
      type: 'packageDetails',
    });

    assert.match(texts(harness, '[role="alert"]')[0] ?? '', /pinned to the index corp/u);
  });

  it('drops an answer to anything but the latest request', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:alpha-pkg"]');
    click(harness, '[data-key="details-back"]');
    click(harness, '[data-key="installed:beta"]');
    harness.app.handleMessage({ details: DETAILS, requestId: 1, type: 'packageDetails' });

    assert.doesNotMatch(harness.document.body.textContent ?? '', /only a source distribution/u);
  });

  describe('Vulnerable', () => {
    it('lists the packages whose version in use has an advisory, and says so on the other tabs', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({
        state: state({ packages: [ALPHA, BETA, PRIVATE, GAMMA] }),
        type: 'state',
      });

      assert.deepEqual(texts(harness, '.package-name'), ['gamma']);
      assert.ok(harness.document.querySelector('.status-mark.vulnerable.high'));

      const installed = mount();
      installed.app.handleMessage({
        state: state({ packages: [ALPHA, GAMMA] }),
        type: 'state',
      });
      assert.match(
        installed.document.body.textContent ?? '',
        /1 package has known vulnerabilities\./u,
      );
    });

    it('names what was not checked, and never calls an empty list a clean bill', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      const unchecked: InstalledPackage = {
        ...BETA,
        installs: [
          install({
            requirement: '>=2',
            vulnerabilityGap: 'No version is locked or pinned, so there is nothing to compare.',
          }),
        ],
      };
      harness.app.handleMessage({ state: state({ packages: [unchecked] }), type: 'state' });

      const text = harness.document.body.textContent ?? '';

      assert.match(
        text,
        /1 package was not checked for vulnerabilities: beta\. No version is locked or pinned/u,
      );
      assert.match(text, /No package could be checked for vulnerabilities\./u);
      assert.doesNotMatch(text, /No known vulnerabilities/u);
    });

    it('does not say a package was not checked above a list that shows what was found for it', () => {
      const gap = 'No version is locked or pinned, so there is nothing to compare.';
      // Vulnerable where it is pinned, and a range with no lock in the other project.
      const both: InstalledPackage = {
        ...GAMMA,
        installs: [
          ...GAMMA.installs.map((entry) => ({
            ...entry,
            projectName: PINS.name,
            projectUri: PINS.uri,
          })),
          install({ requirement: '>=1', updateGap: gap, vulnerabilityGap: gap }),
        ],
      };
      const nowhere: InstalledPackage = {
        ...BETA,
        installs: [install({ requirement: '>=2', updateGap: gap, vulnerabilityGap: gap })],
      };

      for (const [tab, about] of [
        ['vulnerable', 'vulnerabilities'],
        ['updates', 'updates'],
      ] as const) {
        const harness = mount({ projectFilter: '', query: '', tab });
        harness.app.handleMessage({ state: state({ packages: [both, nowhere] }), type: 'state' });

        assert.deepEqual(texts(harness, '.package-name'), ['gamma'], tab);
        assert.deepEqual(
          texts(harness, '.notice.warning').filter((text) => text.includes('checked')),
          [
            `1 package was not checked for ${about}: beta. ${gap}`,
            `1 package was checked for ${about} in some projects and not in others. Not checked: gamma in app. ${gap}`,
          ],
          tab,
        );
      }
    });

    it('does not say nothing could be checked when each package was checked somewhere', () => {
      const gap = 'No version is locked or pinned, so there is nothing to compare.';
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      const partly: InstalledPackage = {
        ...ALPHA,
        installs: [
          ...ALPHA.installs.slice(1),
          install({ requirement: '>=1', updateGap: gap, vulnerabilityGap: gap }),
        ],
      };

      harness.app.handleMessage({ state: state({ packages: [partly] }), type: 'state' });

      const text = harness.document.body.textContent ?? '';

      assert.doesNotMatch(text, /No package could be checked/u);
      assert.match(text, /No known vulnerabilities in the packages that could be checked\./u);
    });

    it('says it is still checking, and says all is well only for what was checked', () => {
      const checking = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      checking.app.handleMessage({
        state: state({ lookupInProgress: true, packages: [ALPHA] }),
        type: 'state',
      });
      assert.match(checking.document.body.textContent ?? '', /Checking OSV for vulnerabilities/u);

      const clear = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      clear.app.handleMessage({ state: state({ packages: [ALPHA] }), type: 'state' });
      assert.match(
        clear.document.body.textContent ?? '',
        /No known vulnerabilities were reported for the versions in use\./u,
      );
    });

    it('shows an advisory in the package’s details as text, with a link only to its page', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({ state: state({ packages: [GAMMA] }), type: 'state' });
      click(harness, '[data-key="vulnerable:gamma"]');
      harness.app.handleMessage({
        details: { ...DETAILS, id: 'gamma', links: [], name: 'gamma' },
        requestId: 1,
        type: 'packageDetails',
      });
      click(harness, '[data-key="advisories"]');

      assert.match(harness.document.body.textContent ?? '', /Reads a file <b>it should not<\/b>/u);
      assert.equal(harness.document.querySelector('.details b'), null);
      assert.deepEqual(
        [...harness.document.querySelectorAll('.details a')].map((a) => a.getAttribute('href')),
        ['https://example.test/advisories/GHSA-aaaa-bbbb-cccc'],
      );
    });
  });

  describe('Updates', () => {
    it('lists what has a newer version, where it would move to and what was left out', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({
        state: state({ packages: [ALPHA, BETA, PRIVATE, GAMMA] }),
        type: 'state',
      });

      assert.deepEqual(texts(harness, '.package-name'), ['gamma']);
      assert.match(harness.document.body.textContent ?? '', /2\.0\.0/u);
      assert.match(texts(harness, '.row-note').join(' '), /3\.0\.0 needs Python >=3\.12/u);
    });

    it('offers no change while the host blocks them: every Update is disabled, and the view says why', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: state({ packages: [GAMMA] }), type: 'state' });

      const buttons = [
        ...harness.document.querySelectorAll<HTMLButtonElement>(
          'button.row-action, [data-key="update-all"]',
        ),
      ];

      assert.ok(buttons.length >= 2);
      assert.ok(buttons.every((button) => button.disabled));
      assert.ok((harness.document.body.textContent ?? '').includes(READ_ONLY));
      assert.equal(assertDisabledTitlesShown(harness.document.body, 'updates') >= 2, true);
    });

    it('names what could not be compared, and opens a package on the version it would move to', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      const gap: InstalledPackage = {
        ...BETA,
        installs: [
          install({
            requirement: '>=2',
            updateGap: 'No version is locked or pinned, so there is nothing to compare.',
          }),
        ],
      };
      harness.app.handleMessage({ state: state({ packages: [gap, GAMMA] }), type: 'state' });

      assert.match(
        harness.document.body.textContent ?? '',
        /1 package was not checked for updates: beta\./u,
      );
      click(harness, '[data-key="updates:gamma"]');
      assert.deepEqual(harness.posted.at(-1), {
        id: 'gamma',
        requestId: 1,
        type: 'loadPackageDetails',
        version: '2.0.0',
      });
    });
  });

  it('ignores a message that is not one, and a tab that is not one', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    for (const message of [
      null,
      7,
      'state',
      {},
      { type: 'nonsense' },
      { tab: 'nonsense', type: 'showTab' },
    ]) {
      harness.app.handleMessage(message);
    }

    assert.deepEqual(texts(harness, '.tab.active, .tab[aria-selected="true"]').length, 1);
    assert.deepEqual(texts(harness, '.package-name').length, 3);
  });

  it('gives no disabled button a tooltip the view does not show, trusted or not', () => {
    let checked = 0;

    for (const trusted of [true, false]) {
      for (const id of ['alpha-pkg', 'beta', 'corp-thing']) {
        const harness = mount();
        harness.app.handleMessage({ state: state({ trusted }), type: 'state' });
        open(harness, id, { ...DETAILS, id });
        checked += assertDisabledTitlesShown(
          harness.document.body,
          `${id}, trusted ${String(trusted)}`,
        );
      }
    }

    assert.ok(checked >= 12, `looked at ${String(checked)} disabled buttons`);
  });
});

describe('the further ways to install', () => {
  it('are each group and extra a project a tool manages already has, and no other', () => {
    assert.deepEqual(installAlternatives([APP, PINS]), [
      { id: 'group:lint', phrase: 'in the group lint' },
      { id: 'optional:speed', phrase: 'in the extra speed' },
    ]);
    assert.deepEqual(
      installAlternatives([{ ...APP, tool: undefined } as unknown as ProjectSummary]),
      [],
    );
  });

  it('are only so many, however many a project defines', () => {
    const sections = Array.from({ length: 50 }, (_, index) => ({
      kind: 'group' as const,
      name: `g${String(index)}`,
    }));

    assert.equal(installAlternatives([{ ...APP, sections }]).length, 12);
  });

  it('name a group or an extra, and nothing else', () => {
    assert.deepEqual(sectionOfAlternative('group:dev'), { kind: 'group', name: 'dev' });
    assert.deepEqual(sectionOfAlternative('optional:a:b'), { kind: 'optional', name: 'a:b' });

    for (const id of [undefined, '', 'dev', ':dev', 'runtime:x', 'build:x', '__proto__:x']) {
      assert.equal(sectionOfAlternative(id), undefined, String(id));
    }
  });
});

describe('changes from the Python view', () => {
  const open = { changesBlockedReason: undefined } as unknown as Partial<PackageManagerState>;
  const READ_ONLY_FILE = 'A requirements file is never changed from here.';
  const LOCKED_PINS: ProjectSummary = { ...PINS, changeBlockedReason: READ_ONLY_FILE };
  const writable = (overrides: Partial<PackageManagerState> = {}): PackageManagerState => {
    const { changesBlockedReason: _blocked, ...rest } = state({
      projects: [APP, LOCKED_PINS],
      ...overrides,
    });

    return rest;
  };
  const posted = (harness: Harness, type: string): WebviewToExtensionMessage[] =>
    harness.posted.filter((message) => message.type === type);

  it('needs no host-wide reason to be told apart from open', () => {
    assert.equal(open.changesBlockedReason, undefined);
  });

  it('updates a row through its lock, and Update all asks for the lock only', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: writable({ packages: [GAMMA] }), type: 'state' });

    click(harness, 'button.row-action');
    click(harness, '[data-key="update-all"]');

    assert.deepEqual(posted(harness, 'updatePackages'), [
      { ids: ['gamma'], lockOnly: false, projectUris: [APP.uri], type: 'updatePackages' },
      { ids: ['gamma'], lockOnly: true, projectUris: [APP.uri], type: 'updatePackages' },
    ]);
  });

  it('sends only the chosen packages with Update selected, and leaves a held one out', () => {
    const DELTA: InstalledPackage = { ...GAMMA, id: 'delta', name: 'Delta' };
    const heldGamma: InstalledPackage = {
      ...GAMMA,
      installs: GAMMA.installs.map((entry) => ({ ...entry, held: 'here' as const })),
    };
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: writable({ packages: [GAMMA, DELTA] }), type: 'state' });

    assert.equal(
      harness.document.querySelector('[data-key="select:delta"]')?.getAttribute('aria-label'),
      'Select Delta',
    );
    click(harness, '[data-key="select:delta"]');
    click(harness, '[data-key="update-selected"]');
    assert.deepEqual(posted(harness, 'updatePackages').at(-1), {
      ids: ['delta'],
      lockOnly: true,
      projectUris: [APP.uri],
      type: 'updatePackages',
    });

    harness.app.handleMessage({ state: writable({ packages: [heldGamma, DELTA] }), type: 'state' });
    assert.equal(harness.document.querySelector('[data-key="select:gamma"]'), null);
    assert.equal(
      harness.document.querySelector('[data-key="updates:gamma"] .badge.held')?.textContent,
      'Held',
    );
    click(harness, '[data-key="update-all"]');
    assert.deepEqual(posted(harness, 'updatePackages').at(-1), {
      ids: ['delta'],
      lockOnly: true,
      projectUris: [APP.uri],
      type: 'updatePackages',
    });
  });

  it('offers no Update for a range the update is outside of, or in a file that is never changed', () => {
    const outside: InstalledPackage = {
      id: 'delta',
      installs: [
        install({
          baseline: '1.0.0',
          requirement: '>=1,<2',
          updateNote: '3.0.0 is outside >=1,<2: change the requirement in the file to take it.',
          updateRoute: 'outside',
          updateVersion: '3.0.0',
        }),
        install({
          baseline: '1.0.0',
          pinned: true,
          projectName: PINS.name,
          projectUri: PINS.uri,
          requirement: '==1.0.0',
          table: 'requirements',
          updateRoute: 'pin',
          updateVersion: '3.0.0',
        }),
      ],
      lookup: 'found',
      name: 'delta',
      updateVersion: '3.0.0',
    };
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: writable({ packages: [outside] }), type: 'state' });

    const button = harness.document.querySelector<HTMLButtonElement>('button.row-action');
    const text = harness.document.body.textContent ?? '';

    assert.equal(button?.disabled, true);
    assert.match(text, /3\.0\.0 is outside >=1,<2/u);
    assert.ok(text.includes(READ_ONLY_FILE));
    assert.equal(
      harness.document.querySelector<HTMLButtonElement>('[data-key="update-all"]')?.disabled,
      true,
    );
  });

  it('installs into the projects that can be changed, and never into a requirements file', () => {
    const harness = mount();
    harness.app.handleMessage({ state: writable(), type: 'state' });
    click(harness, '[data-key="installed:alpha-pkg"]');
    const request = harness.posted.at(-1);
    harness.app.handleMessage({
      details: DETAILS,
      requestId: request?.type === 'loadPackageDetails' ? request.requestId : -1,
      type: 'packageDetails',
    });

    assert.ok((harness.document.body.textContent ?? '').includes(READ_ONLY_FILE));

    // Both projects are chosen; only the one a tool can change is sent.
    assert.deepEqual(
      [APP.uri, PINS.uri].map(
        (uri) =>
          harness.document.querySelector<HTMLInputElement>(`[data-key="project:${uri}"]`)?.checked,
      ),
      [true, true],
    );

    const Event = (harness.document.defaultView as Window & typeof globalThis).Event;
    const picker = harness.document.querySelector<HTMLSelectElement>(
      '[data-key="details-version"]',
    );

    (picker as HTMLSelectElement).value = '1.4.0';
    picker?.dispatchEvent(new Event('change'));
    click(harness, '[data-key="details-install"]');

    const [message] = posted(harness, 'installPackage');

    assert.equal(message?.type, 'installPackage');
    assert.deepEqual(message?.type === 'installPackage' ? message.projectUris : [], [APP.uri]);
  });

  it('lists what Consolidate would move and what it holds, and sends only what can move', () => {
    const OTHER: ProjectSummary = {
      ...APP,
      name: 'other',
      uri: 'file:///work/other/pyproject.toml',
    };
    const split: InstalledPackage = {
      consolidation: { kind: 'needed', version: '2.0.0' },
      id: 'delta',
      installs: [
        install({
          baseline: '2.0.0',
          projectName: OTHER.name,
          projectUri: OTHER.uri,
          requirement: '>=1',
        }),
        install({
          baseline: '1.0.0',
          consolidation: { kind: 'move', version: '2.0.0' },
          requirement: '>=1',
        }),
        install({
          baseline: '1.0.0',
          consolidation: { kind: 'hold', reason: READ_ONLY_FILE },
          pinned: true,
          projectName: PINS.name,
          projectUri: PINS.uri,
          requirement: '==1.0.0',
          table: 'requirements',
        }),
      ],
      lookup: 'found',
      name: 'delta',
    };
    const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
    harness.app.handleMessage({
      state: writable({ packages: [split, GAMMA], projects: [APP, OTHER, LOCKED_PINS] }),
      type: 'state',
    });

    assert.deepEqual(texts(harness, '.package-name'), ['delta']);
    assert.ok((harness.document.body.textContent ?? '').includes(READ_ONLY_FILE));

    click(harness, '[data-key="consolidate-all"]');

    assert.deepEqual(posted(harness, 'consolidatePackages'), [
      { ids: ['delta'], projectUris: [APP.uri], type: 'consolidatePackages' },
    ]);
  });

  it('offers to create a lock once for a workspace, and only where the host says one can be', () => {
    const none = { canCreateLock: true, lock: { kind: 'none' } } as const;
    const member: ProjectSummary = {
      ...APP,
      ...none,
      changeBlockedReason: 'No uv.lock.',
      name: 'member',
      uri: 'file:///work/member/pyproject.toml',
    };
    const harness = mount();
    harness.app.handleMessage({
      state: writable({ packages: [], projects: [{ ...APP, ...none }, member, LOCKED_PINS] }),
      type: 'state',
    });

    const buttons = [
      ...harness.document.querySelectorAll<HTMLButtonElement>('[data-key^="create-lock:"]'),
    ];

    assert.equal(buttons.length, 1);
    assert.equal(buttons[0]?.textContent, 'Create uv.lock');
    buttons[0]?.click();
    assert.deepEqual(posted(harness, 'createLockfile'), [
      { projectUris: [APP.uri], type: 'createLockfile' },
    ]);
  });

  it('changes nothing in a workspace that is not trusted, and says how to change that', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({
      state: writable({ packages: [GAMMA], trusted: false }),
      type: 'state',
    });

    const buttons = [
      ...harness.document.querySelectorAll<HTMLButtonElement>(
        'button.row-action, [data-key="update-all"]',
      ),
    ];

    assert.ok(buttons.length >= 2 && buttons.every((button) => button.disabled));
    assert.ok(buttons.every((button) => /Trust this workspace/u.test(button.title)));
    assert.match(
      harness.document.body.textContent ?? '',
      /Trust is also needed to install, update or remove packages/u,
    );
  });
});

describe('the Sources tab of the Python view', () => {
  const SOURCES: PackageManagerState['sources'] = [
    {
      credentialSet: false,
      key: 'pypi',
      kind: 'The default index',
      name: 'PyPI',
      origin: 'Built in',
      place: 'pypi.org',
      queried: true,
      usedBy: ['svc/requirements.txt'],
    },
    {
      credentialSet: true,
      key: 'i1',
      kind: 'Default index',
      name: 'corp',
      origin: 'your own uv configuration',
      place: 'corp.example.test',
      queried: true,
      tool: 'uv',
      usedBy: ['app'],
      userFile: 'uv',
    },
    {
      credentialSet: false,
      file: { uri: APP.uri },
      key: 'i2',
      kind: 'Explicit index',
      name: '<img src=x onerror="alert(1)">',
      origin: 'app/pyproject.toml',
      place: 'far.example.test',
      queried: false,
      reason: 'Its address is plain http to another machine, which is not asked.',
      tool: 'uv',
      usedBy: [],
    },
  ];
  const mountSources = (): Harness => {
    const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
    const { changesBlockedReason: _blocked, ...rest } = state({ sources: SOURCES });

    harness.app.handleMessage({ state: rest, type: 'state' });
    return harness;
  };

  it('says of each index what it is, its host, where it is declared, who asks it and why it is not asked', () => {
    const harness = mountSources();
    const text = harness.document.body.textContent ?? '';

    assert.match(text, /3 sources/u);

    for (const expected of [
      'PyPI',
      'The default index · pypi.org',
      'Built in',
      'Used by svc/requirements.txt',
      'uv · Default index · corp.example.test',
      'Declared in your own uv configuration',
      'a credential is sent to it',
      'Declared in app/pyproject.toml',
      'plain http to another machine',
    ]) {
      assert.ok(text.includes(expected), expected);
    }

    assert.equal(harness.document.querySelector('img'), null, 'a name is text, never markup');
    assert.ok(text.includes('<img src=x onerror="alert(1)">'));
  });

  it('opens a workspace file by the address the host listed, and the user’s own file by naming nothing', () => {
    const harness = mountSources();

    click(harness, '[data-key="source-open:i1"]');
    click(harness, '[data-key="source-open:i2"]');

    assert.deepEqual(
      harness.posted.filter((message) => ['openFile', 'openUserConfig'].includes(message.type)),
      [
        { tool: 'uv', type: 'openUserConfig' },
        { type: 'openFile', uri: APP.uri },
      ],
    );
    assert.equal(harness.document.querySelector('[data-key="source-open:pypi"]'), null);
  });

  it('lists the one built-in source where nothing else is configured, with no button', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'sources' });

    harness.app.handleMessage({ state: state({ sources: SOURCES.slice(0, 1) }), type: 'state' });

    assert.match(harness.document.body.textContent ?? '', /1 source/u);
    assert.equal(harness.document.querySelectorAll('[data-key^="source-open:"]').length, 0);
  });
});
