import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  RegistrySource,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  ProjectSummary,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { PackageManagerApp } from '../webview/app';

const APP: ProjectSummary = {
  lock: { kind: 'read', relativePath: 'Cargo.lock', version: 4 },
  name: 'app',
  notes: [],
  packages: [],
  relativePath: 'crates/app/Cargo.toml',
  uri: 'file:///work/crates/app/Cargo.toml',
  workspace: { name: 'work (workspace)', uri: 'file:///work/Cargo.toml' },
};
const LIBRARY: ProjectSummary = {
  lock: { kind: 'none' },
  name: 'library',
  notes: ['No Cargo.lock: requirements are shown, and no version is assumed to be installed.'],
  packages: [],
  relativePath: 'library/Cargo.toml',
  uri: 'file:///work/library/Cargo.toml',
};

const SERDE: InstalledPackage = {
  description: '<img src=x onerror="alert(1)">',
  id: 'serde',
  installs: [
    {
      baseline: '1.0.95',
      inherited: true,
      key: 'serde',
      kind: 'runtime',
      optional: false,
      projectName: 'app',
      projectUri: APP.uri,
      requirement: '1',
      source: 'registry',
      informational: [],
      vulnerabilities: [],
      yanked: true,
    },
    {
      inherited: false,
      key: 'serde',
      kind: 'development',
      optional: false,
      projectName: 'library',
      projectUri: LIBRARY.uri,
      requirement: '1.0',
      source: 'registry',
      informational: [],
      vulnerabilities: [],
      yanked: false,
    },
  ],
  lookup: 'found',
  yanked: 'Yanked: 1.0.95 in app. crates.io has withdrawn this version.',
};
const UPDATABLE: InstalledPackage = {
  id: 'rand',
  installs: [
    {
      baseline: '0.8.5',
      heldBack: '0.10.3 needs Rust 1.85, and this project declares 1.70.',
      inherited: false,
      key: 'rand',
      kind: 'runtime',
      lockUpdateVersion: '0.8.6',
      optional: false,
      projectName: 'app',
      projectUri: APP.uri,
      requirement: '0.8',
      source: 'registry',
      updateNote:
        'Needs a new requirement: 0.9.2 is outside 0.8. The lock can still move to 0.8.6 within it.',
      updateRoute: 'requirement',
      updateVersion: '0.9.2',
      informational: [],
      vulnerabilities: [],
      yanked: false,
    },
  ],
  lookup: 'found',
  updateVersion: '0.9.2',
};
const UNCHECKED: InstalledPackage = {
  id: 'nolock',
  installs: [
    {
      inherited: false,
      key: 'nolock',
      kind: 'runtime',
      optional: false,
      projectName: 'library',
      projectUri: LIBRARY.uri,
      requirement: '1',
      source: 'registry',
      updateGap: 'No Cargo.lock, so no installed version is known.',
      informational: [],
      vulnerabilities: [],
      yanked: false,
    },
  ],
  lookup: 'notAsked',
};
const LOG: InstalledPackage = {
  id: 'log',
  installs: [
    {
      baseline: '0.4.34',
      inherited: false,
      key: 'logger',
      kind: 'runtime',
      optional: false,
      projectName: 'app',
      projectUri: APP.uri,
      requirement: '0.4',
      source: 'registry',
      target: 'cfg(windows)',
      informational: [],
      vulnerabilities: [],
      yanked: false,
    },
  ],
  lookup: 'notAsked',
};
const PRIVATE: InstalledPackage = {
  id: 'private-crate',
  installs: [
    {
      inherited: false,
      key: 'private-crate',
      kind: 'runtime',
      optional: false,
      projectName: 'app',
      projectUri: APP.uri,
      requirement: '2',
      source: 'registry',
      informational: [],
      vulnerabilities: [],
      yanked: false,
    },
  ],
  lookup: 'skipped',
  lookupMessage: 'From the registry `private`, which this version does not ask.',
};

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    includePrerelease: false,
    lookupInProgress: false,
    packages: [LOG, UNCHECKED, PRIVATE, UPDATABLE, SERDE],
    projects: [APP, LIBRARY],
    sources: [],
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

