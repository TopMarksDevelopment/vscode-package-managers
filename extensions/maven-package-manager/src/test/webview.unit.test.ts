import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  PackageInstall,
  PackageManagerState,
  ProjectSummary,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { DIRECT_ONLY, PackageManagerApp, UNTRUSTED } from '../webview/app';

const ROOT: ProjectSummary = {
  coordinates: 'org.example.ws:root:1.0',
  name: 'root',
  notes: [],
  packaging: 'pom',
  relativePath: 'pom.xml',
  uri: 'file:///work/pom.xml',
};
const LIB: ProjectSummary = {
  aggregator: 'root',
  coordinates: 'org.example.ws:lib:1.0',
  name: 'lib',
  notes: [],
  packaging: 'jar',
  relativePath: 'lib/pom.xml',
  uri: 'file:///work/lib/pom.xml',
};
const BROKEN: ProjectSummary = {
  name: 'broken',
  notes: [],
  packaging: 'jar',
  problem: 'It has a document type declaration, which is not read.',
  relativePath: 'broken/pom.xml',
  uri: 'file:///work/broken/pom.xml',
};

/** An override of `undefined` leaves the field out, as the host does. */
const install = (overrides: {
  readonly [Key in keyof PackageInstall]?: PackageInstall[Key] | undefined;
}): PackageInstall =>
  Object.fromEntries(
    Object.entries({ ...BASE, ...overrides }).filter(([, value]) => value !== undefined),
  ) as unknown as PackageInstall;

const BASE: PackageInstall = {
  declaredAt: { label: 'lib/pom.xml', line: 13, uri: LIB.uri },
  optional: false,
  origin: {
    kind: 'literal',
    place: { label: 'lib/pom.xml', line: 13, uri: LIB.uri },
    summary: 'Written in lib/pom.xml line 13',
  },
  projectName: LIB.name,
  projectUri: LIB.uri,
  scope: 'compile',
  version: '1.0',
  vulnerabilities: [],
};

const GUAVA: InstalledPackage = {
  artifactId: 'guava',
  groupId: 'com.google.guava',
  id: 'com.google.guava:guava',
  installs: [
    install({
      origin: {
        kind: 'property',
        place: { label: 'pom.xml', line: 20, uri: ROOT.uri },
        summary: 'Property guava.version, set in pom.xml line 20',
      },
      updateVersion: '33.8.0-jre',
      version: '31.1-jre',
      written: '${guava.version}',
    }),
  ],
  lookup: 'found',
  updateVersion: '33.8.0-jre',
};
const LOG4J: InstalledPackage = {
  artifactId: 'log4j-core',
  groupId: 'org.apache.logging.log4j',
  highestSeverity: 'critical',
  id: 'org.apache.logging.log4j:log4j-core',
  installs: [
    install({
      version: '2.14.1',
      vulnerabilities: [
        {
          advisoryUrl: 'https://github.com/advisories/GHSA-jfh8-c2jp-5v3q',
          aliases: ['CVE-2021-44228'],
          cve: 'CVE-2021-44228',
          id: 'GHSA-jfh8-c2jp-5v3q',
          severity: 'critical',
          title: 'Remote code injection in Log4j',
        },
      ],
    }),
  ],
  lookup: 'found',
};
const INTERNAL: InstalledPackage = {
  artifactId: 'internal',
  groupId: 'com.corp',
  id: 'com.corp:internal',
  installs: [
    install({
      updateGap: 'It is a project of this workspace, so its name is not sent to Maven Central.',
      version: '1.2.0',
      vulnerabilityGap:
        'It is a project of this workspace, so its name is not sent to Maven Central. Nothing about it is sent to the advisory database either.',
    }),
  ],
  lookup: 'skipped',
  lookupMessage: 'It is a project of this workspace, so its name is not sent to Maven Central.',
};
const ZETA: InstalledPackage = {
  artifactId: 'zeta<img src=x onerror=alert(1)>',
  groupId: 'org.example.lib',
  id: 'org.example.lib:zeta<img src=x onerror=alert(1)>',
  lookup: 'notAsked',
  installs: [
    install({
      origin: {
        kind: 'managed',
        place: { label: 'org.example.remote:company-parent:4', line: 8 },
        summary: 'Managed in the parent org.example.remote:company-parent:4 (from Maven Central)',
      },
      version: '1.0-company',
    }),
    install({
      declaredAt: { label: 'pom.xml', line: 30, uri: ROOT.uri },
      inheritedFrom: { label: 'pom.xml', line: 30, uri: ROOT.uri },
      origin: { kind: 'unknown', summary: 'Not known.' },
      problem: '${nope} is not set in any POM read.',
      profile: 'in profile ci (when the property ci is set)',
      projectName: ROOT.name,
      projectUri: ROOT.uri,
      scope: 'test',
      version: undefined,
      written: '${nope}',
    }),
  ],
};

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    includePrerelease: false,
    lookupInProgress: false,
    lookupPlace: 'Maven Central',
    packages: [GUAVA, ZETA],
    projects: [LIB, ROOT, BROKEN],
    sources: [],
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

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
  const app = new PackageManagerApp(dom.window.document.getElementById('app') as HTMLElement, {
    getState: () => persisted,
    post: (message) => {
      if (message.type !== 'filtersState') {
        posted.push(message);
      }
    },
    setState: () => undefined,
  });

  return { app, document: dom.window.document, posted };
}

