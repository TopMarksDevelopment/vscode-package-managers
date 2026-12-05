import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
/** What the host says while Dart has not been found, as an example of a reason changes are off. */
const READ_ONLY = 'Dart was not found on the PATH. Set topMarksDartPackageManager.dartPath.';
import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  DartSource,
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  ProjectSummary,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { PackageManagerApp } from '../webview/app';

const APP: ProjectSummary = {
  environment: { flutter: '>=3.27.0', sdk: '^3.6.0' },
  flutter: true,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: 'pubspec.lock' },
  name: 'app',
  notes: [],
  packages: [],
  relativePath: 'app/pubspec.yaml',
  uri: 'file:///work/app/pubspec.yaml',
  workspace: { name: '_', uri: 'file:///work/pubspec.yaml' },
};
const LIBRARY: ProjectSummary = {
  environment: { sdk: '^3.6.0' },
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'none' },
  name: 'library',
  notes: ['Its dependencies has 1 name that is not a valid package name, which pub refuses.'],
  packages: [],
  relativePath: 'library/pubspec.yaml',
  uri: 'file:///work/library/pubspec.yaml',
};

const install = (overrides: Partial<PackageInstall>): PackageInstall => ({
  notes: [],
  overridden: false,
  projectName: APP.name,
  projectUri: APP.uri,
  repository: 'pub.dev',
  retracted: false,
  section: 'dependencies',
  source: 'hosted',
  vulnerabilities: [],
  ...overrides,
});

const DIO: InstalledPackage = {
  description: '<img src=x onerror="alert(1)">',
  id: 'dio',
  installs: [
    install({ constraint: '^5.4.0', locked: '5.4.2', retracted: true }),
    install({
      constraint: '^5.0.0',
      projectName: LIBRARY.name,
      projectUri: LIBRARY.uri,
      section: 'dev_dependencies',
    }),
  ],
  lookup: 'found',
  name: 'dio',
  retracted: 'Retracted: 5.4.2 in app (<b>broken</b>).',
};
const FLUTTER: InstalledPackage = {
  id: 'flutter',
  installs: [
    install({
      sdk: 'flutter',
      skippedReason: 'A package of the flutter SDK moves with the SDK and is not looked up.',
      source: 'sdk',
    }),
  ],
  lookup: 'skipped',
  lookupMessage: 'A package of the flutter SDK moves with the SDK and is not looked up.',
  name: 'flutter',
};
const PRIVATE: InstalledPackage = {
  id: 'corp_thing',
  installs: [
    install({
      constraint: '^2.0.0',
      locked: '2.0.0',
      notes: [
        'Overridden in dependency_overrides: the override, not the constraint, decides the version.',
      ],
      overridden: true,
      repository: 'corp.example',
    }),
  ],
  lookup: 'failed',
  lookupMessage: 'corp.example asks for a token for corp_thing (401); this version sends none.',
  name: 'corp_thing',
};

const SOURCES: readonly DartSource[] = [
  {
    key: 'default',
    kind: 'default',
    name: 'pub.dev',
    origin: 'Built in, as PUB_HOSTED_URL is not set',
    queried: true,
    token: 'No token: your pub-tokens.json has none for this address',
    usedBy: ['app'],
  },
  {
    key: 'a1b2',
    kind: 'hosted',
    name: 'corp.example',
    origin: 'A hosted: address in a pubspec',
    queried: true,
    token: 'A token from CORP_TOKEN is sent to it',
    usedBy: ['app', 'library'],
  },
  {
    key: 'tokens',
    kind: 'tokens',
    name: 'pub-tokens.json',
    origin: 'Your own Dart configuration folder, where dart pub token add writes',
    queried: true,
    reason: '<b>2 entries</b> read',
    usedBy: [],
  },
];

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    changesBlockedReason: READ_ONLY,
    defaultRepository: { host: 'pub.dev', origin: 'pub.dev' },
    includePrerelease: false,
    lookupInProgress: false,
    packages: [DIO, FLUTTER, PRIVATE],
    projects: [APP, LIBRARY],
    sources: SOURCES,
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

