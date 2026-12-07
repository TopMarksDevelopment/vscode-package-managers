import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  GoSource,
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  ProjectSummary,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { PackageManagerApp } from '../webview/app';

const APP: ProjectSummary = {
  canCreateLock: false,
  goVersion: '1.22.0',
  indirectCount: 0,
  lock: { kind: 'read', relativePath: 'go.sum' },
  name: 'example.test/app',
  notes: [],
  packages: [],
  relativePath: 'app/go.mod',
  uri: 'file:///work/app/go.mod',
  vendored: false,
  workspace: { name: 'work (go.work)', uri: 'file:///work/go.work' },
};
const LIBRARY: ProjectSummary = {
  canCreateLock: false,
  changeBlockedReason: 'It has a vendor/modules.txt.',
  indirectCount: 0,
  lock: { kind: 'none' },
  name: 'example.test/library',
  notes: ['It has a vendor/modules.txt, so Go builds from the vendor folder.'],
  packages: [],
  relativePath: 'library/go.mod',
  uri: 'file:///work/library/go.mod',
  vendored: true,
};

const ALPHA: InstalledPackage = {
  highestSeverity: 'high',
  updateVersion: 'v1.3.0',
  deprecated: '<img src=x onerror="alert(1)">',
  id: 'example.test/alpha',
  installs: [
    {
      baseline: 'v1.2.0',
      checksum: 'recorded',
      line: 5,
      projectName: 'example.test/app',
      projectUri: APP.uri,
      pseudo: false,
      retracted: false,
      updateNote:
        'It raises the go line of go.mod from 1.22.0 to 1.23, and Go adds a toolchain line.',
      updateVersion: 'v1.3.0',
      vulnerabilities: [
        {
          advisoryUrl: 'javascript:alert(1)',
          aliases: ['CVE-2024-1'],
          id: 'GHSA-aaaa-bbbb-cccc',
          severity: 'high',
          title: '<b>Bad</b>',
        },
      ],
    },
    {
      baseline: 'v1.0.0',
      checksum: 'missing',
      line: 3,
      projectName: 'example.test/library',
      projectUri: LIBRARY.uri,
      pseudo: false,
      retracted: false,
      vulnerabilities: [],
    },
  ],
  lookup: 'found',
};
const BETA: InstalledPackage = {
  id: 'example.test/beta',
  installs: [
    {
      baseline: 'v0.0.0-20240102030405-abcdef123456',
      checksum: 'unknown',
      line: 6,
      projectName: 'example.test/app',
      projectUri: APP.uri,
      pseudo: true,
      replaced: 'folder',
      retracted: false,
      updateGap: 'The version is a pseudo-version, a commit, which is not compared with a release.',
      vulnerabilities: [],
      vulnerabilityGap:
        'The version is a pseudo-version, a commit, which is not compared with a release.',
    },
  ],
  lookup: 'notAsked',
};
const PRIVATE: InstalledPackage = {
  id: 'example.test/private',
  installs: [
    {
      baseline: 'v2.0.0',
      checksum: 'recorded',
      line: 7,
      projectName: 'example.test/app',
      projectUri: APP.uri,
      pseudo: false,
      retracted: false,
      vulnerabilities: [],
    },
  ],
  lookup: 'skipped',
  lookupMessage: 'It is private (GOPRIVATE), so no proxy is asked about it.',
};

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    includePrerelease: false,
    lookupInProgress: false,
    packages: [ALPHA, BETA, PRIVATE],
    projects: [APP, LIBRARY],
    sources: [],
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