const texts = (harness: Harness, selector: string): string[] =>
  [...harness.document.querySelectorAll(selector)].map((element) => element.textContent ?? '');
const click = (harness: Harness, selector: string): void =>
  (harness.document.querySelector(selector) as HTMLElement).click();

describe('Maven PackageManagerApp', () => {
  it('offers Browse, Installed, Vulnerable, Updates, Consolidate and Sources, with a count where there is one', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.tab'), [
      'Browse',
      'Installed2',
      'Vulnerable',
      'Updates1',
      'Consolidate',
      'Sources',
    ]);
  });

  it('lists the repositories on Sources, by id and host, with Open naming the file and never a path', () => {
    const harness = mount();
    harness.app.handleMessage({
      state: state({
        sources: [
          {
            credential:
              'The credential of server corp in your settings is sent to it, and to nothing else.',
            file: 'user',
            key: 'mirror:corp',
            kind: 'mirror',
            location: 'nexus.example.test',
            name: 'corp<img src=x onerror=alert(1)>',
            origin: 'Mirror of central, in your ~/.m2/settings.xml',
            queried: true,
            answered: 'corp (nexus.example.test) answered 401.',
          },
          {
            key: 'pom-repositories',
            kind: 'pomRepositories',
            location: 'Never asked',
            name: 'Repositories in pom.xml files',
            origin: 'Declared by 1 POM of this workspace',
            queried: false,
          },
        ],
      }),
      type: 'state',
    });
    click(harness, '[data-key="tab:sources"]');

    assert.deepEqual(texts(harness, '.source-name'), [
      'corp<img src=x onerror=alert(1)>',
      'Repositories in pom.xml files',
    ]);
    assert.equal(harness.document.querySelector('img'), null);
    assert.match(texts(harness, '.source-origin')[0] ?? '', /answered 401/u);
    assert.match(
      texts(harness, '.source-location')[0] ?? '',
      /nexus\.example\.test · mirror · asked/u,
    );
    click(harness, '[data-key="source-open:mirror:corp"]');
    assert.deepEqual(harness.posted.at(-1), { file: 'user', type: 'openSettings' });
    assert.equal(
      harness.document
        .querySelector('[data-key="source-open:mirror:corp"]')
        ?.getAttribute('aria-label'),
      'Open your ~/.m2/settings.xml',
    );
  });

  it('lists each artifact with its group, versions, projects and where its versions come from', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), [
      'guava',
      'zeta<img src=x onerror=alert(1)>',
    ]);
    assert.equal(harness.document.querySelector('img'), null);
    assert.ok(texts(harness, '.package-description').includes('com.google.guava'));
    assert.ok(harness.document.body.textContent?.includes('set by a property'));
    assert.ok(harness.document.body.textContent?.includes(DIRECT_ONLY));
    assert.ok(
      harness.document.querySelector(
        '[data-key="installed:org.example.lib:zeta<img src=x onerror=alert(1)>"] .status-mark.issue',
      ),
    );
  });

  it('names a POM that could not be read, with its reason', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.ok(
      texts(harness, '.notice').includes(
        'broken/pom.xml is not read. It has a document type declaration, which is not read.',
      ),
    );
  });

  it('opens a package with each declaration: version, as written, where set, and Open', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:com.google.guava:guava"]');

    assert.equal(texts(harness, '.details-header h2')[0], 'guava');
    const details = harness.document.querySelector('.details')?.textContent ?? '';
    assert.match(details, /31\.1-jre/u);
    assert.match(details, /\$\{guava\.version\}/u);
    assert.match(details, /Property guava\.version, set in pom\.xml line 20/u);

    click(harness, '[data-key="origin:0"]');
    click(harness, '[data-key="declaration:0"]');
    assert.deepEqual(
      harness.posted.filter((message) => message.type === 'openFile'),
      [
        { line: 20, type: 'openFile', uri: ROOT.uri },
        { line: 13, type: 'openFile', uri: LIB.uri },
      ],
    );
  });

  it('offers no Open for a place on Maven Central, and says why a version is unknown', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:org.example.lib:zeta<img src=x onerror=alert(1)>"]');

    const details = harness.document.querySelector('.details')?.textContent ?? '';
    assert.equal(harness.document.querySelector('[data-key="origin:0"]'), null);
    assert.match(details, /\(from Maven Central\)/u);
    assert.match(details, /\$\{nope\} is not set in any POM read\./u);
    assert.match(details, /in profile ci \(when the property ci is set\)/u);
    assert.match(details, /Inherited from/u);
  });

  it('narrows to one project, and says so when an open artifact is no longer declared', () => {
    const harness = mount({ projectFilter: ROOT.uri, query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['zeta<img src=x onerror=alert(1)>']);

    click(harness, '.package-row button');
    harness.app.handleMessage({ state: state({ packages: [GUAVA] }), type: 'state' });
    assert.match(
      harness.document.querySelector('.details')?.textContent ?? '',
      /No pom\.xml of this workspace declares this artifact\./u,
    );
  });

  it('filters by group or artifact', () => {
    const harness = mount({ projectFilter: '', query: 'google', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['guava']);
  });

  it('says what an untrusted workspace still does', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state({ trusted: false }), type: 'state' });

    assert.ok(texts(harness, '.notice').includes(UNTRUSTED));
  });

  it('gives no disabled button a tooltip the view does not say, in any state', () => {
    for (const trusted of [true, false]) {
      const harness = mount();
      harness.app.handleMessage({ state: state({ trusted }), type: 'state' });
      assertDisabledTitlesShown(harness.document.body, `list, trusted ${String(trusted)}`);
      click(harness, '[data-key="installed:com.google.guava:guava"]');
      assertDisabledTitlesShown(harness.document.body, `details, trusted ${String(trusted)}`);
    }

    const loading = mount();
    loading.app.handleMessage({ state: state({ status: 'loading' }), type: 'state' });
    assertDisabledTitlesShown(loading.document.body, 'loading');
  });

  describe('changes', () => {
    const SHARED: InstalledPackage = {
      ...GUAVA,
      installs: [
        install({ ...GUAVA.installs[0], sharedWith: ['app', 'cli'] }),
        install({
          ...GUAVA.installs[0],
          changeBlockedReason:
            'Its version comes from the BOM org.example:bom:1, imported in pom.xml line 9. A BOM’s versions are not changed here.',
          projectName: ROOT.name,
          projectUri: ROOT.uri,
        }),
      ],
    };
    const SPLIT: InstalledPackage = {
      artifactId: 'slf4j-api',
      consolidation: { kind: 'needed', version: '2.0.9' },
      groupId: 'org.slf4j',
      id: 'org.slf4j:slf4j-api',
      installs: [
        install({ version: '1.7.36' }),
        install({ projectName: ROOT.name, projectUri: ROOT.uri, version: '2.0.9' }),
      ],
      lookup: 'found',
    };

    it('says on the row which projects a shared version moves with, and why another cannot move', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: state({ packages: [SHARED] }), type: 'state' });
      const row = harness.document.querySelector('[data-key="updates:com.google.guava:guava"]');

      assert.match(row?.textContent ?? '', /changes app, cli too/u);
      assert.match(row?.textContent ?? '', /BOM org\.example:bom:1/u);
      click(harness, '[data-key="update:com.google.guava:guava"]');
      // Only the project that can move is asked for.
      assert.deepEqual(harness.posted.at(-1), {
        ids: ['com.google.guava:guava'],
        projectUris: [LIB.uri],
        type: 'updatePackages',
      });
    });

    it('names the first few projects a shared version moves with, when it moves many', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      const many = Array.from({ length: 8 }, (_, index) => `module-${String(index + 1)}`);
      harness.app.handleMessage({
        state: state({
          packages: [{ ...GUAVA, installs: [install({ ...GUAVA.installs[0], sharedWith: many })] }],
        }),
        type: 'state',
      });
      const row = harness.document.querySelector('[data-key="updates:com.google.guava:guava"]');

      assert.match(
        row?.textContent ?? '',
        /changes module-1, module-2, module-3, module-4, module-5 and 3 more too/u,
      );
    });

    it('disables Update when every install is refused, with the reason on screen', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      const blocked: InstalledPackage = {
        ...SHARED,
        installs: [SHARED.installs[1] as PackageInstall],
      };
      harness.app.handleMessage({ state: state({ packages: [blocked] }), type: 'state' });
      const update = harness.document.querySelector(
        '[data-key="update:com.google.guava:guava"]',
      ) as HTMLButtonElement;

      assert.equal(update.disabled, true);
      assert.equal(
        (harness.document.querySelector('[data-key="update-all"]') as HTMLButtonElement).disabled,
        true,
      );
      assertDisabledTitlesShown(harness.document.body, 'all refused');
    });

    it('lists what differs on Consolidate, and asks to move the projects that differ', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
      harness.app.handleMessage({ state: state({ packages: [GUAVA, SPLIT] }), type: 'state' });

      assert.deepEqual(texts(harness, '.package-name'), ['slf4j-api']);
      click(harness, '[data-key="consolidate-package:org.slf4j:slf4j-api"]');
      assert.deepEqual(harness.posted.at(-1), {
        ids: ['org.slf4j:slf4j-api'],
        projectUris: [LIB.uri],
        type: 'consolidatePackages',
      });
      click(harness, '[data-key="consolidate-all"]');
      assert.deepEqual(harness.posted.at(-1), {
        ids: ['org.slf4j:slf4j-api'],
        projectUris: [LIB.uri],
        type: 'consolidatePackages',
      });
    });

    it('says why versions of different builds are not consolidated', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
      harness.app.handleMessage({
        state: state({
          packages: [
            {
              ...SPLIT,
              consolidation: { kind: 'unavailable', reason: 'Its versions are different builds.' },
            },
          ],
        }),
        type: 'state',
      });

      assert.ok(
        texts(harness, '.notice').includes(
          'org.slf4j:slf4j-api: Its versions are different builds.',
        ),
      );
      assert.deepEqual(texts(harness, '.package-name'), []);
    });

    it('installs the chosen version in the chosen projects from the details, and removes it', () => {
      const harness = mount();
      harness.app.handleMessage({ state: state({ packages: [SPLIT] }), type: 'state' });
      click(harness, '[data-key="installed:org.slf4j:slf4j-api"]');
      harness.app.handleMessage({
        details: {
          artifactId: 'slf4j-api',
          groupId: 'org.slf4j',
          id: 'org.slf4j:slf4j-api',
          release: '2.0.13',
          total: 2,
          versions: [
            { prerelease: false, version: '2.0.13' },
            { prerelease: false, version: '2.0.9' },
          ],
        },
        requestId: 1,
        type: 'packageDetails',
      });

      const buttons = [...harness.document.querySelectorAll('.details button')];
      const install = buttons.find((element) =>
        /^(Install|Update)/u.test(element.textContent ?? ''),
      );
      const remove = buttons.find((element) =>
        /^(Uninstall|Remove)/u.test(element.textContent ?? ''),
      );
      assert.ok(install && remove);
      (install as HTMLButtonElement).click();
      assert.deepEqual(harness.posted.at(-1), {
        id: 'org.slf4j:slf4j-api',
        projectUris: [LIB.uri, ROOT.uri],
        type: 'installPackage',
        version: '2.0.13',
      });
      (remove as HTMLButtonElement).click();
      assert.deepEqual(harness.posted.at(-1), {
        id: 'org.slf4j:slf4j-api',
        projectUris: [LIB.uri, ROOT.uri],
        type: 'uninstallPackage',
      });
    });

    it('changes nothing in an untrusted workspace or while a change runs, and says why', () => {
      for (const extra of [{ trusted: false }, { operation: 'Updating guava' }]) {
        const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
        harness.app.handleMessage({ state: state({ packages: [GUAVA], ...extra }), type: 'state' });

        assert.equal(
          (
            harness.document.querySelector(
              '[data-key="update:com.google.guava:guava"]',
            ) as HTMLButtonElement
          ).disabled,
          true,
        );
        assertDisabledTitlesShown(harness.document.body, JSON.stringify(extra));
      }
    });
  });

  describe('the checks', () => {
    const checked = (extra: Partial<PackageManagerState> = {}) =>
      state({ packages: [GUAVA, LOG4J, INTERNAL, ZETA], ...extra });

    it('lists what has an update, with the version it could move to and an Update button', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: checked(), type: 'state' });

      assert.deepEqual(texts(harness, '.package-name'), ['guava']);
      assert.ok(harness.document.body.textContent?.includes('33.8.0-jre'));
      click(harness, '[data-key="update:com.google.guava:guava"]');
      assert.deepEqual(harness.posted.at(-1), {
        ids: ['com.google.guava:guava'],
        projectUris: [LIB.uri],
        type: 'updatePackages',
      });
      click(harness, '[data-key="update-all"]');
      assert.deepEqual(harness.posted.at(-1), {
        ids: ['com.google.guava:guava'],
        projectUris: [LIB.uri],
        type: 'updatePackages',
      });
    });

    it('marks an artifact held through a shared version setting, with no tick box, a disabled Update and no Release', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      const shared = {
        ...GUAVA,
        installs: GUAVA.installs.map((install) => ({ ...install, held: 'shared' as const })),
      };
      harness.app.handleMessage({
        state: state({ packages: [shared, LOG4J, INTERNAL, ZETA] }),
        type: 'state',
      });

      assert.equal(
        harness.document.querySelector('[data-key="select:com.google.guava:guava"]'),
        null,
      );
      assert.equal(
        harness.document.querySelector('[data-key="updates:com.google.guava:guava"] .badge.held')
          ?.textContent,
        'Held',
      );
      assert.match(
        harness.document.body.textContent ?? '',
        /Held: it shares a version setting with a held one/u,
      );

      click(harness, '[data-key="updates:com.google.guava:guava"]');
      // Held only through sharing: nothing of its own to release here.
      assert.equal(harness.document.querySelector('[data-key="details-hold"]'), null);
      assert.match(
        harness.document.body.textContent ?? '',
        /shares a version setting with a held one/u,
      );
    });

    it('sends the chosen artifacts with Update selected, and marks and skips a held one', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: checked(), type: 'state' });

      assert.equal(
        harness.document
          .querySelector('[data-key="select:com.google.guava:guava"]')
          ?.getAttribute('aria-label'),
        // group:artifact, since two groups can publish an artifact of one name.
        'Select com.google.guava:guava',
      );
      click(harness, '[data-key="select:com.google.guava:guava"]');
      click(harness, '[data-key="update-selected"]');
      assert.deepEqual(harness.posted.at(-1), {
        ids: ['com.google.guava:guava'],
        projectUris: [LIB.uri],
        type: 'updatePackages',
      });

      const held = {
        ...GUAVA,
        installs: GUAVA.installs.map((install) => ({ ...install, held: 'here' as const })),
      };
      harness.app.handleMessage({
        state: state({ packages: [held, LOG4J, INTERNAL, ZETA] }),
        type: 'state',
      });
      assert.equal(
        harness.document.querySelector('[data-key="select:com.google.guava:guava"]'),
        null,
      );
      assert.equal(
        harness.document.querySelector('[data-key="updates:com.google.guava:guava"] .badge.held')
          ?.textContent,
        'Held',
      );
      assert.equal(
        (harness.document.querySelector('[data-key="update-all"]') as HTMLButtonElement).disabled,
        true,
      );
    });

    it('lists what has a vulnerability, with its severity mark', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({ state: checked(), type: 'state' });

      assert.deepEqual(texts(harness, '.package-name'), ['log4j-core']);
      assert.ok(harness.document.querySelector('.status-mark.vulnerable.critical'));
    });

    it('says on every checked tab, and in its empty state, that transitive dependencies are not checked (M3)', () => {
      for (const tab of ['installed', 'updates', 'vulnerable'] as const) {
        for (const packages of [[GUAVA, LOG4J], []] as const) {
          const harness = mount({ projectFilter: '', query: '', tab });
          harness.app.handleMessage({ state: state({ packages }), type: 'state' });

          assert.ok(
            harness.document.body.textContent?.includes(DIRECT_ONLY),
            `${tab} with ${String(packages.length)} packages`,
          );
        }
      }

      assert.match(DIRECT_ONLY, /transitive dependencies/u);
      assert.match(DIRECT_ONLY, /not checked/u);
    });

    it('shows a banner for what is vulnerable on the other tabs, which opens the Vulnerable tab', () => {
      const harness = mount();
      harness.app.handleMessage({ state: checked(), type: 'state' });

      assert.ok(harness.document.querySelector('.vulnerability-banner.severe'));
      click(harness, '[data-key="show-vulnerable"]');
      assert.deepEqual(texts(harness, '.package-name'), ['log4j-core']);
      assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
    });

    it('names what could not be checked, and never calls an empty tab clean for it', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({
        state: state({ packages: [INTERNAL] }),
        type: 'state',
      });

      assert.ok(
        texts(harness, '.notice').some((text) =>
          text.includes('1 artifact was not checked for vulnerabilities: com.corp:internal.'),
        ),
      );
      assert.ok(
        texts(harness, '.notice').includes('No artifact could be checked for vulnerabilities.'),
      );

      const installed = mount();

      installed.app.handleMessage({ state: state({ packages: [INTERNAL] }), type: 'state' });
      assert.ok(installed.document.querySelector('.status-mark.unchecked'));
    });

    it('says it is still checking, not that all is well', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({
        state: state({ lookupInProgress: true, packages: [] }),
        type: 'state',
      });

      assert.ok(texts(harness, '.notice').includes('Checking for updates...'));
      assert.equal(
        texts(harness, '.notice').some((text) => /up to date/u.test(text)),
        false,
      );
    });

    it('opens an artifact’s advisories and what Central lists of it', () => {
      const harness = mount();
      harness.app.handleMessage({ state: checked(), type: 'state' });
      click(harness, '[data-key="installed:org.apache.logging.log4j:log4j-core"]');

      assert.deepEqual(harness.posted.at(-1), {
        id: 'org.apache.logging.log4j:log4j-core',
        requestId: 1,
        type: 'loadPackageDetails',
      });
      assert.ok(harness.document.querySelector('.details [aria-expanded]'));
      assert.match(
        harness.document.querySelector('.details')?.textContent ?? '',
        /Asking Maven Central/u,
      );

      harness.app.handleMessage({
        details: {
          artifactId: 'log4j-core',
          groupId: 'org.apache.logging.log4j',
          id: 'org.apache.logging.log4j:log4j-core',
          latest: '2.25.4',
          release: '2.25.4',
          total: 120,
          versions: [
            { prerelease: false, version: '2.25.4' },
            { prerelease: true, version: '2.26.0-beta1' },
          ],
        },
        requestId: 1,
        type: 'packageDetails',
      });

      const details = harness.document.querySelector('.details')?.textContent ?? '';
      assert.match(details, /2\.25\.4/u);
      assert.match(details, /pre-release/u);
      assert.match(details, /The newest 2 versions of 120 are shown/u);
    });

    it('drops an answer for an older request, and says a failure as one', () => {
      const harness = mount();
      harness.app.handleMessage({ state: checked(), type: 'state' });
      click(harness, '[data-key="installed:com.google.guava:guava"]');
      harness.app.handleMessage({
        details: undefined,
        error: 'old',
        requestId: 99,
        type: 'packageDetails',
      });
      // The notices, not the whole page, which says "Hold" for the package.
      assert.equal(texts(harness, '.notice').includes('old'), false);

      harness.app.handleMessage({
        error: 'Maven Central answered 429.',
        requestId: 1,
        type: 'packageDetails',
      });
      assert.ok(texts(harness, '.notice').includes('Maven Central answered 429.'));
    });

    it('asks the host to include pre-releases, from the filters', () => {
      const harness = mount();
      harness.app.handleMessage({ state: checked(), type: 'state' });
      const toggle = harness.document.querySelector(
        '.filters input[type="checkbox"]',
      ) as HTMLInputElement;

      toggle.click();
      assert.deepEqual(harness.posted.at(-1), {
        includePrerelease: true,
        type: 'setIncludePrerelease',
      });
    });
  });

  describe('Browse', () => {
    const browse = (query: string): Harness => {
      const harness = mount({ projectFilter: '', query, tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      return harness;
    };

    it('offers search and coordinates, and says only what is typed is sent', () => {
      const harness = browse('');

      assert.ok(texts(harness, '.notice').some((text) => /Search Maven Central/u.test(text)));
      assert.ok(texts(harness, '.notice').some((text) => /Only what you type/u.test(text)));
      assert.deepEqual(harness.posted, []);
    });

    it('sends what was typed as it is, for the host to clean, and no more than that', () => {
      for (const text of ['guava', 'a b', '*guava', 'org.apache.commons:commons-lang3']) {
        const harness = browse(text);

        assert.deepEqual(harness.posted, [{ query: text, requestId: 1, type: 'search' }], text);
      }
    });

    it('lists what a search found, newest version where the answer gave one', () => {
      const harness = browse('guava');

      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 1,
        results: [
          {
            artifactId: 'guava',
            groupId: 'com.google.guava',
            id: 'com.google.guava:guava',
            installedProjects: [],
            installedVersions: [],
            latest: '33.4.8-jre',
          },
          {
            artifactId: 'guava',
            groupId: 'org.example',
            id: 'org.example:guava',
            installedProjects: [],
            installedVersions: [],
          },
        ],
        type: 'searchResults',
      });
      assert.deepEqual(texts(harness, '.package-name'), ['guava', 'guava']);
      assert.ok(harness.document.body.textContent?.includes('latest 33.4.8-jre'));
      assert.ok(harness.document.body.textContent?.includes('com.google.guava'));
    });

    it('says a search with no result found nothing, and does not blame coordinates', () => {
      const harness = browse('zzqqxx');

      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 1,
        results: [],
        type: 'searchResults',
      });
      assert.ok(
        texts(harness, '.notice').includes('Maven Central has no artifact that matches that.'),
      );
    });

    it('ignores the answer to a search that has been replaced', () => {
      const harness = browse('guava');

      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 99,
        results: [
          {
            artifactId: 'old',
            groupId: 'org.example',
            id: 'org.example:old',
            installedProjects: [],
            installedVersions: [],
          },
        ],
        type: 'searchResults',
      });
      assert.deepEqual(texts(harness, '.package-name'), []);
    });

    it('asks the host for coordinates, and lists the artifact it found, with the projects that declare it', () => {
      const harness = browse('com.google.guava:guava');

      assert.deepEqual(harness.posted, [
        { query: 'com.google.guava:guava', requestId: 1, type: 'search' },
      ]);

      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 1,
        results: [
          {
            artifactId: 'guava',
            groupId: 'com.google.guava',
            id: 'com.google.guava:guava',
            installedProjects: ['lib'],
            installedVersions: ['31.1-jre'],
            latest: '33.8.0-jre',
          },
        ],
        type: 'searchResults',
      });
      assert.deepEqual(texts(harness, '.package-name'), ['guava']);
      assert.ok(harness.document.body.textContent?.includes('latest 33.8.0-jre'));
      click(harness, '[data-key="browse:com.google.guava:guava"]');
      assert.deepEqual(harness.posted.at(-1), {
        id: 'com.google.guava:guava',
        requestId: 2,
        type: 'loadPackageDetails',
      });
    });

    it('says an artifact Central does not have is not there, and a failure as one', () => {
      const harness = browse('org.example:nothing');

      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 1,
        results: [],
        type: 'searchResults',
      });
      assert.ok(
        texts(harness, '.notice').includes('Maven Central has no artifact with these coordinates.'),
      );

      const failed = browse('org.example:nothing');

      failed.app.handleMessage({
        append: false,
        errors: ['Maven Central answered 429.'],
        hasMore: false,
        requestId: 1,
        results: [],
        type: 'searchResults',
      });
      assert.ok(texts(failed, '.notice').includes('Maven Central answered 429.'));
    });
  });
});