const DETAILS: PackageDetails = {
  description: 'An HTTP client <script>alert(1)</script>',
  id: 'dio',
  links: [
    { label: 'pub.dev', url: 'https://pub.dev/packages/dio' },
    { label: 'Evil', url: 'javascript:alert(1)' },
  ],
  name: 'dio',
  notes: [],
  repository: 'pub.dev',
  score: {
    downloads30Days: 1234,
    grantedPoints: 150,
    likes: 8000,
    maxPoints: 160,
    tags: ['sdk:flutter'],
  },
  selected: {
    published: '2024-03-02T10:00:00Z',
    retracted: true,
    sdk: '>=2.18.0 <4.0.0',
    version: '5.4.2',
  },
  versions: [
    { prerelease: true, retracted: false, version: '6.0.0-dev.1' },
    { prerelease: false, retracted: false, version: '5.4.3' },
    { prerelease: false, retracted: true, version: '5.4.2' },
    { prerelease: false, retracted: false, version: '5.0.0' },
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

describe('Dart PackageManagerApp', () => {
  it('offers the tabs this version has, and counts the packages of each that has any', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(
      texts(harness, '.tab').map((label) => label.replace(/\d+$/u, '')),
      ['Browse', 'Installed', 'Vulnerable', 'Updates', 'Consolidate', 'Sources'],
    );
    assert.deepEqual(texts(harness, '.tab .count'), ['3']);
  });

  it('shows each package with its versions and what else is true of it, a repository’s words as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['dio', 'flutter', 'corp_thing']);
    assert.deepEqual(texts(harness, '.package-versions .version.current'), [
      '2 versions',
      'Flutter SDK',
      '2.0.0',
    ]);
    assert.equal(harness.document.querySelector('.package-row img'), null);
    assert.equal(harness.document.querySelector('.package-row b'), null);
    assert.match(texts(harness, '.row-note').join(' | '), /dev/u);
    assert.match(texts(harness, '.row-note').join(' | '), /Flutter SDK/u);
    assert.match(texts(harness, '.row-note').join(' | '), /overridden · from corp\.example/u);
    assert.match(
      harness.document.querySelector('.status-mark.issue')?.getAttribute('title') ?? '',
      /asks for a token/u,
    );
  });

  it('scopes the list to the chosen project, and filters by name', () => {
    const scoped = mount({ projectFilter: LIBRARY.uri, query: '', tab: 'installed' });
    scoped.app.handleMessage({ state: state(), type: 'state' });
    assert.deepEqual(texts(scoped, '.package-name'), ['dio']);
    assert.deepEqual(texts(scoped, '.package-versions .version.current'), ['^5.0.0']);

    const filtered = mount({ projectFilter: '', query: 'CORP', tab: 'installed' });
    filtered.app.handleMessage({ state: state(), type: 'state' });
    assert.deepEqual(texts(filtered, '.package-name'), ['corp_thing']);
  });

  it('says when no project was found, and what an untrusted workspace gets', () => {
    const none = mount();
    none.app.handleMessage({ state: state({ packages: [], projects: [] }), type: 'state' });
    assert.match(none.document.body.textContent ?? '', /No pubspec\.yaml with a name was found/u);

    const untrusted = mount();
    untrusted.app.handleMessage({ state: state({ trusted: false }), type: 'state' });
    assert.match(texts(untrusted, '.notice').join(' '), /only the default repository is asked/u);
  });

  describe('Browse', () => {
    it('says what it searches, and asks nothing until something is typed', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.match(harness.document.body.textContent ?? '', /pub\.dev’s most used packages/u);
      assert.deepEqual(harness.posted, []);

      const mirror = mount({ projectFilter: '', query: '', tab: 'browse' });
      mirror.app.handleMessage({
        state: state({ defaultRepository: { host: 'mirror.example', origin: 'environment' } }),
        type: 'state',
      });
      assert.match(mirror.document.body.textContent ?? '', /on mirror\.example.*no search/u);
    });

    it('searches, lists what is found with its notes, and loads more', () => {
      const harness = mount({ projectFilter: '', query: 'di', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.deepEqual(harness.posted.at(-1), {
        query: 'di',
        requestId: 1,
        skip: 0,
        type: 'search',
      });
      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: true,
        notes: ['Names are searched on this machine.'],
        requestId: 1,
        results: [
          { id: 'dio', installedProjects: ['app'], installedVersions: ['5.4.2'], latest: '5.11.1' },
          { id: 'dio_web_adapter', installedProjects: [], installedVersions: [] },
        ],
        type: 'searchResults',
      });

      assert.deepEqual(texts(harness, '.package-name'), ['dio', 'dio_web_adapter']);
      assert.match(texts(harness, '.row-note')[0] ?? '', /latest 5\.11\.1/u);
      assert.match(harness.document.body.textContent ?? '', /searched on this machine/u);
      click(harness, '[data-key="load-more"]');
      assert.deepEqual(harness.posted.at(-1), {
        query: 'di',
        requestId: 2,
        skip: 2,
        type: 'search',
      });
    });

    it('says nothing was found, and shows an error it was given', () => {
      const harness = mount({ projectFilter: '', query: 'nothing', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      harness.app.handleMessage({
        append: false,
        errors: ['pub.dev’s package names could not be read: offline'],
        hasMore: false,
        notes: [],
        requestId: 1,
        results: [],
        type: 'searchResults',
      });

      assert.match(harness.document.body.textContent ?? '', /No package was found/u);
      assert.match(texts(harness, '.notice.error')[0] ?? '', /could not be read/u);
    });
  });

  it('opens a package on the version a project locked and shows its details as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    open(harness, 'dio');

    assert.deepEqual(harness.posted.at(-1), {
      id: 'dio',
      requestId: 1,
      type: 'loadPackageDetails',
      version: '5.4.2',
    });
    assert.equal(harness.document.querySelector('.details script'), null);
    assert.match(harness.document.body.textContent ?? '', /<script>alert\(1\)<\/script>/u);
    assert.match(harness.document.body.textContent ?? '', /5\.4\.2 is retracted/u);
    assert.match(harness.document.body.textContent ?? '', /150 of 160/u);
    assert.match(harness.document.body.textContent ?? '', />=2\.18\.0 <4\.0\.0/u);
    assert.equal(harness.document.querySelector('a[href^="javascript"]'), null);
    assert.deepEqual(
      [...harness.document.querySelectorAll('.version-picker option')].map(
        (option) => option.textContent,
      ),
      ['5.4.3', '5.4.2 (locked, retracted)', '5.0.0'],
    );
  });

  it('offers Install and Uninstall disabled, with the reason in text, in every state', () => {
    for (const current of [state(), state({ trusted: false })]) {
      const harness = mount();
      harness.app.handleMessage({ state: current, type: 'state' });
      assertDisabledTitlesShown(harness.document.body, 'list');
      open(harness, 'dio');
      const buttons = [...harness.document.querySelectorAll('.details button')].filter((element) =>
        /Install|Uninstall/u.test(element.textContent ?? ''),
      );

      assert.ok(buttons.length > 0);
      assert.ok(buttons.every((element) => (element as HTMLButtonElement).disabled));
      assertDisabledTitlesShown(harness.document.body, 'details');
    }
  });

  it('names each project’s workspace, Flutter and notes in the details', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    open(harness, 'dio');
    const text = harness.document.querySelector('.details')?.textContent ?? '';

    assert.match(text, /A member of the workspace _\./u);
    assert.match(text, /A Flutter project\./u);
    assert.match(text, /\^5\.4\.0 → 5\.4\.2/u);
    assert.match(text, /\^5\.0\.0 \(dev\)/u);
  });
});