const DETAILS: PackageDetails = {
  deprecated: 'use example.test/alpha/v2 instead.',
  id: 'example.test/alpha',
  selected: {
    goVersion: '1.23',
    published: '2024-03-02',
    retracted: true,
    version: 'v1.2.0',
  },
  versions: [
    { prerelease: false, pseudo: false, retracted: false, version: 'v1.3.0' },
    { prerelease: false, pseudo: false, retracted: true, version: 'v1.2.0' },
    { prerelease: false, pseudo: false, retracted: false, version: 'v1.0.0' },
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

function openAlpha(harness: Harness): void {
  click(harness, '[data-key="installed:example.test/alpha"]');
  const request = harness.posted.at(-1);
  assert.equal(request?.type, 'loadPackageDetails');
  harness.app.handleMessage({
    details: DETAILS,
    requestId: request?.type === 'loadPackageDetails' ? request.requestId : -1,
    type: 'packageDetails',
  });
}

describe('Go PackageManagerApp', () => {
  it('offers Browse, Installed, Vulnerable, Updates, Consolidate and Sources, with what each counts', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(
      texts(harness, '.tab').map((label) => label.replace(/\d+$/u, '')),
      ['Browse', 'Installed', 'Vulnerable', 'Updates', 'Consolidate', 'Sources'],
    );
    assert.deepEqual(texts(harness, '.tab .count'), ['3', '1', '1']);
  });

  it('shows the version go.mod records and renders the proxy’s words as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), [
      'example.test/alpha',
      'example.test/beta',
      'example.test/private',
    ]);
    assert.deepEqual(texts(harness, '.package-versions .version.current'), [
      '2 versions',
      'v0.0.0-20240102030405-abcdef123456',
      'v2.0.0',
    ]);
    assert.equal(harness.document.querySelector('.package-row img'), null);
    assert.match(
      harness.document.querySelector('.status-mark.deprecated')?.getAttribute('title') ?? '',
      /<img src=x/u,
    );
  });

  it('says what is true of a requirement besides its version', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    const notes = texts(harness, '.row-note');

    assert.match(notes[0] ?? '', /no hash in go\.sum/u);
    assert.match(notes[1] ?? '', /pseudo-version · replaced/u);
  });

  it('scopes the list to the chosen project', () => {
    const harness = mount({ projectFilter: LIBRARY.uri, query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['example.test/alpha']);
  });

  it('says when no go.mod was found, and what an untrusted workspace gets', () => {
    const none = mount();
    none.app.handleMessage({ state: state({ packages: [], projects: [] }), type: 'state' });
    assert.match(none.document.body.textContent ?? '', /No go\.mod files were found/u);

    const untrusted = mount();
    untrusted.app.handleMessage({ state: state({ trusted: false }), type: 'state' });
    assert.match(texts(untrusted, '.notice')[0] ?? '', /nothing is run/u);
  });

  describe('Browse', () => {
    it('explains that there is no search, and asks nothing for text that is not a path', () => {
      const empty = mount({ projectFilter: '', query: '', tab: 'browse' });
      empty.app.handleMessage({ state: state(), type: 'state' });
      assert.match(empty.document.body.textContent ?? '', /Go modules have no search/u);

      for (const query of ['cobra', 'spf13/cobra', '../x', 'a b.test/c', 'x.test/%']) {
        const harness = mount({ projectFilter: '', query, tab: 'browse' });
        harness.app.handleMessage({ state: state(), type: 'state' });

        assert.deepEqual(
          harness.posted.filter((message) => message.type === 'search'),
          [],
          query,
        );
        assert.match(harness.document.body.textContent ?? '', /not a module path/u, query);
      }
    });

    it('looks a path up and lists the module with where it is declared', () => {
      const harness = mount({ projectFilter: '', query: 'example.test/alpha', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      const search = harness.posted.find((message) => message.type === 'search');

      assert.deepEqual(search, {
        query: 'example.test/alpha',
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
            id: 'example.test/alpha',
            installedProjects: ['example.test/app'],
            installedVersions: ['v1.2.0'],
            latest: 'v1.3.0',
          },
        ],
        type: 'searchResults',
      });

      assert.deepEqual(texts(harness, '.package-name'), ['example.test/alpha']);
      assert.match(texts(harness, '.row-note')[0] ?? '', /latest v1\.3\.0/u);
      assert.equal(harness.document.querySelector('[data-key="load-more"]'), null);
    });

    it('says the proxy has no such module, and shows an error it was given', () => {
      const harness = mount({ projectFilter: '', query: 'example.test/nothing', tab: 'browse' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      harness.app.handleMessage({
        append: false,
        errors: [],
        hasMore: false,
        requestId: 1,
        results: [],
        type: 'searchResults',
      });
      assert.match(harness.document.body.textContent ?? '', /has no module with this path/u);

      const failed = mount({ projectFilter: '', query: 'example.test/private', tab: 'browse' });
      failed.app.handleMessage({ state: state(), type: 'state' });
      failed.app.handleMessage({
        append: false,
        errors: ['It is private (GOPRIVATE), so no proxy is asked about it.'],
        hasMore: false,
        requestId: 1,
        results: [],
        type: 'searchResults',
      });
      assert.match(texts(failed, '.notice.error')[0] ?? '', /private \(GOPRIVATE\)/u);
      assert.doesNotMatch(failed.document.body.textContent ?? '', /has no module with this path/u);
    });
  });

  it('opens a module on the version go.mod records and shows its details as text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    openAlpha(harness);

    assert.deepEqual(harness.posted.at(-1), {
      id: 'example.test/alpha',
      requestId: 1,
      type: 'loadPackageDetails',
      version: 'v1.2.0',
    });

    const body = harness.document.body;

    assert.match(body.textContent ?? '', /Deprecated: use example\.test\/alpha\/v2 instead\./u);
    assert.match(body.textContent ?? '', /v1\.2\.0 is retracted/u);
    assert.match(body.textContent ?? '', /Needs Go1\.23/u);
    assert.match(body.textContent ?? '', /Published2024-03-02/u);
    assert.deepEqual(texts(harness, '.version-picker option'), [
      'v1.3.0',
      'v1.2.0 (in go.mod, retracted)',
      'v1.0.0 (in go.mod)',
    ]);
    assert.deepEqual(
      [...body.querySelectorAll('a')].map((anchor) => anchor.getAttribute('href')),
      [],
      'a proxy has no links to draw',
    );
  });

  it('asks for a file to be opened at a module’s line by naming the module, not the line', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    openAlpha(harness);
    (
      harness.document.querySelector('.project-note button, .project-note a') as HTMLElement | null
    )?.click();

    const opened = harness.posted.find((message) => message.type === 'openFile');

    assert.deepEqual(opened, {
      module: 'example.test/alpha',
      type: 'openFile',
      uri: APP.uri,
    });
  });

  it('says why a module that is not asked about has no details', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:example.test/private"]');
    harness.app.handleMessage({
      error: 'It is private (GOPRIVATE), so no proxy is asked about it.',
      requestId: 1,
      type: 'packageDetails',
    });

    assert.match(texts(harness, '[role="alert"]')[0] ?? '', /private \(GOPRIVATE\)/u);
  });

  it('drops an answer to anything but the latest request', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    click(harness, '[data-key="installed:example.test/alpha"]');
    click(harness, '[data-key="details-back"]');
    click(harness, '[data-key="installed:example.test/beta"]');
    harness.app.handleMessage({ details: DETAILS, requestId: 1, type: 'packageDetails' });

    assert.doesNotMatch(harness.document.body.textContent ?? '', /use example\.test\/alpha\/v2/u);
  });

  it('gives no disabled button a tooltip the view does not show, trusted or not', () => {
    let checked = 0;

    for (const trusted of [true, false]) {
      for (const id of ['alpha', 'beta', 'private']) {
        const harness = mount();
        harness.app.handleMessage({ state: state({ trusted }), type: 'state' });
        click(harness, `[data-key="installed:example.test/${id}"]`);
        harness.app.handleMessage({
          details: { ...DETAILS, id: `example.test/${id}` },
          requestId: 1,
          type: 'packageDetails',
        });
        checked += assertDisabledTitlesShown(
          harness.document.body,
          `${id}, trusted ${String(trusted)}`,
        );
      }
    }

    assert.ok(checked >= 6, `looked at ${String(checked)} disabled buttons`);
  });

  describe('the checks', () => {
    it('lists what has a known vulnerability on Vulnerable, with its severity, and a banner elsewhere', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.deepEqual(texts(harness, '.package-name'), ['example.test/alpha']);
      assert.ok(harness.document.querySelector('.status-mark.vulnerable.high'));
      assert.equal(harness.document.querySelector('.vulnerability-banner'), null);

      const installed = mount();
      installed.app.handleMessage({ state: state(), type: 'state' });
      assert.match(
        texts(installed, '.vulnerability-banner')[0] ?? '',
        /1 required module has known vulnerabilities/u,
      );
    });

    it('lists what can move on Updates, with the version and what the update also does', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.deepEqual(texts(harness, '.package-name'), ['example.test/alpha']);
      assert.deepEqual(texts(harness, '.version.target'), ['v1.3.0']);
      assert.match(
        texts(harness, '.row-note')[0] ?? '',
        /raises the go line of go\.mod from 1\.22\.0 to 1\.23/u,
      );
    });

    it('names a module that could not be checked, so no tab reads as a clean bill of health', () => {
      for (const tab of ['updates', 'vulnerable'] as const) {
        const harness = mount({ projectFilter: '', query: '', tab });
        harness.app.handleMessage({ state: state(), type: 'state' });

        assert.match(texts(harness, '.notice.warning').join(' '), /example\.test\/beta/u, tab);
      }
    });

    it('says it is still checking, rather than that all is well', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({
        state: state({ lookupInProgress: true, packages: [] }),
        type: 'state',
      });

      assert.match(
        harness.document.body.textContent ?? '',
        /Checking the module proxy for updates/u,
      );
    });

    it('shows the advisories in the details as text, with a link only if it is http or https', () => {
      const harness = mount();
      harness.app.handleMessage({ state: state(), type: 'state' });
      openAlpha(harness);

      assert.match(harness.document.body.textContent ?? '', /<b>Bad<\/b>|High severity/u);
      assert.equal(harness.document.querySelector('.package-row b'), null);
      assert.equal(
        [...harness.document.querySelectorAll('a')].some((anchor) =>
          (anchor.getAttribute('href') ?? '').startsWith('javascript:'),
        ),
        false,
      );
    });
  });
});