const DETAILS: PackageDetails = {
  description: 'A generic serialization/deserialization framework',
  documentation: 'javascript:alert(1)',
  homepage: 'https://serde.rs',
  id: 'serde',
  repository: 'https://github.com/serde-rs/serde',
  selected: {
    dependencies: [
      { kind: 'runtime', name: 'serde_derive', optional: true, requirement: '=1.0.229' },
      { kind: 'development', name: 'serde_derive', optional: false, requirement: '^1' },
    ],
    features: ['alloc', 'derive', 'std'],
    license: 'MIT OR Apache-2.0',
    rustVersion: '1.61',
    version: '1.0.95',
    yanked: true,
  },
  versions: [
    { prerelease: false, version: '1.0.229', yanked: false },
    { prerelease: true, version: '1.0.0-rc.1', yanked: false },
    { prerelease: false, version: '1.0.95', yanked: true },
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

function openSerde(harness: Harness): void {
  click(harness, '[data-key="installed:serde"]');
  const request = harness.posted.at(-1);
  assert.equal(request?.type, 'loadPackageDetails');
  harness.app.handleMessage({
    details: DETAILS,
    requestId: request?.type === 'loadPackageDetails' ? request.requestId : -1,
    type: 'packageDetails',
  });
}

describe('Cargo PackageManagerApp', () => {
  it('offers Browse, Installed, Vulnerable, Updates, Consolidate and Sources, with how many crates each lists', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(
      texts(harness, '.tab').map((label) => label.replace(/\d+$/u, '')),
      ['Browse', 'Installed', 'Vulnerable', 'Updates', 'Consolidate', 'Sources'],
    );
    assert.deepEqual(texts(harness, '.tab .count'), ['5', '1']);
  });

  it('shows the locked version, else the requirement, and renders registry text as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), [
      'log',
      'nolock',
      'private-crate',
      'rand',
      'serde',
    ]);
    assert.deepEqual(texts(harness, '.package-versions .version.current'), [
      '0.4.34',
      '1',
      '2',
      '0.8.5',
      '2 versions',
    ]);
    assert.equal(harness.document.querySelector('.package-description img'), null);
    assert.match(texts(harness, '.package-description')[4] ?? '', /<img src=x/u);
  });

  it('marks a yanked baseline with the deprecated mark and the word yanked, and names the target', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    const rows = [...harness.document.querySelectorAll('.package-row')];

    assert.match(
      rows[4]?.querySelector('.status-mark.deprecated')?.getAttribute('title') ?? '',
      /^Yanked: 1\.0\.95 in app/u,
    );
    assert.match(rows[0]?.querySelector('.row-note')?.textContent ?? '', /cfg\(windows\)/u);
  });

  it('scopes the list to the chosen project, where a yanked mark from another project is left out', () => {
    const harness = mount({ projectFilter: LIBRARY.uri, query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['nolock', 'serde']);
    assert.equal(harness.document.querySelector('.status-mark.deprecated'), null);
  });

  it('says when no Cargo.toml was found, and that an untrusted workspace’s configuration is ignored', () => {
    const none = mount();
    none.app.handleMessage({ state: state({ packages: [], projects: [] }), type: 'state' });
    assert.match(none.document.body.textContent ?? '', /No Cargo\.toml files were found/u);

    const untrusted = mount();
    untrusted.app.handleMessage({ state: state({ trusted: false }), type: 'state' });
    assert.match(texts(untrusted, '.notice')[0] ?? '', /\.cargo\/config\.toml is ignored/u);
  });

  it('searches crates.io and lists what it found, with where each is declared', () => {
    const harness = mount({ projectFilter: '', query: 'serde', tab: 'browse' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    const search = harness.posted.find((message) => message.type === 'search');

    assert.deepEqual(search, { query: 'serde', requestId: 1, skip: 0, type: 'search' });
    harness.app.handleMessage({
      append: false,
      errors: [],
      hasMore: true,
      requestId: 1,
      results: [
        {
          description: 'A framework',
          downloads: 1000,
          id: 'serde',
          installedProjects: ['app'],
          installedVersions: ['1.0.95'],
          latest: '1.0.229',
        },
      ],
      type: 'searchResults',
    });

    assert.deepEqual(texts(harness, '.package-name'), ['serde']);
    assert.match(texts(harness, '.row-note')[0] ?? '', /latest 1\.0\.229/u);
    assert.ok(harness.document.querySelector('[data-key="load-more"]'));
  });

  it('opens a crate on its locked version and shows its details, links only when http or https', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    openSerde(harness);

    assert.deepEqual(harness.posted.at(-1), {
      id: 'serde',
      requestId: 1,
      type: 'loadPackageDetails',
      version: '1.0.95',
    });

    const body = harness.document.body;
    const links = [...body.querySelectorAll('a')].map((anchor) => anchor.getAttribute('href'));

    assert.deepEqual(links, ['https://github.com/serde-rs/serde', 'https://serde.rs']);
    assert.match(body.textContent ?? '', /javascript:alert\(1\)/u);
    assert.match(body.textContent ?? '', /1\.0\.95 is yanked/u);
    assert.match(body.textContent ?? '', /alloc, derive, std/u);
    assert.match(body.textContent ?? '', /serde_derive \(=1\.0\.229\), optional/u);
    assert.match(body.textContent ?? '', /1 → 1\.0\.95 \(from the workspace\)/u);
    assert.deepEqual(texts(harness, '.version-picker option'), [
      '1.0.229',
      '1.0.95 (locked, yanked)',
    ]);
  });

  it('says why a crate that is not asked about has no details', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:private-crate"]');
    harness.app.handleMessage({
      error:
        'From the registry `private`, which this version does not ask. So crates.io is not asked about private-crate.',
      requestId: 1,
      type: 'packageDetails',
    });

    assert.match(texts(harness, '[role="alert"]')[0] ?? '', /From the registry `private`/u);
  });

  it('drops an answer to anything but the latest request', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:serde"]');
    click(harness, '[data-key="details-back"]');
    click(harness, '[data-key="installed:log"]');
    harness.app.handleMessage({ details: DETAILS, requestId: 1, type: 'packageDetails' });

    assert.doesNotMatch(harness.document.body.textContent ?? '', /A generic serialization/u);
  });

  it('lists on Updates only the crates with an update, the newest version beside what is locked', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['rand']);
    assert.deepEqual(texts(harness, '.package-versions .version.current'), ['0.8.5']);
    assert.deepEqual(texts(harness, '.package-versions .version.target'), ['0.9.2']);
    assert.match(
      texts(harness, '.row-note')[0] ?? '',
      /Needs a new requirement: 0\.9\.2 is outside 0\.8\./u,
    );
    assert.match(texts(harness, '.row-note')[0] ?? '', /0\.10\.3 needs Rust 1\.85/u);
  });

  it('names the crates that could not be checked for updates, so the tab never reads as all clear', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.match(
      texts(harness, '.notice.warning')[0] ?? '',
      /1 crate was not checked for updates: nolock\./u,
    );

    const details = mount({ projectFilter: '', query: '', tab: 'installed' });
    details.app.handleMessage({ state: state(), type: 'state' });
    click(details, '[data-key="installed:nolock"]');
    details.app.handleMessage({
      details: { ...DETAILS, id: 'nolock' },
      requestId: 1,
      type: 'packageDetails',
    });

    assert.match(
      details.document.body.textContent ?? '',
      /Not checked for updates or vulnerabilities: No Cargo\.lock, so no installed version is known\./u,
    );
  });

  it('says what an empty Updates tab means: still checking, all up to date, or nothing could be checked', () => {
    const say = (overrides: Partial<PackageManagerState>): string => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: state(overrides), type: 'state' });
      return harness.document.querySelector('.content')?.textContent ?? '';
    };

    assert.match(
      say({ lookupInProgress: true, packages: [LOG] }),
      /Checking crates\.io for updates/u,
    );
    assert.match(say({ packages: [LOG] }), /All crates are up to date/u);
    assert.match(
      say({ packages: [LOG, UNCHECKED] }),
      /All the crates that could be checked are up to date/u,
    );
    assert.match(say({ packages: [UNCHECKED] }), /No crate could be checked for updates/u);
  });

  it('shows that crates.io is being asked on the lists, and not on Browse', () => {
    for (const [tab, shown] of [
      ['installed', true],
      ['updates', true],
      ['browse', false],
    ] as const) {
      const harness = mount({ projectFilter: '', query: '', tab });
      harness.app.handleMessage({ state: state({ lookupInProgress: true }), type: 'state' });

      assert.equal(
        /Checking crates\.io for updates/u.test(texts(harness, '.notice').join(' ')),
        shown,
        tab,
      );
    }
  });

  it('scopes Updates to the chosen project', () => {
    const harness = mount({ projectFilter: LIBRARY.uri, query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.equal(harness.document.querySelector('.package-list'), null);
    assert.match(
      harness.document.querySelector('.content')?.textContent ?? '',
      /not checked for updates: nolock\.All the crates that could be checked are up to date\.$/u,
    );
  });

  it('shows a crate’s update in its details beside the project that has it', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:rand"]');
    harness.app.handleMessage({
      details: { ...DETAILS, id: 'rand' },
      requestId: 1,
      type: 'packageDetails',
    });

    assert.match(
      harness.document.body.textContent ?? '',
      /Needs a new requirement: 0\.9\.2 is outside 0\.8/u,
    );
    assert.match(harness.document.body.textContent ?? '', /0\.10\.3 needs Rust 1\.85/u);
  });

  it('gives no disabled button a tooltip the view does not show, trusted or not', () => {
    let checked = 0;

    for (const trusted of [true, false]) {
      for (const id of ['serde', 'log', 'private-crate', 'rand', 'nolock']) {
        const harness = mount();
        harness.app.handleMessage({ state: state({ trusted }), type: 'state' });
        click(harness, `[data-key="installed:${id}"]`);
        harness.app.handleMessage({
          details: { ...DETAILS, id },
          requestId: 1,
          type: 'packageDetails',
        });
        checked += assertDisabledTitlesShown(
          harness.document.body,
          `${id}, trusted ${String(trusted)}`,
        );
      }
    }

    assert.ok(checked >= 20, `looked at ${String(checked)} disabled buttons`);
  });

  describe('vulnerabilities', () => {
    const install = (extra: Partial<PackageInstall>): PackageInstall => ({
      baseline: '0.1.45',
      informational: [],
      inherited: false,
      key: 'time',
      kind: 'runtime',
      optional: false,
      projectName: 'app',
      projectUri: APP.uri,
      requirement: '0.1',
      source: 'registry',
      vulnerabilities: [],
      yanked: false,
      ...extra,
    });
    const TIME: InstalledPackage = {
      highestSeverity: 'high',
      id: 'time',
      installs: [
        install({
          vulnerabilities: [
            {
              advisoryUrl: 'javascript:alert(1)',
              aliases: ['RUSTSEC-2020-0071'],
              cve: 'CVE-2020-26235',
              id: 'GHSA-wcg3-cvx6-7396',
              severity: 'high',
              title: '<img src=x onerror="alert(1)">',
            },
            {
              advisoryUrl: 'https://osv.dev/GHSA-low',
              aliases: [],
              id: 'GHSA-low',
              severity: 'low',
              title: 'A low one',
            },
          ],
        }),
      ],
      lookup: 'found',
    };
    const UNMAINTAINED: InstalledPackage = {
      id: 'atty',
      informational: 'Unmaintained: atty is unmaintained (RUSTSEC-2021-0145).',
      installs: [
        install({
          informational: [
            { id: 'RUSTSEC-2021-0145', kind: 'unmaintained', title: 'atty is unmaintained' },
          ],
          key: 'atty',
        }),
      ],
      lookup: 'found',
    };
    const NOT_CHECKED: InstalledPackage = {
      id: 'huge',
      installs: [install({ key: 'huge', vulnerabilityGap: 'OSV has more advisories than fit.' })],
      lookup: 'found',
    };
    const withTime = (overrides: Partial<PackageManagerState> = {}): PackageManagerState =>
      state({ packages: [TIME, UNMAINTAINED, NOT_CHECKED, LOG], ...overrides });

    it('lists only the crates with a vulnerability on Vulnerable, counts them, and marks the worst', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({ state: withTime(), type: 'state' });

      assert.deepEqual(texts(harness, '.package-name'), ['time']);
      assert.deepEqual(texts(harness, '.tab .count'), ['4', '1']);
      assert.match(
        harness.document
          .querySelector('.status-mark.vulnerable.high')
          ?.getAttribute('aria-label') ?? '',
        /2 known vulnerabilities, the most severe high/u,
      );
      assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
    });

    it('shows a banner on Installed and Updates that goes to Vulnerable, and not on Browse', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
      harness.app.handleMessage({ state: withTime(), type: 'state' });

      assert.match(
        harness.document.querySelector('.vulnerability-banner')?.textContent ?? '',
        /1 locked crate has known vulnerabilities/u,
      );
      assert.ok(harness.document.querySelector('.vulnerability-banner.severe'));
      click(harness, '[data-key="show-vulnerable"]');
      assert.deepEqual(texts(harness, '.package-name'), ['time']);

      const browse = mount({ projectFilter: '', query: '', tab: 'browse' });
      browse.app.handleMessage({ state: withTime(), type: 'state' });
      assert.equal(browse.document.querySelector('.vulnerability-banner'), null);
    });

    it('does not count an informational advisory as a vulnerability, and says it in words', () => {
      const only = mount({ projectFilter: '', query: '', tab: 'installed' });
      only.app.handleMessage({ state: state({ packages: [UNMAINTAINED] }), type: 'state' });

      assert.equal(only.document.querySelector('.vulnerability-banner'), null);
      assert.match(
        only.document.querySelector('.status-mark.deprecated')?.getAttribute('aria-label') ?? '',
        /Unmaintained: atty is unmaintained/u,
      );
    });

    it('lists the advisories behind a disclosure, as text, with only http(s) links', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({ state: withTime(), type: 'state' });
      click(harness, '[data-key="vulnerable:time"]');
      harness.app.handleMessage({
        details: { ...DETAILS, id: 'time' },
        requestId: 1,
        type: 'packageDetails',
      });

      assert.match(
        harness.document.body.textContent ?? '',
        /The locked version has known vulnerabilities\./u,
      );
      click(harness, '[data-key="advisories"]');
      assert.match(harness.document.body.textContent ?? '', /<img src=x onerror="alert\(1\)">/u);
      assert.match(harness.document.body.textContent ?? '', /CVE-2020-26235/u);
      assert.equal(harness.document.querySelector('img'), null);
      const hrefs = [...harness.document.querySelectorAll('a')].flatMap(
        (a) => a.getAttribute('href') ?? [],
      );

      assert.deepEqual(hrefs, [
        'https://osv.dev/GHSA-low',
        'https://github.com/serde-rs/serde',
        'https://serde.rs',
      ]);
    });

    it('names a crate it could not check, on Vulnerable and in its details, never as clear', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({ state: withTime(), type: 'state' });

      assert.match(
        texts(harness, '.notice.warning').join(' '),
        /1 crate was not checked for vulnerabilities: huge\./u,
      );
      assert.equal(texts(harness, '.package-name').includes('huge'), false);

      const installed = mount({ projectFilter: '', query: '', tab: 'installed' });
      installed.app.handleMessage({ state: withTime(), type: 'state' });
      assert.match(
        installed.document
          .querySelector('[data-key="installed:huge"] .status-mark.unchecked')
          ?.getAttribute('aria-label') ?? '',
        /Not checked for vulnerabilities: OSV has more advisories than fit\./u,
      );
    });

    it('says what an empty Vulnerable tab means: checking, clear, or nothing could be checked', () => {
      const say = (overrides: Partial<PackageManagerState>): string => {
        const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
        harness.app.handleMessage({ state: state(overrides), type: 'state' });
        return harness.document.body.textContent ?? '';
      };

      assert.match(
        say({ lookupInProgress: true, packages: [UNMAINTAINED] }),
        /Checking OSV for vulnerabilities\.\.\./u,
      );
      assert.match(
        say({ packages: [UNMAINTAINED] }),
        /No known vulnerabilities were reported for the locked crates\./u,
      );
      assert.match(
        say({ packages: [NOT_CHECKED] }),
        /No crate could be checked for vulnerabilities\./u,
      );
      assert.match(
        say({ packages: [UNMAINTAINED, NOT_CHECKED] }),
        /No known vulnerabilities in the crates that could be checked\./u,
      );
    });
  });

  describe('changes', () => {
    const lockUpdate: InstalledPackage = {
      id: 'log',
      installs: [
        {
          baseline: '0.4.1',
          informational: [],
          inherited: false,
          key: 'log',
          kind: 'runtime',
          optional: false,
          projectName: 'app',
          projectUri: APP.uri,
          requirement: '0.4',
          source: 'registry',
          updateRoute: 'lock',
          updateVersion: '0.4.9',
          vulnerabilities: [],
          yanked: false,
        },
      ],
      lookup: 'found',
      updateVersion: '0.4.9',
    };
    const inheritedRand: InstalledPackage = {
      ...UPDATABLE,
      installs: UPDATABLE.installs.map(({ lockUpdateVersion: _unused, ...entry }) => ({
        ...entry,
        inherited: true,
        requirementBlockedReason: 'Inherited from [workspace.dependencies]: edit it there.',
      })),
    };
    const open = (overrides: Partial<PackageManagerState>, tab = 'updates') => {
      const harness = mount({ projectFilter: '', query: '', tab: tab as 'updates' });
      harness.app.handleMessage({ state: state(overrides), type: 'state' });
      return harness;
    };
    const disabled = (harness: Harness, key: string): boolean | undefined =>
      harness.document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`)?.disabled;

    it('links an inherited dependency to its entry in the workspace root, where its requirement is changed', () => {
      const root: ProjectSummary = {
        ...APP,
        name: 'work (workspace)',
        relativePath: 'Cargo.toml',
        uri: 'file:///work/Cargo.toml',
      };
      const inherited = { ...APP, workspace: { name: root.name, uri: root.uri } };
      const harness = mount();
      harness.app.handleMessage({
        state: state({ packages: [inheritedRand], projects: [inherited, root] }),
        type: 'state',
      });
      click(harness, '[data-key="installed:rand"]');
      harness.app.handleMessage({
        details: { ...DETAILS, id: 'rand' },
        requestId: 1,
        type: 'packageDetails',
      });

      assert.match(
        harness.document.body.textContent ?? '',
        /rand is declared for the workspace in/u,
      );
      const link = [
        ...harness.document.querySelectorAll<HTMLButtonElement>('.project-note button'),
      ].find(
        (candidate) =>
          candidate.textContent === 'Cargo.toml' &&
          candidate.closest('.project-note')?.textContent?.startsWith('rand is declared'),
      );

      link?.click();
      assert.deepEqual(harness.posted.at(-1), {
        find: 'rand',
        type: 'openFile',
        uri: root.uri,
      });
    });

    it('offers to create a missing Cargo.lock, once for a workspace, and asks the host to', () => {
      const bare = (name: string, uri: string, extra: Partial<ProjectSummary> = {}) => ({
        ...LIBRARY,
        canCreateLock: true as const,
        name,
        uri,
        ...extra,
      });
      const root = bare('root', 'file:///work/Cargo.toml');
      const member = bare('member', 'file:///work/member/Cargo.toml', {
        workspace: { name: 'root', uri: root.uri },
      });
      const other = bare('other', 'file:///other/Cargo.toml');
      const harness = open({ projects: [root, member, other] }, 'installed');

      assert.equal(harness.document.querySelectorAll('[data-key^="create-lock:"]').length, 2);
      assert.match(harness.document.body.textContent ?? '', /root has no Cargo\.lock/u);
      assert.match(harness.document.body.textContent ?? '', /other has no Cargo\.lock/u);

      click(harness, '[data-key="create-lock:file:///other/Cargo.toml"]');
      assert.deepEqual(harness.posted.at(-1), {
        projectUris: ['file:///other/Cargo.toml'],
        type: 'createLockfile',
      });
    });

    it('does not offer it where a lock exists or could not be read, and waits like every change', () => {
      const unread: ProjectSummary = {
        ...LIBRARY,
        lock: { kind: 'unread', reason: 'version 9', relativePath: 'Cargo.lock' },
      };
      const none = open({ projects: [APP, unread] }, 'installed');
      const blocked = open(
        { projects: [{ ...LIBRARY, canCreateLock: true }], trusted: false },
        'installed',
      );

      assert.equal(none.document.querySelector('[data-key^="create-lock:"]'), null);
      assert.equal(disabled(blocked, `create-lock:${LIBRARY.uri}`), true);
    });

    it('offers Update on each row and Update all on the list, and sends what the host will check', () => {
      const harness = open({ packages: [lockUpdate, UPDATABLE] });

      assert.equal(disabled(harness, 'update:log'), false);
      assert.equal(disabled(harness, 'update:rand'), false);
      assert.equal(disabled(harness, 'update-all'), false);

      click(harness, '[data-key="update:rand"]');
      click(harness, '[data-key="update-all"]');

      assert.deepEqual(harness.posted.slice(-2), [
        { ids: ['rand'], lockOnly: false, projectUris: [APP.uri], type: 'updatePackages' },
        { ids: ['log', 'rand'], lockOnly: true, projectUris: [APP.uri], type: 'updatePackages' },
      ]);
    });

    describe('choosing updates and holding crates', () => {
      const heldLog: InstalledPackage = {
        ...lockUpdate,
        installs: lockUpdate.installs.map((install) => ({ ...install, held: 'here' as const })),
      };

      it('gives each row a tick box, and sends only the chosen crates with Update selected', () => {
        const harness = open({ packages: [lockUpdate, UPDATABLE] });
        const box = harness.document.querySelector<HTMLInputElement>('[data-key="select:rand"]');

        assert.equal(box?.getAttribute('aria-label'), 'Select rand');
        assert.equal(disabled(harness, 'update-selected'), true);
        assert.equal(
          harness.document.querySelector('[data-key="update-selected"]')?.textContent,
          'Update selected (0)',
        );

        click(harness, '[data-key="select:rand"]');
        assert.equal(
          harness.document.querySelector('[data-key="update-selected"]')?.textContent,
          'Update selected (1)',
        );
        click(harness, '[data-key="update-selected"]');

        assert.deepEqual(harness.posted.at(-1), {
          ids: ['rand'],
          lockOnly: true,
          projectUris: [APP.uri],
          type: 'updatePackages',
        });
      });

      it('chooses every choosable crate with Select all, and none again', () => {
        const harness = open({ packages: [lockUpdate, UPDATABLE] });

        click(harness, '[data-key="select-all"]');
        assert.equal(
          harness.document.querySelector('[data-key="update-selected"]')?.textContent,
          'Update selected (2)',
        );
        click(harness, '[data-key="select-all"]');
        assert.equal(
          harness.document.querySelector('[data-key="update-selected"]')?.textContent,
          'Update selected (0)',
        );
      });

      it('marks a held crate, gives it no tick box, and leaves it out of Update all and its own Update', () => {
        const harness = open({ packages: [heldLog, UPDATABLE] });

        assert.equal(harness.document.querySelector('[data-key="select:log"]'), null);
        assert.equal(
          harness.document.querySelector('[data-key="updates:log"] .badge.held')?.textContent,
          'Held',
        );
        assert.equal(disabled(harness, 'update:log'), true);
        assert.match(harness.document.body.textContent ?? '', /Held: Update all, Update selected/u);

        click(harness, '[data-key="update-all"]');
        assert.deepEqual(harness.posted.at(-1), {
          ids: ['rand'],
          lockOnly: true,
          projectUris: [APP.uri],
          type: 'updatePackages',
        });
      });

      it('holds and releases from the details, for the projects shown', () => {
        const harness = mount();
        harness.app.handleMessage({ state: state({ packages: [lockUpdate] }), type: 'state' });
        click(harness, '[data-key="installed:log"]');
        harness.document.querySelector<HTMLButtonElement>('[data-key="details-hold"]')?.focus();
        click(harness, '[data-key="details-hold"]');

        assert.deepEqual(harness.posted.at(-1), {
          held: true,
          id: 'log',
          projectUris: [APP.uri],
          type: 'setHold',
        });

        harness.app.handleMessage({ state: state({ packages: [heldLog] }), type: 'state' });
        assert.equal(
          harness.document.querySelector('[data-key="details-hold"]')?.textContent,
          'Release',
        );
        // One button by one key, so the redraw after holding keeps focus on it.
        assert.equal(
          (harness.document.activeElement as HTMLElement | null)?.dataset.key,
          'details-hold',
        );
        click(harness, '[data-key="details-hold"]');
        assert.deepEqual(harness.posted.at(-1), {
          held: false,
          id: 'log',
          projectUris: [APP.uri],
          type: 'setHold',
        });
      });
    });

    it('says in text why Update all leaves some updates, or has nothing to move', () => {
      const some = open({ packages: [lockUpdate, inheritedRand] });
      const none = open({ packages: [inheritedRand] });

      click(some, '[data-key="update-all-note"]');
      assert.match(
        some.document.body.textContent ?? '',
        /1 update needs a new requirement or cannot be changed, so Update all leaves it/u,
      );
      assert.equal(disabled(none, 'update-all'), true);
      click(none, '[data-key="update-all-note"]');
      assert.match(
        none.document.body.textContent ?? '',
        /every update here needs a new requirement/u,
      );
    });

    it('disables a row’s Update when its requirement cannot be written, and shows the reason on the row', () => {
      const harness = open({ packages: [inheritedRand] });

      assert.equal(disabled(harness, 'update:rand'), true);
      assert.match(
        texts(harness, '.row-note').join(' '),
        /Inherited from \[workspace\.dependencies\]: edit it there/u,
      );
    });

    it('disables every change, with the reason in text, in an untrusted workspace and without Cargo', () => {
      const untrusted = open({ packages: [lockUpdate], trusted: false });
      const noCargo = open({
        changesBlockedReason: 'Cargo was not found on the PATH. Install Cargo, or set cargoPath.',
        packages: [lockUpdate],
      });

      for (const harness of [untrusted, noCargo]) {
        assert.equal(disabled(harness, 'update:log'), true);
        assert.equal(disabled(harness, 'update-all'), true);
      }

      assert.match(untrusted.document.body.textContent ?? '', /Trust is also needed to install/u);
      assert.match(
        noCargo.document.body.textContent ?? '',
        /Changes are unavailable\. Cargo was not found on the PATH/u,
      );
    });

    it('waits while a change is running, and says which', () => {
      const harness = open({ operation: 'Updating log', packages: [lockUpdate] });

      assert.equal(disabled(harness, 'update:log'), true);
      assert.match(harness.document.body.textContent ?? '', /Updating log\.\.\./u);
    });

    it('installs the version being looked at where it is not already, and uninstalls from the chosen projects', () => {
      const harness = mount();
      harness.app.handleMessage({ state: state(), type: 'state' });
      openSerde(harness);

      assert.equal(disabled(harness, 'details-install'), false);
      click(harness, '[data-key="details-install"]');
      assert.deepEqual(harness.posted.at(-1), {
        id: 'serde',
        projectUris: [LIBRARY.uri],
        type: 'installPackage',
        version: '1.0.95',
      });

      click(harness, '[data-key="details-uninstall"]');
      assert.deepEqual(harness.posted.at(-1), {
        id: 'serde',
        projectUris: [APP.uri, LIBRARY.uri],
        type: 'uninstallPackage',
      });
    });

    it('does not offer a project the host said cannot be changed, and says why beside it', () => {
      const blocked: ProjectSummary = {
        ...APP,
        changeBlockedReason: 'No Cargo.lock: every Cargo command would create one.',
      };
      const harness = mount();
      harness.app.handleMessage({
        state: state({
          projects: [
            blocked,
            {
              ...LIBRARY,
              changeBlockedReason: 'No Cargo.lock: every Cargo command would create one.',
            },
          ],
        }),
        type: 'state',
      });
      openSerde(harness);

      assert.equal(disabled(harness, 'details-install'), true);
      assert.equal(disabled(harness, 'details-uninstall'), true);
      assert.match(
        harness.document.body.textContent ?? '',
        /every Cargo command would create one/u,
      );
    });
  });

  describe('consolidation', () => {
    const rand = (
      project: ProjectSummary,
      requirement: string,
      extra: Partial<PackageInstall> = {},
    ): PackageInstall => ({
      baseline: '0.8.5',
      informational: [],
      inherited: false,
      key: 'rand',
      kind: 'runtime',
      optional: false,
      projectName: project.name,
      projectUri: project.uri,
      requirement,
      source: 'registry',
      vulnerabilities: [],
      yanked: false,
      ...extra,
    });
    const move = { kind: 'move', requirement: '0.9' } as const;
    const RAND = (...installs: PackageInstall[]): InstalledPackage => ({
      consolidation: { kind: 'needed', requirement: '0.9' },
      id: 'rand',
      installs,
      lookup: 'found',
    });
    const open = (overrides: Partial<PackageManagerState>) => {
      const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
      harness.app.handleMessage({ state: state(overrides), type: 'state' });
      return harness;
    };
    const disabled = (harness: Harness, key: string): boolean | undefined =>
      harness.document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`)?.disabled;

    it('lists a crate declared differently, the requirements beside the one they would all take', () => {
      const harness = open({
        packages: [RAND(rand(APP, '0.8', { consolidation: move }), rand(LIBRARY, '0.9')), LOG],
      });

      assert.deepEqual(texts(harness, '.package-name'), ['rand']);
      assert.deepEqual(texts(harness, '.package-versions .version.current'), ['2 versions']);
      assert.match(
        harness.document
          .querySelector('.package-versions .version.current')
          ?.getAttribute('title') ?? '',
        /0\.8.*0\.9/su,
      );
      assert.deepEqual(texts(harness, '.package-versions .version.target'), ['0.9']);
      assert.deepEqual(texts(harness, '.tab .count').at(-1), '1');
    });

    it('moves one crate in the projects the host marked, and all of them from the heading', () => {
      const harness = open({
        packages: [RAND(rand(APP, '0.8', { consolidation: move }), rand(LIBRARY, '0.9'))],
      });

      click(harness, '[data-key="consolidate-package:rand"]');
      click(harness, '[data-key="consolidate-all"]');

      assert.deepEqual(harness.posted.slice(-2), [
        { ids: ['rand'], projectUris: [APP.uri], type: 'consolidatePackages' },
        { ids: ['rand'], projectUris: [APP.uri], type: 'consolidatePackages' },
      ]);
    });

    it('says why an install is held or cannot be changed, on its row and in the heading', () => {
      const held = {
        kind: 'hold',
        reason:
          'It is locked at 0.8.9, which 0.9 does not allow, so consolidating would downgrade it.',
      } as const;
      const some = open({
        packages: [
          RAND(
            rand(APP, '0.8', { consolidation: held }),
            rand(LIBRARY, '0.7', {
              consolidation: move,
              inherited: true,
              requirementBlockedReason: 'Inherited from [workspace.dependencies]: edit it there.',
            }),
            rand({ ...APP, name: 'c', uri: 'file:///work/c/Cargo.toml' }, '0.8', {
              consolidation: move,
            }),
          ),
        ],
        projects: [APP, LIBRARY, { ...APP, name: 'c', uri: 'file:///work/c/Cargo.toml' }],
      });

      assert.match(texts(some, '.row-note').join(' '), /locked at 0\.8\.9/u);
      assert.match(texts(some, '.row-note').join(' '), /edit it there/u);
      click(some, '[data-key="consolidate-all-note"]');
      assert.match(
        some.document.body.textContent ?? '',
        /2 projects are held back or cannot be changed, so Consolidate all leaves them/u,
      );
      assert.equal(disabled(some, 'consolidate-all'), false);
      click(some, '[data-key="consolidate-all"]');
      assert.deepEqual(some.posted.at(-1), {
        ids: ['rand'],
        projectUris: ['file:///work/c/Cargo.toml'],
        type: 'consolidatePackages',
      });
    });

    it('disables the buttons, with a reason in text, when nothing can move or nothing may change', () => {
      const stuck = open({
        packages: [
          RAND(
            rand(APP, '0.8', {
              consolidation: move,
              requirementBlockedReason: 'Renamed here (rand is rand2).',
            }),
          ),
        ],
      });
      const untrusted = open({
        packages: [RAND(rand(APP, '0.8', { consolidation: move }))],
        trusted: false,
      });

      assert.equal(disabled(stuck, 'consolidate-all'), true);
      assert.equal(disabled(stuck, 'consolidate-package:rand'), true);
      assert.match(
        stuck.document.body.textContent ?? '',
        /Consolidate all has nothing it can move/u,
      );
      assert.equal(disabled(untrusted, 'consolidate-all'), true);
      assert.match(untrusted.document.body.textContent ?? '', /Trust is also needed/u);
    });

    it('names a crate that was left out, and says what an empty tab means', () => {
      const left: InstalledPackage = {
        consolidation: { kind: 'unavailable', reason: 'It is a path or git dependency in app.' },
        id: 'rand',
        installs: [rand(APP, '0.8')],
        lookup: 'found',
      };
      const some = open({ packages: [left] });
      const none = open({ packages: [LOG] });

      assert.match(
        texts(some, '.notice.warning').join(' '),
        /rand: It is a path or git dependency in app\./u,
      );
      assert.match(
        some.document.body.textContent ?? '',
        /No crate that could be compared needs consolidating\./u,
      );
      assert.match(
        none.document.body.textContent ?? '',
        /No crate is declared with different requirements in different projects\./u,
      );
    });
  });

  it('says in a crate’s details which advisories an audit.toml ignores, as text', () => {
    const harness = mount();
    harness.app.handleMessage({
      state: state({
        packages: [
          {
            ...SERDE,
            ignoredNotice:
              'RUSTSEC-2020-0071 (<b>x</b>) is ignored by .cargo/audit.toml, so it is not counted as a vulnerability here.',
          },
        ],
      }),
      type: 'state',
    });
    openSerde(harness);

    assert.match(
      harness.document.body.textContent ?? '',
      /RUSTSEC-2020-0071 \(<b>x<\/b>\) is ignored by \.cargo\/audit\.toml/u,
    );
    assert.equal(harness.document.querySelector('b'), null, 'drawn as text');
  });

  describe('sources', () => {
    const CRATES_IO: RegistrySource = {
      key: 'crates-io',
      kind: 'crates.io',
      name: 'crates.io',
      origin: 'Built in',
      place: 'index.crates.io',
      providerSet: false,
      queried: true,
      role: 'default',
      tokenSet: false,
      usedBy: [],
    };
    const PRIVATE: RegistrySource = {
      file: { uri: 'file:///work/.cargo/config.toml' },
      key: 'registry:private:.cargo/config.toml',
      kind: 'sparse',
      name: 'private',
      origin: '.cargo/config.toml',
      place: 'registry.example.test',
      providerSet: true,
      queried: true,
      reason: 'Asked without a token: it is declared by the workspace.',
      role: 'registry',
      tokenSet: false,
      usedBy: ['app', 'library'],
    };
    const MINE: RegistrySource = {
      key: 'registry:mine:your own Cargo configuration',
      kind: 'sparse',
      name: 'mine',
      origin: 'your own Cargo configuration',
      place: 'mine.example.test',
      providerSet: false,
      queried: true,
      role: 'registry',
      tokenSet: true,
      usedBy: [],
      userFile: true,
    };
    const open = (sources: RegistrySource[]) => {
      const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
      harness.app.handleMessage({ state: state({ sources }), type: 'state' });
      return harness;
    };

    it('offers a Sources tab with no filters, and lists crates.io and each registry by name and host', () => {
      const harness = open([CRATES_IO, PRIVATE, MINE]);

      assert.ok(texts(harness, '.tab').some((label) => label.startsWith('Sources')));
      assert.deepEqual(texts(harness, '.source-name'), ['crates.io', 'private', 'mine']);
      assert.deepEqual(texts(harness, '.source-location'), [
        'crates.io · index.crates.io',
        'sparse index · registry.example.test',
        'sparse index · mine.example.test',
      ]);
      assert.equal(
        harness.document.querySelector('.search input')?.closest('[hidden]') !== null,
        true,
      );
    });

    it('says where each is declared, who uses it, why it is not asked, and that a provider is never run', () => {
      const origin = texts(open([CRATES_IO, PRIVATE]), '.source-origin');

      assert.equal(origin[0], 'Built in');
      assert.match(origin[1] ?? '', /Declared in \.cargo\/config\.toml/u);
      assert.deepEqual(texts(open([CRATES_IO, PRIVATE]), '.source-names'), [
        'Used by app, library',
      ]);
      assert.match(
        texts(open([CRATES_IO, MINE]), '.source-origin')[1] ?? '',
        /a token is set for it/u,
      );
      assert.match(origin[1] ?? '', /no token is sent to it|Asked without a token/u);
      assert.match(origin[1] ?? '', /credential provider is named, and this view never runs one/u);
    });

    it('opens a workspace file by the address the host listed, and the user’s own by a message of its own', () => {
      const harness = open([CRATES_IO, PRIVATE, MINE]);

      click(harness, `[data-key="source-open:${PRIVATE.key}"]`);
      click(harness, `[data-key="source-open:${MINE.key}"]`);

      assert.deepEqual(harness.posted.slice(-2), [
        { type: 'openFile', uri: 'file:///work/.cargo/config.toml' },
        { type: 'openUserConfig' },
      ]);
    });

    it('warns once, behind a button, that Open can show credentials, and only when there is an Open', () => {
      const withOpen = open([CRATES_IO, PRIVATE]);
      const without = open([CRATES_IO]);

      assert.ok(withOpen.document.querySelector('[data-key="source-files-note"]'));
      assert.equal(without.document.querySelector('[data-key="source-files-note"]'), null);
      click(withOpen, '[data-key="source-files-note"]');
      assert.match(
        withOpen.document.body.textContent ?? '',
        /A file like that can hold credentials, and opening it shows them/u,
      );
    });

    it('adds a registry to a workspace root it lists, and keeps no address it was given', () => {
      const ROOT: ProjectSummary = {
        lock: APP.lock,
        name: 'work (workspace)',
        notes: [],
        packages: [],
        relativePath: 'Cargo.toml',
        uri: 'file:///work/Cargo.toml',
      };
      // A root with a package of its own is its own workspace, and is offered too.
      const OWN_ROOT: ProjectSummary = {
        ...ROOT,
        name: 'other',
        uri: 'file:///other/Cargo.toml',
        workspace: { name: 'other', uri: 'file:///other/Cargo.toml' },
      };
      const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
      const secret = 'https://registry.example.test/PLANTED-S3CR3T/index/';

      harness.app.handleMessage({
        state: state({ projects: [APP, ROOT, OWN_ROOT], sources: [CRATES_IO] }),
        type: 'state',
      });
      click(harness, '[data-key="registry-add"]');
      const input = (key: string): HTMLInputElement =>
        harness.document.querySelector(`[data-key="${key}"]`) as HTMLInputElement;

      // Only the root is offered: a member's folder is not where a workspace's configuration goes.
      const options = [
        ...(harness.document.querySelector('[data-key="registry-add-root"]') as HTMLSelectElement)
          .options,
      ].map((option) => option.value);
      assert.deepEqual(options, ['', 'file:///work/Cargo.toml', 'file:///other/Cargo.toml']);
      const select = harness.document.querySelector(
        '[data-key="registry-add-root"]',
      ) as HTMLSelectElement;
      select.value = 'file:///work/Cargo.toml';
      select.dispatchEvent(
        new (harness.document.defaultView as unknown as typeof globalThis).Event('change'),
      );
      assert.equal(input('registry-add-submit').disabled, true);

      input('registry-add-name').value = 'corp';
      input('registry-add-name').dispatchEvent(
        new (harness.document.defaultView as unknown as typeof globalThis).Event('input'),
      );
      input('registry-add-address').value = ` ${secret} `;
      input('registry-add-address').dispatchEvent(
        new (harness.document.defaultView as unknown as typeof globalThis).Event('input'),
      );
      click(harness, '[data-key="registry-add-submit"]');

      assert.deepEqual(harness.posted.at(-1), {
        index: secret,
        name: 'corp',
        rootUri: 'file:///work/Cargo.toml',
        type: 'addRegistry',
      });
      assert.equal(harness.document.querySelector('[data-key="registry-add-address"]'), null);
      assert.ok(!harness.document.body.innerHTML.includes('PLANTED-S3CR3T'));
      click(harness, '[data-key="registry-add"]');
      assert.equal(input('registry-add-address').value, '', 'the form forgets the address');
    });

    it('offers Remove on a workspace file’s registry, disabled with the reason when it is in use', () => {
      const removable: RegistrySource = { ...PRIVATE, removable: true, usedBy: [] };
      const used: RegistrySource = {
        ...PRIVATE,
        key: 'registry:used:x',
        name: 'used',
        removable: true,
        removeBlockedReason: 'Used by app: Cargo would no longer find their dependencies on it.',
      };
      const harness = open([CRATES_IO, removable, used, MINE]);

      assert.equal(harness.document.querySelector(`[data-key="source-remove:${MINE.key}"]`), null);
      const blocked = harness.document.querySelector(
        `[data-key="source-remove:${used.key}"]`,
      ) as HTMLButtonElement;
      assert.equal(blocked.disabled, true);
      assert.match(texts(harness, '.source-origin')[2] ?? '', /Not removable here: Used by app/u);

      click(harness, `[data-key="source-remove:${removable.key}"]`);
      assert.deepEqual(harness.posted.at(-1), { key: removable.key, type: 'removeRegistry' });
    });

    it('does not offer to add or remove a registry until the workspace is trusted', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
      harness.app.handleMessage({
        state: state({
          sources: [CRATES_IO, { ...PRIVATE, removable: true, usedBy: [] }],
          trusted: false,
        }),
        type: 'state',
      });

      assert.equal(
        (harness.document.querySelector('[data-key="registry-add"]') as HTMLButtonElement).disabled,
        true,
      );
      assert.equal(
        (
          harness.document.querySelector(
            `[data-key="source-remove:${PRIVATE.key}"]`,
          ) as HTMLButtonElement
        ).disabled,
        true,
      );
    });

    it('shows crates.io as replaced, with the reason, in the row', () => {
      const replaced = open([
        {
          ...CRATES_IO,
          queried: false,
          reason: 'crates.io is replaced by the source `mirror`.',
          replacedBy: 'mirror',
        },
      ]);

      assert.match(texts(replaced, '.source-origin')[0] ?? '', /replaced by the source `mirror`/u);
    });

    it('draws registry text as text, whatever a name says', () => {
      const harness = open([{ ...PRIVATE, name: '<img src=x onerror="alert(1)">' }]);

      assert.equal(harness.document.querySelector('img'), null);
      assert.match(texts(harness, '.source-name')[0] ?? '', /<img src=x/u);
    });
  });
});