const ADVISORY = {
  advisoryUrl: 'https://osv.dev/vulnerability/GHSA-4rgh-jx4f-qfcq',
  aliases: ['CVE-2020-35669'],
  cve: 'CVE-2020-35669',
  id: 'GHSA-4rgh-jx4f-qfcq',
  severity: 'moderate' as const,
  title: '<img src=x onerror="alert(1)"> http has an issue',
};
const HTTP: InstalledPackage = {
  highestSeverity: 'moderate',
  id: 'http',
  installs: [
    install({
      constraint: '^0.13.0',
      lockUpdateVersion: '0.13.6',
      locked: '0.13.0',
      updateNote:
        '1.6.0 is outside ^0.13.0: this changes the constraint to ^1.6.0. The lock can still move to 0.13.6 within it.',
      updateRoute: 'past',
      updateVersion: '1.6.0',
      vulnerabilities: [ADVISORY],
    }),
    install({
      constraint: '^1.2.0',
      projectName: LIBRARY.name,
      projectUri: LIBRARY.uri,
      updateGap: 'No version is locked, so there is nothing to compare.',
      vulnerabilityGap: 'No version is locked, so there is nothing to compare.',
    }),
  ],
  lookup: 'found',
  name: 'http',
  updateVersion: '1.6.0',
};
const HELD: InstalledPackage = {
  id: 'held',
  installs: [
    install({
      constraint: '^1.0.0',
      heldBack: '2.0.0 needs Dart ^3.8.0, and this project declares ^3.6.0.',
      locked: '1.0.0',
      updateRoute: 'within',
      updateVersion: '1.1.0',
    }),
  ],
  lookup: 'found',
  name: 'held',
  updateVersion: '1.1.0',
};
const GAPPED: InstalledPackage = {
  id: 'gapped',
  installs: [
    install({
      constraint: '^1.0.0',
      skippedReason: 'A git dependency is not looked up.',
      source: 'git',
      updateGap: 'A git dependency is not looked up.',
      vulnerabilityGap: 'A git dependency is not looked up.',
    }),
  ],
  lookup: 'skipped',
  name: 'gapped',
};
const checked = (...packages: InstalledPackage[]): PackageManagerState => state({ packages });

