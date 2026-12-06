import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  PackageDetails,
  PackageVersionDetails,
  PackageManagerState,
  ProjectSummary,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { CREDENTIAL_FILE_WARNING } from '../../../../src/family/webview/sourceList';
import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
import { PackageManagerApp } from '../webview/app';

const WEB: ProjectSummary = {
  manager: 'npm',
  managerSource: 'lockfile',
  name: 'web',
  packages: [],
  relativePath: 'web/package.json',
  uri: 'file:///web/package.json',
};
const API: ProjectSummary = {
  ...WEB,
  name: 'api',
  relativePath: 'api/package.json',
  uri: 'file:///api/package.json',
};

function installedPackage(
  overrides: Partial<InstalledPackage> & Pick<InstalledPackage, 'id'>,
): InstalledPackage {
  return {
    consolidationNeeded: false,
    installs: [],
    lookup: 'found',
    ranges: [],
    ...overrides,
  };
}

const AXIOS = installedPackage({
  consolidationNeeded: true,
  consolidationVersion: '1.7.2',
  description: '<img src=x onerror="alert(1)">',
  highestSeverity: 'high',
  id: 'axios',
  installs: [
    {
      baseline: '1.6.0',
      baselineSource: 'range',
      kind: 'runtime',
      projectName: 'web',
      projectUri: WEB.uri,
      range: '^1.6.0',
      updateVersion: '1.7.2',
      vulnerabilities: [{ advisoryUrl: 'https://a.test/1', severity: 'high' }],
    },
    {
      baseline: '1.7.2',
      baselineSource: 'lockfile',
      kind: 'development',
      projectName: 'api',
      projectUri: API.uri,
      range: '^1.7.0',
      vulnerabilities: [],
    },
  ],
  latestVersion: '1.7.2',
  ranges: ['^1.6.0', '^1.7.0'],
  updateVersion: '1.7.2',
});

const REACT = installedPackage({
  id: 'react',
  installs: [
    {
      baseline: '18.2.0',
      baselineSource: 'lockfile',
      kind: 'runtime',
      projectName: 'web',
      projectUri: WEB.uri,
      range: '^18.0.0',
      vulnerabilities: [],
    },
  ],
  ranges: ['^18.0.0'],
});

function installFor(project: ProjectSummary): InstalledPackage['installs'][number] {
  return {
    baseline: '1.0.0',
    baselineSource: 'lockfile',
    kind: 'runtime',
    projectName: project.name,
    projectUri: project.uri,
    range: '^1.0.0',
    vulnerabilities: [],
  };
}

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    includePrerelease: false,
    lookupInProgress: false,
    packages: [AXIOS, REACT],
    projects: [WEB, API],
    sources: [
      {
        hasCredential: false,
        key: 'registry',
        origin: { editable: false, label: 'Built in' },
        place: 'registry.npmjs.org',
      },
      {
        hasCredential: true,
        key: '@corp:registry',
        origin: { editable: true, label: '.npmrc', uri: 'file:///repo/.npmrc' },
        scope: '@corp',
        place: 'corp.example.test',
      },
      {
        hasCredential: false,
        key: '@mine:registry',
        origin: { editable: false, label: '~/.npmrc', uri: 'file:///home/ann/.npmrc' },
        scope: '@mine',
        place: 'mine.example.test',
      },
    ],
    sourceTarget: '.npmrc',
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