describe('Go PackageManagerApp: changes', () => {
  const READY: ProjectSummary = {
    ...APP,
    name: 'example.test/ready',
    relativePath: 'ready/go.mod',
    uri: 'file:///work/ready/go.mod',
  };
  const NO_SUM: ProjectSummary = {
    canCreateLock: true,
    changeBlockedReason: 'No go.sum: the first go get would write hashes nobody reviewed.',
    indirectCount: 0,
    lock: { kind: 'none' },
    name: 'example.test/nosum',
    notes: [],
    packages: [],
    relativePath: 'nosum/go.mod',
    uri: 'file:///work/nosum/go.mod',
    vendored: false,
  };
  const install = (
    project: ProjectSummary,
    extra: Partial<PackageInstall> = {},
  ): PackageInstall => ({
    baseline: 'v1.0.0',
    checksum: 'recorded',
    line: 3,
    projectName: project.name,
    projectUri: project.uri,
    pseudo: false,
    retracted: false,
    vulnerabilities: [],
    ...extra,
  });
  const blocked = (project: ProjectSummary) => ({
    changeBlockedReason: project.changeBlockedReason ?? '',
    checksum: 'unknown' as const,
  });
  const MODULE: InstalledPackage = {
    consolidation: { kind: 'needed', version: 'v1.2.0' },
    id: 'example.test/alpha',
    installs: [
      install(APP, { baseline: 'v1.2.0', updateVersion: 'v1.3.0' }),
      install(READY, {
        consolidation: { kind: 'move', version: 'v1.2.0' },
        updateVersion: 'v1.3.0',
      }),
      install(NO_SUM, {
        ...blocked(NO_SUM),
        consolidation: { kind: 'move', version: 'v1.2.0' },
        updateVersion: 'v1.3.0',
      }),
    ],
    lookup: 'found',
    updateVersion: 'v1.3.0',
  };
  const ready = (extra: Partial<PackageManagerState> = {}) =>
    state({ packages: [MODULE], projects: [APP, READY, NO_SUM], ...extra });
  const posted = (harness: Harness, type: string) =>
    harness.posted.filter((message) => message.type === type);
  const enabled = (harness: Harness, key: string) =>
    harness.document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`);

  it('Install and Uninstall are enabled in a trusted workspace and post what was chosen', () => {
    const harness = mount();
    harness.app.handleMessage({ state: ready(), type: 'state' });
    click(harness, '[data-key="installed:example.test/alpha"]');
    harness.app.handleMessage({
      details: DETAILS,
      requestId: (harness.posted.at(-1) as { requestId: number }).requestId,
      type: 'packageDetails',
    });
    const install = enabled(harness, 'details-install');
    const uninstall = enabled(harness, 'details-uninstall');

    assert.equal(install?.disabled, false);
    assert.equal(uninstall?.disabled, false);
    click(harness, '[data-key="details-install"]');
    click(harness, '[data-key="details-uninstall"]');

    const [first] = posted(harness, 'installPackage');
    const [second] = posted(harness, 'uninstallPackage');

    assert.equal(first?.type === 'installPackage' ? first.version : '', 'v1.2.0');
    assert.equal(first?.type === 'installPackage' ? first.id : '', 'example.test/alpha');
    // APP already requires v1.2.0, so installing it there would change nothing and it is left out.
    assert.deepEqual(first?.type === 'installPackage' ? first.projectUris : [], [READY.uri]);
    assert.equal(second?.type, 'uninstallPackage');
  });

  it('keeps a project it cannot change out of the choice, with the reason in text', () => {
    const harness = mount();
    harness.app.handleMessage({ state: ready(), type: 'state' });
    click(harness, '[data-key="installed:example.test/alpha"]');
    harness.app.handleMessage({
      details: DETAILS,
      requestId: (harness.posted.at(-1) as { requestId: number }).requestId,
      type: 'packageDetails',
    });

    assert.match(harness.document.body.textContent ?? '', /No go\.sum: the first go get/u);
  });

  it('disables every change in an untrusted workspace, says so in text, and posts nothing', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: ready({ trusted: false }), type: 'state' });

    assert.match(
      harness.document.body.textContent ?? '',
      /Trust this workspace to install, update or remove modules/u,
    );
    assert.equal(enabled(harness, 'update:example.test/alpha')?.disabled, true);
    assert.equal(enabled(harness, 'update-all')?.disabled, true);
    enabled(harness, 'update-all')?.click();
    assert.equal(harness.posted.length, 0);
  });

  it('says in a notice, and on the buttons, why no change can be made when Go is missing', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({
      state: ready({ changesBlockedReason: 'Go was not found on the PATH. Set goPath.' }),
      type: 'state',
    });

    assert.match(
      harness.document.body.textContent ?? '',
      /Changes are unavailable\. Go was not found/u,
    );
    assert.equal(enabled(harness, 'update:example.test/alpha')?.disabled, true);
  });

  it('waits for a change that is running, naming it, without a tooltip that only hover shows', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({
      state: ready({ operation: 'Updating example.test/alpha' }),
      type: 'state',
    });

    assert.equal(enabled(harness, 'update-all')?.disabled, true);
    assert.equal(enabled(harness, 'update-all')?.title ?? '', '');
  });

  it('updates one module where it has an update, and Update all only where the update can be taken', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: ready(), type: 'state' });
    click(harness, '[data-key="update:example.test/alpha"]');
    click(harness, '[data-key="update-all"]');

    const [row, all] = posted(harness, 'updatePackages');

    // A row's Update names every project with an update and the host leaves, and says, what it
    // cannot change; Update all names only those that can be changed.
    assert.deepEqual(row?.type === 'updatePackages' ? row.projectUris : [], [
      APP.uri,
      READY.uri,
      NO_SUM.uri,
    ]);
    assert.deepEqual(all?.type === 'updatePackages' ? all.projectUris : [], [APP.uri, READY.uri]);
    assert.deepEqual(all?.type === 'updatePackages' ? all.ids : [], ['example.test/alpha']);
  });

  it('says how many updates Update all leaves, behind a button rather than a tooltip', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: ready(), type: 'state' });

    assert.ok(harness.document.querySelector('[data-key="update-all-note"], .info-button'));
    click(harness, '.info-button');
    assert.match(
      harness.document.body.textContent ?? '',
      /1 update cannot be taken now, so Update all leaves it/u,
    );
  });

  describe('a requirement pinned to a commit', () => {
    const PINNED: InstalledPackage = {
      id: 'example.test/pin',
      installs: [
        install(APP, {
          baseline: 'v1.0.1-0.20230102030405-abcdef123456',
          pseudo: true,
          updateNote: 'This requirement is a commit made on 2023-01-02.',
          updateVersion: 'v1.3.0',
        }),
      ],
      lookup: 'found',
      updateVersion: 'v1.3.0',
    };

    it('is moved from its own row, which does not ask for Update all’s rule', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({
        state: ready({ packages: [PINNED], projects: [APP] }),
        type: 'state',
      });
      click(harness, '[data-key="update:example.test/pin"]');

      const [row] = posted(harness, 'updatePackages');

      assert.deepEqual(row, {
        ids: ['example.test/pin'],
        projectUris: [APP.uri],
        type: 'updatePackages',
      });
    });

    it('is left out of Update all, which says so, and the rest of the list still moves', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({
        state: ready({ packages: [MODULE, PINNED] }),
        type: 'state',
      });
      click(harness, '[data-key="update-all"]');

      const [all] = posted(harness, 'updatePackages');

      assert.deepEqual(all, {
        all: true,
        ids: ['example.test/alpha'],
        projectUris: [APP.uri, READY.uri],
        type: 'updatePackages',
      });
      click(harness, '.info-button');
      assert.match(
        harness.document.body.textContent ?? '',
        /1 update is for a requirement pinned to a commit.*Update all leaves it/u,
      );
      assert.match(
        harness.document.body.textContent ?? '',
        /1 update cannot be taken now, so Update all leaves it/u,
      );
    });

    it('gives a pinned module no tick box, and a held one none either', () => {
      const heldModule: InstalledPackage = {
        ...MODULE,
        installs: MODULE.installs.map((entry) => ({ ...entry, held: 'here' as const })),
      };
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: ready({ packages: [MODULE, PINNED] }), type: 'state' });

      assert.equal(harness.document.querySelector('[data-key="select:example.test/pin"]'), null);
      click(harness, '[data-key="select:example.test/alpha"]');
      click(harness, '[data-key="update-selected"]');
      assert.deepEqual(posted(harness, 'updatePackages').at(-1), {
        all: true,
        ids: ['example.test/alpha'],
        projectUris: [APP.uri, READY.uri],
        type: 'updatePackages',
      });

      harness.app.handleMessage({ state: ready({ packages: [heldModule] }), type: 'state' });
      assert.equal(harness.document.querySelector('[data-key="select:example.test/alpha"]'), null);
      assert.equal(enabled(harness, 'update-all')?.disabled, true);
    });

    it('leaves Update all with nothing to move when every update is for a pinned requirement', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({
        state: ready({ packages: [PINNED], projects: [APP] }),
        type: 'state',
      });

      assert.equal(enabled(harness, 'update-all')?.disabled, true);
      click(harness, '.info-button');
      assert.match(
        harness.document.body.textContent ?? '',
        /Update all has nothing it can move\. 1 update is for a requirement pinned to a commit/u,
      );
    });
  });

  it('offers Create go.sum once, in a notice, and posts the project it is for', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
    harness.app.handleMessage({ state: ready(), type: 'state' });

    assert.match(
      harness.document.body.textContent ?? '',
      /example\.test\/nosum has no go\.sum, so nothing is changed there/u,
    );
    assert.equal(harness.document.querySelectorAll('[data-key^="create-lock:"]').length, 1);
    click(harness, '[data-key^="create-lock:"]');
    assert.deepEqual(posted(harness, 'createLockfile'), [
      { projectUris: [NO_SUM.uri], type: 'createLockfile' },
    ]);
  });

  it('lists a module required at different versions on Consolidate, and posts the projects that move', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
    harness.app.handleMessage({ state: ready(), type: 'state' });

    assert.match(texts(harness, '[role="tab"][aria-selected="true"]')[0] ?? '', /Consolidate/u);
    assert.match(harness.document.body.textContent ?? '', /v1\.2\.0/u);
    click(harness, '[data-key="consolidate-package:example.test/alpha"]');
    click(harness, '[data-key="consolidate-all"]');

    const sent = posted(harness, 'consolidatePackages');

    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0]?.type === 'consolidatePackages' ? sent[0].projectUris : [], [
      READY.uri,
    ]);
  });

  it('names a module Consolidate leaves out and says what a held project is held for', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
    const held: InstalledPackage = {
      ...MODULE,
      installs: [
        install(APP, { baseline: 'v1.2.0' }),
        install(READY, {
          consolidation: {
            kind: 'hold',
            reason: 'example.test/ready excludes v1.2.0, so Go would refuse it.',
          },
        }),
      ],
    };
    const odd: InstalledPackage = {
      consolidation: {
        kind: 'unavailable',
        reason: 'It is required as a pseudo-version, a commit, in example.test/app.',
      },
      id: 'example.test/odd',
      installs: [install(APP), install(READY)],
      lookup: 'notAsked',
    };

    harness.app.handleMessage({ state: ready({ packages: [held, odd] }), type: 'state' });

    assert.match(
      harness.document.body.textContent ?? '',
      /example\.test\/ready excludes v1\.2\.0/u,
    );
    assert.match(
      harness.document.body.textContent ?? '',
      /example\.test\/odd: It is required as a pseudo-version/u,
    );
    assert.equal(enabled(harness, 'consolidate-package:example.test/alpha')?.disabled, true);
  });

  it('says plainly when no module needs consolidating', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
    harness.app.handleMessage({
      state: ready({ packages: [{ id: MODULE.id, installs: MODULE.installs, lookup: 'found' }] }),
      type: 'state',
    });

    assert.match(
      harness.document.body.textContent ?? '',
      /No module is required at different versions in different projects/u,
    );
  });
});

describe('Go PackageManagerApp: Sources', () => {
  const SOURCES: GoSource[] = [
    {
      credentialFrom: '.netrc',
      key: 'proxy:0',
      kind: 'proxy',
      name: 'proxy.corp.example',
      origin: 'GOPROXY, from your own Go configuration',
      queried: true,
      reason: 'If it answers 404 or 410, the next is asked.',
      userFile: true,
    },
    {
      key: 'direct:1',
      kind: 'direct',
      name: 'direct',
      origin: 'GOPROXY, from your own Go configuration',
      queried: false,
      reason: 'The version control host a module path names. This view never asks it.',
      userFile: true,
    },
    {
      coverCount: 7,
      covers: [
        'corp.example/a',
        'corp.example/b',
        '<img src=x onerror=alert(1)>',
        'corp.example/d',
        'corp.example/e',
        'corp.example/f',
        'corp.example/g',
      ],
      key: 'private:0',
      kind: 'private',
      name: 'corp.example/*',
      origin: 'GOPRIVATE, from the environment',
      queried: false,
      reason: 'Private: no proxy and no advisory database is asked about a module it covers.',
    },
    {
      key: 'credentials',
      kind: 'credentials',
      name: 'Credentials',
      origin: 'GOAUTH, from Go’s defaults',
      queried: false,
      reason: 'A .netrc entry is sent to the proxy it names, and follows no redirect.',
    },
  ];
  const open = (extra: Partial<PackageManagerState> = {}) => {
    const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
    harness.app.handleMessage({ state: state({ sources: SOURCES, ...extra }), type: 'state' });
    return harness;
  };

  it('lists each proxy by host, then the patterns with what they cover, as text', () => {
    const harness = open();

    assert.deepEqual(texts(harness, '.source-name'), [
      'proxy.corp.example',
      'direct',
      'corp.example/*',
      'Credentials',
    ]);
    assert.match(
      texts(harness, '.source-origin')[0] ?? '',
      /A credential from your \.netrc is sent to it/u,
    );
    assert.match(
      texts(harness, '.source-names')[0] ?? '',
      /^Covers 7 modules: corp\.example\/a, corp\.example\/b, <img src=x onerror=alert\(1\)>, corp\.example\/d, corp\.example\/e and 2 more/u,
    );
    assert.equal(
      harness.document.querySelectorAll('.source-names .show-all-list li').length,
      7,
      'Show all lists every module the pattern covers',
    );
    assert.equal(
      harness.document.querySelector('.source img'),
      null,
      'a pattern is text, not markup',
    );
    assert.match(harness.document.body.textContent ?? '', /7 modules|4 sources/u);
  });

  it('has an Open for the user’s own go env file that names nothing, and the warning about what Open shows', () => {
    const harness = open();
    const buttons = harness.document.querySelectorAll<HTMLButtonElement>(
      '[data-key^="source-open:"]',
    );

    assert.equal(buttons.length, 2);
    buttons[0]?.click();
    assert.deepEqual(harness.posted.at(-1), { type: 'openUserConfig' });
    assert.ok(harness.document.querySelector('[data-key="source-files-note"]'));
  });

  it('draws no Open and no warning when no row comes from the user’s file', () => {
    const harness = open({ sources: SOURCES.filter((source) => !source.userFile) });

    assert.equal(harness.document.querySelectorAll('[data-key^="source-open:"]').length, 0);
    assert.equal(harness.document.querySelector('[data-key="source-files-note"]'), null);
  });

  it('hides the search box and the filters on Sources, which has nothing to filter', () => {
    const harness = open();

    const input = harness.document.querySelector('.search input');

    assert.ok(input, 'the box exists');
    assert.ok(input.closest('[hidden]'), 'and is hidden');
  });
});