describe('the Sources tab', () => {
  it('lists the repositories and the token file read-only, as text, with no toolbar or Open', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.source-name'), [
      'pub.dev',
      'corp.example',
      'pub-tokens.json',
    ]);
    assert.deepEqual(texts(harness, '.source-location'), [
      'Default repository · asked',
      'Hosted repository · asked',
      'Token file',
    ]);
    assert.match(texts(harness, '.source-origin')[1] ?? '', /A token from CORP_TOKEN/u);
    assert.deepEqual(texts(harness, '.source-names'), ['Used by app', 'Used by app, library']);
    assert.match(texts(harness, '.source-origin')[2] ?? '', /<b>2 entries<\/b>/u);
    assert.equal(harness.document.querySelector('.source b'), null);
    assert.equal(harness.document.querySelectorAll('.source button').length, 0);
    assert.equal(
      (harness.document.querySelector('.toolbar') as HTMLElement | null)?.hidden ?? true,
      true,
    );
  });
});

describe('the Vulnerable and Updates tabs', () => {
  it('counts the packages of each, and lists only the installs with an advisory under Vulnerable', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
    harness.app.handleMessage({ state: checked(HTTP, HELD, GAPPED), type: 'state' });

    assert.deepEqual(texts(harness, '.tab .count'), ['3', '1', '2']);
    assert.deepEqual(texts(harness, '.package-name'), ['http']);
    assert.ok(harness.document.querySelector('.status-mark.vulnerable.moderate'));
    // The install of the library has no lock and so no advisory: only what is affected is listed.
    assert.deepEqual(texts(harness, '.package-versions .version.current'), ['0.13.0']);
  });

  it('shows an advisory’s words as text, never as markup', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
    harness.app.handleMessage({ state: checked(HTTP), type: 'state' });
    click(harness, '[data-key="installed:http"]');
    const request = harness.posted.at(-1);

    harness.app.handleMessage({
      details: { ...DETAILS, id: 'http', name: 'http' },
      requestId: request?.type === 'loadPackageDetails' ? request.requestId : -1,
      type: 'packageDetails',
    });
    click(harness, '[data-key="advisories"]');

    assert.equal(harness.document.querySelector('.details img'), null);
    assert.match(harness.document.querySelector('.details')?.textContent ?? '', /<img src=x/u);
    assert.deepEqual(
      [...harness.document.querySelectorAll('.details a')].map((a) => a.getAttribute('href')),
      [
        'https://osv.dev/vulnerability/GHSA-4rgh-jx4f-qfcq',
        'https://pub.dev/packages/dio',
        null,
      ].filter((href) => href !== null),
    );
  });

  it('says on the other tabs that a package has an advisory, and the banner shows the tab', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
    harness.app.handleMessage({ state: checked(HTTP), type: 'state' });

    assert.match(
      texts(harness, '.vulnerability-banner')[0] ?? '',
      /1 package has known vulnerabilities\./u,
    );
    assert.equal(harness.document.querySelector('.vulnerability-banner.severe'), null);
    click(harness, '[data-key="show-vulnerable"]');
    assert.deepEqual(texts(harness, '.package-name'), ['http']);
    assert.equal(harness.document.querySelector('.vulnerability-banner'), null);

    const browse = mount({ projectFilter: '', query: '', tab: 'browse' });
    browse.app.handleMessage({ state: checked(HTTP), type: 'state' });
    assert.equal(browse.document.querySelector('.vulnerability-banner'), null);
  });

  it('names what could not be checked, so the tab never reads as clean for it', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
    harness.app.handleMessage({ state: checked(HTTP, GAPPED), type: 'state' });
    const text = harness.document.body.textContent ?? '';

    assert.match(
      text,
      /checked for vulnerabilities in some projects and not in others\. Not checked: http in library/u,
    );
    assert.match(
      text,
      /1 package was not checked for vulnerabilities: gapped\. A git dependency is not looked up\./u,
    );
  });

  it('says no package could be checked, and not that none is vulnerable, when none was', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
    harness.app.handleMessage({ state: checked(GAPPED), type: 'state' });
    const text = harness.document.body.textContent ?? '';

    assert.match(text, /No package could be checked for vulnerabilities\./u);
    assert.doesNotMatch(text, /No known vulnerabilities/u);
  });

  it('says it is still asking while lookups run, and that nothing is known only when they are done', () => {
    const asking = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
    asking.app.handleMessage({ state: state({ lookupInProgress: true }), type: 'state' });
    assert.match(asking.document.body.textContent ?? '', /Checking OSV for vulnerabilities/u);

    const updates = mount({ projectFilter: '', query: '', tab: 'updates' });
    updates.app.handleMessage({ state: state({ lookupInProgress: true }), type: 'state' });
    assert.match(updates.document.body.textContent ?? '', /Checking the repositories for updates/u);

    const done = mount({ projectFilter: '', query: '', tab: 'updates' });
    done.app.handleMessage({ state: state(), type: 'state' });
    assert.match(done.document.body.textContent ?? '', /All packages are up to date\./u);
  });

  it('lists each update with the version it moves to, how, and what was held back', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: checked(HTTP, HELD), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['http', 'held']);
    assert.deepEqual(texts(harness, '.version.target'), ['1.6.0', '1.1.0']);
    assert.match(texts(harness, '.row-note')[0] ?? '', /changes the constraint to \^1\.6\.0/u);
    assert.match(texts(harness, '.row-note')[1] ?? '', /needs Dart \^3\.8\.0/u);
    assert.match(texts(harness, '.list-heading')[0] ?? '', /2 updates/u);
  });

  it('offers Update and Update all disabled, with the reason on screen, and posts no change', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: checked(HTTP), type: 'state' });
    const buttons = [
      ...harness.document.querySelectorAll<HTMLButtonElement>(
        '.row-action, [data-key="update-all"]',
      ),
    ];

    assert.ok(buttons.length >= 2);
    assert.ok(buttons.every((element) => element.disabled));
    assert.match(harness.document.body.textContent ?? '', /Dart was not found/u);
    assertDisabledTitlesShown(harness.document.body, 'list');
    buttons.forEach((element) => element.click());
    assert.deepEqual(
      harness.posted.filter((message) => message.type === 'installPackage'),
      [],
    );
  });

  it('opens a package from Updates on the version it would move to', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: checked(HTTP), type: 'state' });
    click(harness, '[data-key="updates:http"]');

    assert.deepEqual(harness.posted.at(-1), {
      id: 'http',
      requestId: 1,
      type: 'loadPackageDetails',
      version: '1.6.0',
    });
  });

  it('does not count a package of an SDK as unchecked for updates, since it moves with the SDK', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: checked(FLUTTER), type: 'state' });

    assert.doesNotMatch(harness.document.body.textContent ?? '', /not checked for updates/u);
  });
});