const DETAILS: PackageDetails = {
  id: 'axios',
  selected: {
    dependencies: [{ name: 'follow-redirects', range: '^1.15.6' }],
    description: 'Promise based HTTP client',
    keywords: ['http'],
    license: 'MIT',
    maintainers: ['someone'],
    version: '1.7.2',
    vulnerabilities: [],
  },
  versions: [
    { deprecated: false, prerelease: false, tags: ['latest'], version: '1.7.2' },
    { deprecated: false, prerelease: true, tags: [], version: '2.0.0-beta.1' },
    { deprecated: false, prerelease: false, tags: [], version: '1.6.0' },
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

describe('JavaScript PackageManagerApp', () => {
  it('offers the tabs an npm-family registry supports, including its registries', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(
      texts(harness, '.tab').map((label) => label.replace(/\d+$/u, '')),
      ['Browse', 'Installed', 'Vulnerable', 'Updates', 'Consolidate', 'Sources'],
    );
  });

  it('counts packages on each tab', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.tab .count'), ['2', '1', '1', '1']);
  });

  it('renders package data as text, never as markup', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.equal(harness.document.querySelector('.package-description img'), null);
    assert.match(texts(harness, '.package-description')[0] ?? '', /<img src=x/u);
  });

  it('shows declared ranges and the version an update moves to', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.equal(texts(harness, '.package-name')[0], 'axios');
    assert.equal(texts(harness, '.version.target')[0], '1.7.2');
  });

  it('updates every package on the Updates tab with one message', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    (harness.document.querySelector('[data-key="update-all"]') as HTMLButtonElement).click();

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['axios'],
      projectUris: [WEB.uri, API.uri],
      type: 'updatePackages',
    });
  });

  it('sends only the picked project with Update all and a row Update', () => {
    const harness = mount({ projectFilter: WEB.uri, query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    (harness.document.querySelector('[data-key="update-all"]') as HTMLButtonElement).click();

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['axios'],
      projectUris: [WEB.uri],
      type: 'updatePackages',
    });

    (harness.document.querySelector('[data-key="update:axios"]') as HTMLButtonElement).click();

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['axios'],
      projectUris: [WEB.uri],
      type: 'updatePackages',
    });
  });

  describe('choosing updates and holding packages', () => {
    const HELD_AXIOS: InstalledPackage = {
      ...AXIOS,
      installs: AXIOS.installs.map((install) => ({ ...install, held: 'here' as const })),
    };
    const LODASH = installedPackage({
      id: 'lodash',
      installs: [{ ...installFor(WEB), updateVersion: '4.17.21' }],
      updateVersion: '4.17.21',
    });

    it('sends only the chosen packages with Update selected', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: state({ packages: [AXIOS, LODASH] }), type: 'state' });

      assert.equal(
        harness.document.querySelector('[data-key="select:lodash"]')?.getAttribute('aria-label'),
        'Select lodash',
      );
      (harness.document.querySelector('[data-key="select:lodash"]') as HTMLInputElement).click();
      (harness.document.querySelector('[data-key="update-selected"]') as HTMLButtonElement).click();

      assert.deepEqual(harness.posted.at(-1), {
        ids: ['lodash'],
        projectUris: [WEB.uri, API.uri],
        type: 'updatePackages',
      });
    });

    it('keeps a tick on a row a filter hides, but sends and counts only the rows shown', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: state({ packages: [AXIOS, LODASH] }), type: 'state' });
      const query = harness.document.querySelector<HTMLInputElement>('[data-key="query"]');
      const typed = (text: string): void => {
        const view = harness.document.defaultView;
        assert.ok(query && view);
        query.value = text;
        query.dispatchEvent(new view.Event('input'));
      };
      const updateSelected = (): HTMLButtonElement =>
        harness.document.querySelector('[data-key="update-selected"]') as HTMLButtonElement;

      (harness.document.querySelector('[data-key="select:lodash"]') as HTMLInputElement).click();
      (harness.document.querySelector('[data-key="select:axios"]') as HTMLInputElement).click();
      typed('axios');

      assert.equal(harness.document.querySelector('[data-key="select:lodash"]'), null);
      assert.equal(updateSelected().textContent, 'Update selected (1)');
      updateSelected().click();
      assert.deepEqual((harness.posted.at(-1) as { ids?: string[] }).ids, ['axios']);

      typed('');
      assert.equal(
        (harness.document.querySelector('[data-key="select:lodash"]') as HTMLInputElement).checked,
        true,
      );
      assert.equal(updateSelected().textContent, 'Update selected (2)');
    });

    it('marks a held package, gives it no tick box, disables its Update with the reason, and leaves it out of Update all', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({
        state: state({ packages: [HELD_AXIOS, LODASH] }),
        type: 'state',
      });

      assert.equal(harness.document.querySelector('[data-key="select:axios"]'), null);
      assert.equal(
        (harness.document.querySelector('[data-key="update:axios"]') as HTMLButtonElement).disabled,
        true,
      );
      assert.equal(
        harness.document.querySelector('[data-key="updates:axios"] .badge.held')?.textContent,
        'Held',
      );
      assert.match(texts(harness, '.row-note')[0] ?? '', /^Held: Update all, Update selected/u);

      (harness.document.querySelector('[data-key="update-all"]') as HTMLButtonElement).click();
      assert.deepEqual(harness.posted.at(-1), {
        ids: ['lodash'],
        projectUris: [WEB.uri, API.uri],
        type: 'updatePackages',
      });
    });

    it('holds and releases from the details, for the projects shown', () => {
      const harness = mount({
        projectFilter: WEB.uri,
        query: '',
        selectedId: 'axios',
        tab: 'installed',
      });
      harness.app.handleMessage({ state: state(), type: 'state' });
      (harness.document.querySelector('[data-key="details-hold"]') as HTMLButtonElement).click();

      assert.deepEqual(harness.posted.at(-1), {
        held: true,
        id: 'axios',
        projectUris: [WEB.uri],
        type: 'setHold',
      });
    });
  });

  it('consolidates from the Consolidate tab', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'consolidate' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    (
      harness.document.querySelector('[data-key="consolidate-package:axios"]') as HTMLButtonElement
    ).click();

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['axios'],
      projectUris: [WEB.uri, API.uri],
      type: 'consolidatePackages',
    });
  });

  it('lists a package under Consolidate only where the chosen project is off the target', () => {
    // left-pad is on the target in api and behind it in web: picking api leaves nothing to move.
    const leftPad = installedPackage({
      consolidationNeeded: true,
      consolidationVersion: '1.2.0',
      id: 'left-pad',
      installs: [
        { ...installFor(API), declaredVersion: '1.2.0' },
        { ...installFor(WEB), declaredVersion: '1.0.0' },
      ],
    });
    const onTarget = mount({ projectFilter: API.uri, query: '', tab: 'consolidate' });
    onTarget.app.handleMessage({ state: state({ packages: [leftPad] }), type: 'state' });

    assert.equal(
      onTarget.document.querySelector('[data-key="consolidate-package:left-pad"]'),
      null,
    );
    assert.equal(onTarget.document.querySelector('[data-key="consolidate-all"]'), null);

    const behind = mount({ projectFilter: WEB.uri, query: '', tab: 'consolidate' });
    behind.app.handleMessage({ state: state({ packages: [leftPad] }), type: 'state' });

    assert.ok(behind.document.querySelector('[data-key="consolidate-package:left-pad"]'));
  });

  it('disables Consolidate for a project whose engines.vscode is below the target, saying why', () => {
    const reason = '@types/vscode 1.120.0 needs VS Code 1.120; engines.vscode in web allows 1.116.';
    const types = installedPackage({
      consolidationNeeded: true,
      consolidationVersion: '1.120.0',
      id: '@types/vscode',
      installs: [
        { ...installFor(API), declaredVersion: '1.120.0', kind: 'development' },
        {
          ...installFor(WEB),
          consolidateBlockedReason: reason,
          declaredVersion: '1.110.0',
          kind: 'development',
        },
      ],
    });
    const harness = mount({ projectFilter: WEB.uri, query: '', tab: 'consolidate' });
    harness.app.handleMessage({ state: state({ packages: [types] }), type: 'state' });
    const action = harness.document.querySelector<HTMLButtonElement>(
      '[data-key="consolidate-package:@types/vscode"]',
    );

    assert.equal(action?.disabled, true);
    assert.equal(action?.title, '');
    assert.deepEqual(texts(harness, '.row-note'), [reason]);
  });

  it('disables Consolidate, saying why on the row, when nothing off the target can move', () => {
    const linked = installedPackage({
      consolidationNeeded: true,
      consolidationVersion: '1.2.0',
      id: 'left-pad',
      installs: [
        { ...installFor(API), declaredVersion: '1.2.0' },
        {
          ...installFor(WEB),
          declaredVersion: '1.0.0',
          updateBlockedReason: 'file:../left-pad is not a registry version range.',
        },
      ],
    });
    const harness = mount({ projectFilter: WEB.uri, query: '', tab: 'consolidate' });
    harness.app.handleMessage({ state: state({ packages: [linked] }), type: 'state' });
    const action = harness.document.querySelector<HTMLButtonElement>(
      '[data-key="consolidate-package:left-pad"]',
    );

    assert.equal(action?.disabled, true);
    assert.equal(action?.title, '');
    assert.match(
      texts(harness, '.row-note')[0] ?? '',
      /file:\.\.\/left-pad is not a registry version range/u,
    );
  });

  it('offers no bulk change, and says why, past the projects a message may name', () => {
    const many = Array.from({ length: 1001 }, (_, index) => ({
      ...WEB,
      name: `p${String(index)}`,
      uri: `file:///p${String(index)}/package.json`,
    }));
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state({ projects: [WEB, API, ...many] }), type: 'state' });
    const posted = harness.posted.length;

    assert.match(
      harness.document.body.textContent ?? '',
      /at most 1,000 projects\. Pick a project/u,
    );
    const updateAll = harness.document.querySelector<HTMLButtonElement>('[data-key="update-all"]');
    const update = harness.document.querySelector<HTMLButtonElement>('[data-key="update:axios"]');
    assert.equal(updateAll?.disabled, true);
    assert.equal(update?.disabled, true);
    updateAll?.click();
    assert.equal(harness.posted.length, posted);
  });

  it('sends only the picked project with Consolidate all and a row Consolidate', () => {
    const harness = mount({ projectFilter: API.uri, query: '', tab: 'consolidate' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    (harness.document.querySelector('[data-key="consolidate-all"]') as HTMLButtonElement).click();

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['axios'],
      projectUris: [API.uri],
      type: 'consolidatePackages',
    });

    (
      harness.document.querySelector('[data-key="consolidate-package:axios"]') as HTMLButtonElement
    ).click();

    assert.deepEqual(harness.posted.at(-1), {
      ids: ['axios'],
      projectUris: [API.uri],
      type: 'consolidatePackages',
    });
  });

  it('disables write actions without workspace trust', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
    harness.app.handleMessage({ state: state({ trusted: false }), type: 'state' });

    assert.equal(
      (harness.document.querySelector('[data-key="update-all"]') as HTMLButtonElement).disabled,
      true,
    );
    assert.match(texts(harness, '.notice')[0] ?? '', /Workspace trust/u);
  });

  it('warns about vulnerable packages from any tab', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.match(texts(harness, '.vulnerability-banner')[0] ?? '', /1 declared package has/u);
  });

  it('names the packages whose installed version is unknown on Updates and Vulnerable, not only on Vulnerable', () => {
    const unknown = installedPackage({
      id: 'left-pad',
      installs: [
        {
          kind: 'runtime',
          projectName: 'web',
          projectUri: WEB.uri,
          range: '^1.3.0',
          vulnerabilities: [],
        },
      ],
      ranges: ['^1.3.0'],
      vulnerabilityCheckGap: 'Not checked: no lockfile or installed copy says which version.',
    });

    for (const [tab, what] of [
      ['updates', 'updates'],
      ['vulnerable', 'vulnerabilities'],
    ] as const) {
      const harness = mount({ projectFilter: '', query: '', tab });
      harness.app.handleMessage({
        state: state({ packages: [AXIOS, REACT, unknown] }),
        type: 'state',
      });

      assert.ok(
        texts(harness, '.notice.warning').includes(
          `1 package was not checked for ${what}: left-pad.`,
        ),
        tab,
      );
    }

    const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state({ packages: [unknown] }), type: 'state' });
    assert.doesNotMatch(harness.document.body.textContent ?? '', /was not checked for/u);
  });

  it('names the first few unchecked packages and puts all of them behind Show all, open across redraws', async () => {
    const unknown = Array.from({ length: 213 }, (_, index) =>
      installedPackage({
        id: `unchecked-${String(index + 1).padStart(3, '0')}`,
        installs: [
          {
            kind: 'runtime',
            projectName: 'web',
            projectUri: WEB.uri,
            range: '^1.0.0',
            vulnerabilities: [],
          },
        ],
        ranges: ['^1.0.0'],
        vulnerabilityCheckGap: 'Not checked: no lockfile or installed copy says which version.',
      }),
    );
    const harness = mount({ projectFilter: '', query: '', tab: 'vulnerable' });
    const post = () =>
      harness.app.handleMessage({ state: state({ packages: [AXIOS, ...unknown] }), type: 'state' });

    post();

    const notice = harness.document.querySelector('.notice.warning');
    assert.match(
      notice?.textContent ?? '',
      /^213 packages were not checked for vulnerabilities: unchecked-001, unchecked-002, unchecked-003, unchecked-004, unchecked-005 and 208 more\.Show all 213/u,
    );
    assert.equal(notice?.querySelectorAll('.show-all-list li').length, 213);

    const details = notice?.querySelector('details');
    assert.ok(details);
    // The browser says a details element opened in a task of its own; wait for that event, not a
    // timer, because jsdom 31 can queue it after a zero-delay timeout.
    const toggled = new Promise<void>((resolve) => {
      details.addEventListener('toggle', () => resolve(), { once: true });
    });
    details.open = true;
    await toggled;
    post();

    assert.equal(
      harness.document.querySelector('.notice.warning details')?.hasAttribute('open'),
      true,
    );
  });

  it('hides the filters and forgets them when asked, and the toolbar while a package is open', () => {
    const harness = mount({ projectFilter: API.uri, query: 'ax', tab: 'installed' });
    harness.app.handleMessage({ state: state({ includePrerelease: true }), type: 'state' });
    const toolbar = harness.document.querySelector('.toolbar') as HTMLElement;
    const filtersState = (): unknown => harness.filters.at(-1);

    assert.deepEqual(filtersState(), { available: true, shown: true, type: 'filtersState' });

    harness.app.handleMessage({ shown: false, type: 'setFilters' });
    assert.equal(toolbar.hidden, true);
    assert.equal(harness.saved.at(-1)?.query, '');
    assert.equal(harness.saved.at(-1)?.projectFilter, API.uri);
    assert.equal(harness.saved.at(-1)?.filtersHidden, true);
    assert.equal(
      harness.posted.some((message) => message.type === 'setIncludePrerelease'),
      false,
    );
    assert.deepEqual(filtersState(), { available: true, shown: false, type: 'filtersState' });

    harness.app.handleMessage({ shown: true, type: 'setFilters' });
    assert.equal(toolbar.hidden, false);

    (harness.document.querySelector('[data-key="installed:axios"]') as HTMLButtonElement).click();
    assert.equal(toolbar.hidden, true);
    assert.deepEqual(filtersState(), { available: false, shown: true, type: 'filtersState' });
    assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
  });

  it('limits lists to the chosen project', () => {
    const harness = mount({ projectFilter: API.uri, query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(texts(harness, '.package-name'), ['axios']);
  });

  it('opens details and installs into the selected projects', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    const row = harness.document.querySelector('[data-key="installed:axios"]') as HTMLButtonElement;
    row.focus();
    row.click();

    // The row went with the list; Tab from here reaches the details, not the tabs at the top.
    assert.equal(
      (harness.document.activeElement as HTMLElement | null)?.dataset.key,
      'details-back',
    );

    const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
    assert.equal(request?.type, 'loadPackageDetails');

    if (request?.type !== 'loadPackageDetails') {
      return;
    }

    harness.app.handleMessage({
      details: DETAILS,
      requestId: request.requestId,
      type: 'packageDetails',
    });
    (harness.document.querySelector('[data-key="details-install"]') as HTMLButtonElement).click();

    // api's lockfile already has 1.7.2, so only web, which has the range's floor, is a target.
    const install = harness.posted.at(-1);
    assert.equal(install?.type, 'installPackage');
    assert.deepEqual(install?.type === 'installPackage' ? [...install.projectUris].sort() : [], [
      WEB.uri,
    ]);
  });

  describe('installing into a section', () => {
    const REACT_DETAILS: PackageDetails = {
      id: 'react',
      selected: { ...(DETAILS.selected as PackageVersionDetails), version: '18.3.0' },
      versions: [{ deprecated: false, prerelease: false, tags: ['latest'], version: '18.3.0' }],
    };
    const button = (harness: Harness, key: string): HTMLButtonElement =>
      harness.document.querySelector(`[data-key="${key}"]`) as HTMLButtonElement;
    const openReact = (): Harness => {
      const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      button(harness, 'installed:react').click();
      const request = harness.posted.find((message) => message.type === 'loadPackageDetails');

      if (request?.type !== 'loadPackageDetails') {
        throw new Error('The details were not requested.');
      }

      harness.app.handleMessage({
        details: REACT_DETAILS,
        requestId: request.requestId,
        type: 'packageDetails',
      });
      return harness;
    };

    it('offers dev and optional dependencies behind a disclosure, for projects that do not declare the package', () => {
      const harness = openReact();

      assert.equal(button(harness, 'details-install-development'), null);
      assert.equal(button(harness, 'details-install-more').getAttribute('aria-expanded'), 'false');
      // Only web declares react, so no selected project could take it in another section.
      assert.equal(button(harness, 'details-install-more').disabled, true);

      button(harness, `project:${API.uri}`).click();
      assert.equal(button(harness, 'details-install-more').disabled, false);
      button(harness, 'details-install-more').click();

      assert.equal(button(harness, 'details-install-more').getAttribute('aria-expanded'), 'true');
      assert.equal(
        button(harness, 'details-install-development').textContent,
        'Install 18.3.0 as a dev dependency',
      );
      assert.equal(
        button(harness, 'details-install-optional').textContent,
        'Install 18.3.0 as an optional dependency',
      );

      button(harness, 'details-install-development').click();
      button(harness, 'details-install-optional').click();

      assert.deepEqual(harness.posted.slice(-2), [
        {
          id: 'react',
          kind: 'development',
          projectUris: [API.uri],
          type: 'installPackage',
          version: '18.3.0',
        },
        {
          id: 'react',
          kind: 'optional',
          projectUris: [API.uri],
          type: 'installPackage',
          version: '18.3.0',
        },
      ]);
    });

    it('sends the plain Install without a section', () => {
      const harness = openReact();

      button(harness, `project:${API.uri}`).click();
      button(harness, 'details-install').click();

      const install = harness.posted.at(-1);
      assert.equal(install?.type, 'installPackage');
      assert.equal(install !== undefined && 'kind' in install, false);
    });

    it('keeps the disclosure open through a state post, and closes it with the details', () => {
      const harness = openReact();

      button(harness, `project:${API.uri}`).click();
      button(harness, 'details-install-more').click();
      harness.app.handleMessage({ state: state(), type: 'state' });

      assert.ok(button(harness, 'details-install-development'));

      button(harness, 'details-back').click();
      button(harness, 'installed:react').click();

      assert.equal(button(harness, 'details-install-development'), null);
    });
  });

  describe('the vulnerability warning in the details', () => {
    const open = (details: PackageDetails): Harness => {
      const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
      harness.app.handleMessage({ state: state(), type: 'state' });
      (harness.document.querySelector('[data-key="installed:axios"]') as HTMLButtonElement).click();
      const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
      harness.app.handleMessage({
        details,
        requestId: (request as { requestId: number }).requestId,
        type: 'packageDetails',
      });
      return harness;
    };
    const header = (harness: Harness, key: string): HTMLButtonElement | null =>
      harness.document.querySelector(`[data-key="${key}"]`);

    it('warns about the installed version before anything is opened, and says how severe', () => {
      const harness = open(DETAILS);
      const warning = header(harness, 'advisories');

      // The package is installed at 1.6.0 with a high advisory, though 1.7.2 is the one chosen.
      assert.match(warning?.textContent ?? '', /High severity/u);
      assert.match(warning?.textContent ?? '', /installed version has known vulnerabilities/u);
      assert.ok(harness.document.querySelector('.advisory-notice.severity-high'));
      assert.equal(warning?.getAttribute('aria-expanded'), 'false');

      warning?.click();

      assert.deepEqual(texts(harness, '.advisory-notice li'), [
        'High severity Advisory: 1.6.0 in web',
      ]);
    });

    it('also warns about the chosen version when that is a different one with its own advisories', () => {
      const harness = open({
        ...DETAILS,
        selected: {
          ...(DETAILS.selected as PackageVersionDetails),
          vulnerabilities: [
            { advisoryUrl: 'https://a.test/9', severity: 'moderate', title: 'ReDoS' },
          ],
        },
      });

      assert.ok(header(harness, 'advisories'));
      assert.match(header(harness, 'advisories-version')?.textContent ?? '', /Moderate severity/u);
      assert.ok(harness.document.querySelector('.advisory-notice.severity-moderate'));
    });

    it('does not repeat the installed version as the chosen one', () => {
      const harness = open({
        ...DETAILS,
        selected: {
          ...(DETAILS.selected as PackageVersionDetails),
          version: '1.6.0',
          vulnerabilities: [{ advisoryUrl: 'https://a.test/1', severity: 'high' }],
        },
      });

      assert.ok(header(harness, 'advisories'));
      assert.equal(header(harness, 'advisories-version'), null);
    });
  });

  it('disables Update, saying why, when the lockfile of every selected project has the version', () => {
    const harness = mount({ projectFilter: '', query: '', selectedId: 'axios', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    const request = harness.posted.find((message) => message.type === 'loadPackageDetails');

    if (request?.type !== 'loadPackageDetails') {
      assert.fail('details were not requested');
    }

    harness.app.handleMessage({
      details: DETAILS,
      requestId: request.requestId,
      type: 'packageDetails',
    });
    (harness.document.querySelector(`[data-key="project:${WEB.uri}"]`) as HTMLInputElement).click();
    const install = harness.document.querySelector('[data-key="details-install"]');

    assert.equal(install?.textContent, 'Already on 1.7.2');
    assert.equal((install as HTMLButtonElement).disabled, true);
  });

  it('treats the copy in node_modules like a lockfile: what is installed, not a guess from the range', () => {
    const installedAxios = {
      ...AXIOS,
      installs: AXIOS.installs.map((install) => ({
        ...install,
        baseline: '1.7.2',
        baselineSource: 'installed' as const,
      })),
    };
    const harness = mount({ projectFilter: '', query: '', selectedId: 'axios', tab: 'installed' });
    harness.app.handleMessage({ state: state({ packages: [installedAxios] }), type: 'state' });
    const request = harness.posted.find((message) => message.type === 'loadPackageDetails');

    if (request?.type !== 'loadPackageDetails') {
      assert.fail('details were not requested');
    }

    harness.app.handleMessage({
      details: DETAILS,
      requestId: request.requestId,
      type: 'packageDetails',
    });

    assert.deepEqual(texts(harness, '.project-choice .version-label'), [
      '^1.6.0 → 1.7.2',
      '^1.7.0 → 1.7.2',
    ]);
    assert.equal(
      harness.document.querySelector('[data-key="details-install"]')?.textContent,
      'Already on 1.7.2',
    );
  });

  describe("@types/vscode above a project's engine", () => {
    const TYPES = installedPackage({
      id: '@types/vscode',
      installs: [
        {
          baseline: '1.110.0',
          baselineSource: 'lockfile',
          kind: 'development',
          projectName: 'web',
          projectUri: WEB.uri,
          range: '^1.110.0',
          updateCapNote:
            '@types/vscode 1.120.0 needs VS Code 1.120; engines.vscode in web allows 1.116, so 1.116.1 is offered instead.',
          updateVersion: '1.116.1',
          vulnerabilities: [],
        },
      ],
      latestVersion: '1.120.0',
      ranges: ['^1.110.0'],
      updateVersion: '1.116.1',
    });
    const TYPES_DETAILS: PackageDetails = {
      engineLimit: { allows: '1.116', project: 'web' },
      id: '@types/vscode',
      selected: { ...(DETAILS.selected as PackageVersionDetails), version: '1.120.0' },
      versions: [
        {
          deprecated: false,
          needsVsCode: '1.120',
          prerelease: false,
          tags: ['latest'],
          version: '1.120.0',
        },
        { deprecated: false, prerelease: false, tags: [], version: '1.116.1' },
        { deprecated: false, prerelease: false, tags: [], version: '1.110.0' },
      ],
    };

    it('offers the capped version on the row and says why the latest is not offered', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'updates' });
      harness.app.handleMessage({ state: state({ packages: [TYPES] }), type: 'state' });

      assert.equal(texts(harness, '.version.target')[0], '1.116.1');
      assert.match(texts(harness, '.row-note')[0] ?? '', /1\.120\.0 needs VS Code 1\.120/u);
    });

    it('lists a version above the engine marked, and says so when it is chosen', () => {
      const harness = mount({
        projectFilter: '',
        query: '',
        selectedId: '@types/vscode',
        tab: 'installed',
      });
      harness.app.handleMessage({ state: state({ packages: [TYPES] }), type: 'state' });
      const request = harness.posted.find((message) => message.type === 'loadPackageDetails');

      if (request?.type !== 'loadPackageDetails') {
        assert.fail('details were not requested');
      }

      harness.app.handleMessage({
        details: TYPES_DETAILS,
        requestId: request.requestId,
        type: 'packageDetails',
      });

      assert.deepEqual(texts(harness, '[data-key="details-version"] option'), [
        '1.120.0 (latest, needs VS Code 1.120)',
        '1.116.1',
        '1.110.0 (installed)',
      ]);
      assert.deepEqual(texts(harness, '.version-picker + [role="note"]'), [
        '1.120.0 needs VS Code 1.120; engines.vscode in web allows 1.116.',
      ]);
    });
  });

  it('hides prerelease versions in the picker unless included', () => {
    const harness = mount({ projectFilter: '', query: '', selectedId: 'axios', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    const request = harness.posted.find((message) => message.type === 'loadPackageDetails');

    if (request?.type !== 'loadPackageDetails') {
      assert.fail('details were not requested');
    }

    harness.app.handleMessage({
      details: DETAILS,
      requestId: request.requestId,
      type: 'packageDetails',
    });

    assert.deepEqual(texts(harness, '[data-key="details-version"] option'), [
      '1.7.2 (latest, installed)',
      '1.6.0 (installed)',
    ]);
  });

  it('ignores details for a request that is no longer current', () => {
    const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    (harness.document.querySelector('[data-key="installed:axios"]') as HTMLButtonElement).click();
    harness.app.handleMessage({ details: DETAILS, requestId: 9999, type: 'packageDetails' });

    assert.equal(harness.document.querySelector('.metadata'), null);
  });

  it('searches the registry from the Browse tab and shows where results are installed', async () => {
    const harness = mount({ projectFilter: '', query: 'axios', tab: 'browse' });
    harness.app.handleMessage({ state: state(), type: 'state' });
    const search = harness.posted.find((message) => message.type === 'search');

    if (search?.type !== 'search') {
      assert.fail('no search was requested');
    }

    harness.app.handleMessage({
      append: false,
      errors: [],
      hasMore: true,
      requestId: search.requestId,
      results: [
        {
          description: 'HTTP client',
          id: 'axios',
          installedProjects: ['web'],
          installedRanges: ['^1.6.0'],
          publisher: 'jasonsaayman',
          version: '1.7.2',
        },
      ],
      type: 'searchResults',
    });

    assert.equal(texts(harness, '.package-name')[0], 'axios');
    assert.match(texts(harness, '.project-count')[0] ?? '', /1 project/u);
    assert.equal(texts(harness, '.publisher-name')[0], 'jasonsaayman');
    assert.ok(harness.document.querySelector('[data-key="load-more"]'));
  });

  it('opens the tab the host asks for and ignores unknown tabs', () => {
    const harness = mount();
    harness.app.handleMessage({ state: state(), type: 'state' });
    harness.app.handleMessage({ tab: 'updates', type: 'showTab' });

    assert.equal(harness.saved.at(-1)?.tab, 'updates');

    harness.app.handleMessage({ tab: 'bogus', type: 'showTab' } as never);
    assert.equal(harness.saved.at(-1)?.tab, 'updates');
  });

  describe('Sources tab', () => {
    const open = (overrides: Partial<PackageManagerState> = {}): Harness => {
      const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
      harness.app.handleMessage({ state: state(overrides), type: 'state' });
      return harness;
    };
    const control = (harness: Harness, key: string): HTMLButtonElement =>
      harness.document.querySelector(`[data-key="${key}"]`) as HTMLButtonElement;

    it('lists each registry with where it is declared and whether it is signed in', () => {
      const harness = open();

      assert.deepEqual(texts(harness, '.source-name'), [
        'Default registry',
        '@corp packages',
        '@mine packages',
      ]);
      assert.deepEqual(texts(harness, '.source-location'), [
        'registry.npmjs.org',
        'corp.example.test',
        'mine.example.test',
      ]);
      assert.deepEqual(texts(harness, '.source-origin'), [
        'Used when no .npmrc names one · Add a registry to override the public one.',
        'Declared in .npmrc · signed in with a token from .npmrc',
        'Declared in ~/.npmrc · This view does not edit it. Open it to change it.',
      ]);
      assert.equal(harness.document.querySelector('.source-status'), null);
    });

    it('hides the toolbar, the vulnerability banner and the lookup notice', () => {
      const harness = open({ lookupInProgress: true });

      assert.equal((harness.document.querySelector('.toolbar') as HTMLElement).hidden, true);
      assert.equal(harness.document.querySelector('.vulnerability-banner'), null);
      assert.doesNotMatch(harness.document.body.textContent ?? '', /Checking the registry/u);
    });

    it('asks the host to add a registry', () => {
      const harness = open();

      control(harness, 'add-source').click();

      assert.deepEqual(harness.posted.at(-1), { type: 'addSource' });
    });

    it('removes only registries the workspace .npmrc declares', () => {
      const harness = open();

      assert.equal(control(harness, 'source-remove:registry').disabled, true);
      assert.equal(control(harness, 'source-remove:@mine:registry').disabled, true);
      assert.equal(control(harness, 'source-remove:@corp:registry').disabled, false);

      control(harness, 'source-remove:@corp:registry').click();
      assert.deepEqual(harness.posted.at(-1), { key: '@corp:registry', type: 'removeSource' });
    });

    it('opens the file that declares a registry, but not the built-in default', () => {
      const harness = open();

      assert.equal(harness.document.querySelector('[data-key="source-open:registry"]'), null);
      control(harness, 'source-open:@mine:registry').click();

      assert.deepEqual(harness.posted.at(-1), {
        type: 'openFile',
        uri: 'file:///home/ann/.npmrc',
      });
    });

    it('names an Open button for its file and points it at the note that says the file can hold credentials', () => {
      const harness = open();
      const opener = control(harness, 'source-open:@mine:registry');
      const panel = harness.document.getElementById(opener.getAttribute('aria-describedby') ?? '');

      assert.equal(opener.getAttribute('aria-label'), 'Open ~/.npmrc');
      assert.equal(opener.textContent, 'Open');
      assert.equal(opener.hasAttribute('title'), false);
      assert.equal(panel?.textContent, CREDENTIAL_FILE_WARNING);
      assert.equal(panel?.hidden, true);
      assert.equal(
        control(harness, 'source-files-note').nextElementSibling,
        control(harness, 'add-source'),
      );

      control(harness, 'source-files-note').click();
      assert.equal(harness.document.getElementById('disclosure-source-files-note')?.hidden, false);
    });

    it('draws the note only when a registry has a file to open, since the buttons point at it', () => {
      const harness = open({ sources: state().sources.slice(0, 1) });

      assert.equal(harness.document.querySelector('[data-key^="source-open:"]'), null);
      assert.equal(harness.document.querySelector('[data-key="source-files-note"]'), null);
      assert.equal(harness.document.getElementById('disclosure-source-files-note'), null);
    });

    it('disables adding and removing without workspace trust', () => {
      const harness = open({ trusted: false });

      assert.equal(control(harness, 'add-source').disabled, true);
      assert.equal(control(harness, 'source-remove:@corp:registry').disabled, true);
    });

    it('says where a new registry is written in the view, not in a tooltip', () => {
      assert.equal(control(open(), 'add-source').title, '');
      assert.ok(texts(open(), '.notice').includes('A registry you add is written to .npmrc.'));

      const noFolder = state();
      delete (noFolder as { sourceTarget?: string }).sourceTarget;
      const harness = mount({ projectFilter: '', query: '', tab: 'sources' });
      harness.app.handleMessage({ state: noFolder, type: 'state' });

      assert.ok(texts(harness, '.notice').includes('Open a folder to add a registry.'));
    });

    it('says in the row why a registry cannot be removed, since the disabled button cannot be reached', () => {
      const harness = open();

      assert.equal(
        control(harness, 'source-remove:registry').title,
        'Add a registry to override the public one.',
      );
      assert.equal(
        control(harness, 'source-remove:@mine:registry').title,
        'This view does not edit it. Open it to change it.',
      );
      assert.equal(control(harness, 'source-remove:@corp:registry').title, '');
    });
  });

  describe('why a package was not checked for vulnerabilities', () => {
    const GAP = 'Not checked: no lockfile or installed copy says which version.';
    const UNKNOWN = installedPackage({
      id: 'left-pad',
      installs: [
        {
          kind: 'runtime',
          projectName: 'web',
          projectUri: WEB.uri,
          range: '^1.3.0',
          vulnerabilities: [],
        },
      ],
      ranges: ['^1.3.0'],
      vulnerabilityCheckGap: GAP,
    });

    it('is said in the details, in the project that declares the package, as well as on the row mark', () => {
      const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
      harness.app.handleMessage({ state: state({ packages: [UNKNOWN] }), type: 'state' });

      assert.equal(texts(harness, '.status-mark.unchecked').length, 1);
      (
        harness.document.querySelector('[data-key="installed:left-pad"]') as HTMLButtonElement
      ).click();
      const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
      harness.app.handleMessage({
        details: { ...DETAILS, id: 'left-pad' },
        requestId: (request as { requestId: number }).requestId,
        type: 'packageDetails',
      });

      const notes = [...harness.document.querySelectorAll('.project-choice')].map(
        (project) => project.textContent ?? '',
      );
      assert.equal(notes.filter((text) => text.includes(GAP)).length, 1, 'only web declares it');
    });
  });

  describe('a disabled button', () => {
    const BLOCKED_PROJECT: ProjectSummary = {
      ...WEB,
      writeBlockedReason: 'web has lockfiles for two package managers.',
    };
    const PEER = installedPackage({
      id: 'peer-only',
      installs: [
        {
          baseline: '1.0.0',
          baselineSource: 'lockfile',
          kind: 'peer',
          projectName: 'api',
          projectUri: API.uri,
          range: '^1.0.0',
          removeBlockedReason: 'Peer dependencies are edited in package.json.',
          updateBlockedReason: 'Peer dependencies are edited in package.json.',
          updateVersion: '1.1.0',
          vulnerabilities: [],
        },
      ],
      ranges: ['^1.0.0'],
      updateVersion: '1.1.0',
    });
    const STATES: [string, Partial<PackageManagerState>][] = [
      ['untrusted', { trusted: false }],
      ['busy', { operation: 'Installing axios' }],
      ['blocked', { projects: [BLOCKED_PROJECT, API] }],
      ['ready', {}],
    ];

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
          const harness = mount({ projectFilter: '', query: '', tab });
          harness.app.handleMessage({
            state: state({ packages: [AXIOS, REACT, PEER], ...overrides }),
            type: 'state',
          });

          checked += assertDisabledTitlesShown(harness.document.body, `${name}, ${tab}`);
        }

        for (const id of ['axios', 'react', 'peer-only']) {
          const harness = mount({ projectFilter: '', query: '', tab: 'installed' });
          harness.app.handleMessage({
            state: state({ packages: [AXIOS, REACT, PEER], ...overrides }),
            type: 'state',
          });
          (
            harness.document.querySelector(`[data-key="installed:${id}"]`) as HTMLButtonElement
          ).click();
          const request = harness.posted.find((message) => message.type === 'loadPackageDetails');
          harness.app.handleMessage({
            details: { ...DETAILS, id },
            requestId: (request as { requestId: number }).requestId,
            type: 'packageDetails',
          });

          checked += assertDisabledTitlesShown(harness.document.body, `${name}, ${id} open`);
        }
      }

      assert.ok(checked > 25, `looked at ${checked} disabled buttons`);
    });
  });
});