describe('changes, once they can be made', () => {
  const writable = (...packages: InstalledPackage[]): PackageManagerState => {
    const { changesBlockedReason: _blocked, ...rest } = state({ packages });

    return rest;
  };
  const GAMMA: InstalledPackage = {
    id: 'gamma',
    installs: [
      install({
        constraint: '^1.0.0',
        locked: '1.0.0',
        updateRoute: 'within',
        updateVersion: '1.5.0',
      }),
    ],
    lookup: 'found',
    name: 'gamma',
    updateVersion: '1.5.0',
  };

  it('posts a row’s own Update, which may write ^version past the constraint', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: writable(HTTP), type: 'state' });
    click(harness, '.package-row .row-action');

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['http'],
      lockOnly: false,
      projectUris: [APP.uri],
      type: 'updatePackages',
    });
  });

  it('posts Update all as within the constraint only, for the projects whose lock can move', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: writable(HTTP, GAMMA), type: 'state' });
    click(harness, '[data-key="update-all"]');

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['http', 'gamma'],
      lockOnly: true,
      projectUris: [APP.uri],
      type: 'updatePackages',
    });
  });

  it('sends only the chosen packages with Update selected, and leaves a held one out', () => {
    const heldGamma: InstalledPackage = {
      ...GAMMA,
      installs: GAMMA.installs.map((entry) => ({ ...entry, held: 'shared' as const })),
    };
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: writable(HTTP, GAMMA), type: 'state' });
    click(harness, '[data-key="select:gamma"]');
    click(harness, '[data-key="update-selected"]');

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['gamma'],
      lockOnly: true,
      projectUris: [APP.uri],
      type: 'updatePackages',
    });

    harness.app.handleMessage({ state: writable(HTTP, heldGamma), type: 'state' });
    assert.equal(harness.document.querySelector('[data-key="select:gamma"]'), null);
    assert.match(
      harness.document.body.textContent ?? '',
      /Held with a project that shares its lock or version file/u,
    );
    click(harness, '[data-key="update-all"]');
    assert.deepEqual(harness.posted.at(-1), {
      ids: ['http'],
      lockOnly: true,
      projectUris: [APP.uri],
      type: 'updatePackages',
    });
  });

  it('says why Update all has nothing to move when every update is past its constraint', () => {
    const past: InstalledPackage = {
      ...GAMMA,
      installs: [
        install({
          constraint: '^1.0.0',
          locked: '1.5.0',
          updateRoute: 'past',
          updateVersion: '2.0.0',
        }),
      ],
      updateVersion: '2.0.0',
    };
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: writable(past), type: 'state' });
    const updateAll = harness.document.querySelector<HTMLButtonElement>('[data-key="update-all"]');

    assert.equal(updateAll?.disabled, true);
    assert.ok(harness.document.querySelector('[aria-label="Why Update all has nothing to move"]'));
    assertDisabledTitlesShown(harness.document.body, 'list');
  });

  it('turns Update off on a row whose lock no longer matches its pubspec, with the reason', () => {
    const stale = 'pubspec.lock does not match the pubspec: it still records gone.';
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({
      state: { ...writable(GAMMA), projects: [{ ...APP, lockStale: stale }, LIBRARY] },
      type: 'state',
    });

    assert.equal(
      harness.document.querySelector<HTMLButtonElement>('.package-row .row-action')?.disabled,
      true,
    );
    assert.match(texts(harness, '.row-note').join(' '), /does not match the pubspec/u);
  });

  it('lists what Consolidate would move and hold, and posts the projects it can move', () => {
    const alpha: InstalledPackage = {
      consolidation: { kind: 'needed', version: '2.1.0' },
      id: 'alpha',
      installs: [
        install({ constraint: '^2.0.0', locked: '2.1.0' }),
        install({
          consolidation: { kind: 'move', version: '2.1.0', via: 'add' },
          constraint: '^1.0.0',
          locked: '1.5.0',
          projectName: LIBRARY.name,
          projectUri: LIBRARY.uri,
        }),
      ],
      lookup: 'found',
      name: 'alpha',
    };
    const beta: InstalledPackage = {
      consolidation: {
        kind: 'unavailable',
        reason: 'Projects take it from different repositories.',
      },
      id: 'beta',
      installs: [install({ locked: '1.0.0' })],
      lookup: 'found',
      name: 'beta',
    };
    const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
    harness.app.handleMessage({ state: writable(alpha, beta), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['alpha']);
    assert.match(
      harness.document.body.textContent ?? '',
      /beta: Projects take it from different repositories/u,
    );
    click(harness, '[data-key="consolidate-package:alpha"]');
    assert.deepEqual(harness.posted.at(-1), {
      ids: ['alpha'],
      projectUris: [LIBRARY.uri],
      type: 'consolidatePackages',
    });
  });

  it('turns every change off while one is under way, and says which', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({
      state: { ...writable(GAMMA), operation: 'Updating gamma' },
      type: 'state',
    });

    assert.equal(
      harness.document.querySelector<HTMLButtonElement>('[data-key="update-all"]')?.disabled,
      true,
    );
    assert.match(harness.document.body.textContent ?? '', /Updating gamma/u);
  });
});
