import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import type { WebviewToExtensionMessage } from '../shared/messages';
import type {
  InstalledPackage,
  NugetSourceView,
  PackageDetails,
  PackageInstall,
  PackageManagerState,
  PackageVersionDetails,
  ProjectSummary,
} from '../shared/model';
import type { PersistedUiState } from '../webview/app';
import { CREDENTIAL_FILE_WARNING } from '../../../../src/family/webview/sourceList';
import { assertDisabledTitlesShown } from '../../../../src/family/test/support/disabledTitles';
import { PackageManagerApp } from '../webview/app';

const APP: ProjectSummary = {
  name: 'App',
  packages: [],
  relativePath: 'src/App/App.csproj',
  uri: 'file:///App.csproj',
};
const WORKER: ProjectSummary = {
  name: 'Worker',
  packages: [],
  relativePath: 'src/Worker/Worker.csproj',
  uri: 'file:///Worker.csproj',
};

function installedPackage(
  overrides: Partial<InstalledPackage> & Pick<InstalledPackage, 'id'>,
): InstalledPackage {
  return {
    consolidationNeeded: false,
    deprecated: false,
    installs: [],
    lookup: 'found',
    versions: [],
    ...overrides,
  };
}

const SERILOG = installedPackage({
  consolidationNeeded: true,
  deprecated: true,
  description: '<img src=x onerror="alert(1)">',
  highestSeverity: 'high',
  id: 'Serilog',
  installs: [
    {
      deprecation: { reasons: ['Legacy'] },
      projectName: 'App',
      projectUri: APP.uri,
      reference: { id: 'Serilog', version: '3.1.1', versionOrigin: 'project' },
      updateVersion: '4.2.0',
      vulnerabilities: [{ severity: 'high' }],
    },
    {
      projectName: 'Worker',
      projectUri: WORKER.uri,
      reference: {
        id: 'Serilog',
        updateBlockedReason: 'The version is set by the MSBuild expression $(SerilogVersion).',
        version: '4.0.0',
        versionOrigin: 'central',
        versionFile: {
          displayPath: 'Directory.Packages.props',
          uri: 'file:///Directory.Packages.props',
        },
      },
      updateVersion: '4.2.0',
      vulnerabilities: [],
    },
  ],
  latestVersion: '4.2.0',
  updateVersion: '4.2.0',
  versions: ['3.1.1', '4.0.0'],
});

const POLLY = installedPackage({
  id: 'Polly',
  installs: [
    {
      projectName: 'Worker',
      projectUri: WORKER.uri,
      reference: { id: 'Polly', version: '8.4.0', versionOrigin: 'project' },
      vulnerabilities: [],
    },
  ],
  versions: ['8.4.0'],
});

function source(
  overrides: Partial<NugetSourceView> & Pick<NugetSourceView, 'name'>,
): NugetSourceView {
  return {
    canRemove: true,
    canToggle: true,
    declaredIn: '/repo/NuGet.Config',
    enabled: true,
    place: 'feed.example.test',
    provenance: 'workspace',
    workspaceFolder: 'repo',
    workspaceFolderUri: 'file:///repo',
    ...overrides,
  };
}

function withoutDeclaration(value: NugetSourceView): NugetSourceView {
  const { declaredIn: _declaredIn, ...rest } = value;
  return rest;
}

function state(overrides: Partial<PackageManagerState> = {}): PackageManagerState {
  return {
    feeds: [
      { key: 'https://api.nuget.org/v3/index.json', kind: 'remote', name: 'nuget.org' },
      {
        key: 'http://old.example.test',
        kind: 'remote',
        name: 'Old',
        unsupportedReason: 'Plain HTTP sources are not queried.',
      },
    ],
    includePrerelease: false,
    lookupInProgress: false,
    packages: [POLLY, SERILOG],
    projects: [APP, WORKER],
    sources: [],
    status: 'ready',
    trusted: true,
    warnings: [],
    ...overrides,
  };
}

const SELECTED: PackageVersionDetails = {
  authors: 'Serilog Contributors',
  dependencyGroups: [
    { dependencies: [{ id: 'System.Memory', range: '>= 4.5.5' }], targetFramework: 'net8.0' },
  ],
  description: 'Structured logging',
  feedName: 'nuget.org',
  license: { expression: 'Apache-2.0' },
  projectUrl: 'https://serilog.net/',
  publisher: { name: 'serilog', ownersFrom: 'nuget.org', verified: true },
  reportsAdvisories: true,
  requireLicenseAcceptance: false,
  tags: ['logging'],
  version: '4.2.0',
  vulnerabilities: [],
};

const DETAILS: PackageDetails = {
  id: 'Serilog',
  selected: SELECTED,
  versions: [
    {
      deprecated: false,
      feedName: 'nuget.org',
      prerelease: true,
      version: '5.0.0-beta.1',
      vulnerable: false,
    },
    {
      deprecated: false,
      feedName: 'nuget.org',
      prerelease: false,
      version: '4.2.0',
      vulnerable: false,
    },
    {
      deprecated: true,
      feedName: 'nuget.org',
      prerelease: false,
      version: '3.1.1',
      vulnerable: true,
    },
  ],
};

describe('webview', () => {
  let dom: JSDOM;
  let posted: WebviewToExtensionMessage[];
  /** What the title bar's filter button was told, kept apart so `posted` is the user's intent. */
  let filters: WebviewToExtensionMessage[];
  let persisted: PersistedUiState | undefined;
  let root: HTMLElement;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body><div id="app"></div></body>');
    Object.assign(globalThis, {
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      window: dom.window,
    });
    posted = [];
    filters = [];
    persisted = undefined;
    root = dom.window.document.getElementById('app') as HTMLElement;
  });

  afterEach(() => {
    dom.window.close();
  });

  function createApp(initial?: PersistedUiState): PackageManagerApp {
    return new PackageManagerApp(
      root,
      {
        getState: () => initial,
        post: (message) => (message.type === 'filtersState' ? filters : posted).push(message),
        setState: (value) => {
          persisted = value;
        },
      },
      { searchDelayMs: 0 },
    );
  }

  function buttonNamed(text: string): HTMLButtonElement {
    const match = [...root.querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.trim().startsWith(text),
    );
    assert.ok(match, `Expected a button starting with "${text}"`);
    return match;
  }

  function lastPosted<Type extends WebviewToExtensionMessage['type']>(
    type: Type,
  ): Extract<WebviewToExtensionMessage, { type: Type }> {
    const message = [...posted].reverse().find((candidate) => candidate.type === type);
    assert.ok(message, `Expected a ${type} message`);
    return message as Extract<WebviewToExtensionMessage, { type: Type }>;
  }

  it('shows a loading state until the first state arrives, then renders installed packages', () => {
    const app = createApp();
    assert.match(root.textContent ?? '', /Discovering projects/u);

    app.handleMessage({ state: state(), type: 'state' });
    const rows = [...root.querySelectorAll('.package-row')];

    assert.deepEqual(
      rows.map((row) => row.querySelector('.package-name')?.childNodes[0]?.textContent),
      ['Polly', 'Serilog'],
    );
    assert.deepEqual(
      [...(rows[1]?.querySelectorAll('.package-title [role="img"]') ?? [])].map((mark) =>
        mark.getAttribute('aria-label'),
      ),
      ['Deprecated: Legacy.', 'Known vulnerability, high severity'],
    );
    assert.equal(rows[1]?.querySelector('.project-count')?.textContent, '2 projects');
    assert.equal(
      rows[1]?.querySelector('.project-count')?.getAttribute('aria-label'),
      'Installed in 2 projects: App, Worker',
    );
    assert.equal(rows[1]?.querySelector('.version.current')?.textContent, '2 versions');
    assert.equal(rows[1]?.querySelector('.version.target')?.textContent, '4.2.0');
    assert.equal(rows[0]?.querySelector('.version.target'), null);
  });

  it('renders untrusted feed text as text, never as markup', () => {
    const app = createApp();
    app.handleMessage({ state: state(), type: 'state' });

    assert.equal(root.querySelectorAll('img').length, 0);
    assert.match(root.textContent ?? '', /<img src=x onerror="alert\(1\)">/u);
  });

  it('scopes lists to the selected project and filters by name', () => {
    const app = createApp({ feedKey: '', projectFilter: APP.uri, query: '', tab: 'installed' });
    app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(
      [...root.querySelectorAll('.package-row .package-name')].map(
        (name) => name.childNodes[0]?.textContent,
      ),
      ['Serilog'],
    );
    assert.equal(root.querySelector('.package-row .version')?.textContent, '3.1.1');

    const input = root.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(input);
    input.value = 'zzz';
    input.dispatchEvent(new dom.window.Event('input'));

    assert.match(root.textContent ?? '', /No packages match the filter/u);
    assert.equal(persisted?.query, 'zzz');
  });

  it('lists updates and requests host-computed updates for every package', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'updates' });
    app.handleMessage({ state: state(), type: 'state' });

    assert.equal(root.querySelector('.tab.selected .count')?.textContent, '1');
    const row = root.querySelector('.package-row.with-action');
    assert.equal(row?.querySelector('.row-action')?.textContent, 'Update');
    assert.equal(row?.querySelector('.package-versions')?.textContent, '2 versions4.2.0');
    buttonNamed('Update all').click();
    assert.deepEqual(lastPosted('updatePackages').ids, ['Serilog']);
    assert.deepEqual(lastPosted('updatePackages').projectUris, [APP.uri, WORKER.uri]);
  });

  it('offers no update, and says why, past the projects a message may name', () => {
    const many = Array.from({ length: 1001 }, (_, index) => ({
      ...WORKER,
      name: `P${String(index)}`,
      uri: `file:///P${String(index)}.csproj`,
    }));
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'updates' });
    app.handleMessage({ state: state({ projects: [APP, WORKER, ...many] }), type: 'state' });

    assert.match(root.textContent ?? '', /at most 1,000 projects\. Pick a project/u);
    assert.equal(buttonNamed('Update all').disabled, true);
    assert.equal(root.querySelector<HTMLButtonElement>('.package-row .row-action')?.disabled, true);
  });

  it('gives choosable rows a tick box, and sends the chosen ones with Update selected', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'updates' });
    app.handleMessage({ state: state(), type: 'state' });

    const box = root.querySelector<HTMLInputElement>('[data-key="select:Serilog"]');
    assert.equal(box?.getAttribute('aria-label'), 'Select Serilog');
    box?.click();
    buttonNamed('Update selected (1)').click();
    assert.deepEqual(lastPosted('updatePackages'), {
      ids: ['Serilog'],
      projectUris: [APP.uri, WORKER.uri],
      type: 'updatePackages',
    });
  });

  it('marks a held package, with no tick box and its Update disabled, saying why', () => {
    const held = {
      ...SERILOG,
      installs: SERILOG.installs.map((install) => ({ ...install, held: 'here' as const })),
    };
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'updates' });
    app.handleMessage({ state: state({ packages: [POLLY, held] }), type: 'state' });

    assert.equal(root.querySelector('[data-key="select:Serilog"]'), null);
    assert.equal(root.querySelector('.package-row .badge.held')?.textContent, 'Held');
    assert.equal(root.querySelector<HTMLButtonElement>('.package-row .row-action')?.disabled, true);
    assert.match(root.textContent ?? '', /Held: Update all, Update selected/u);
  });

  it('sends only the picked project with Update all and a row Update', () => {
    const app = createApp({ feedKey: '', projectFilter: APP.uri, query: '', tab: 'updates' });
    app.handleMessage({ state: state(), type: 'state' });

    buttonNamed('Update all').click();
    assert.deepEqual(lastPosted('updatePackages'), {
      ids: ['Serilog'],
      projectUris: [APP.uri],
      type: 'updatePackages',
    });

    root.querySelector<HTMLButtonElement>('.package-row .row-action')?.click();
    assert.deepEqual(lastPosted('updatePackages'), {
      ids: ['Serilog'],
      projectUris: [APP.uri],
      type: 'updatePackages',
    });
  });

  it('lists only the vulnerable versions and projects, with the update that moves them', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'vulnerable' });
    app.handleMessage({ state: state(), type: 'state' });

    assert.equal(root.querySelector('.tab.selected')?.textContent, 'Vulnerable1');
    const rows = [...root.querySelectorAll('.package-row')];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.querySelector('.package-name')?.childNodes[0]?.textContent, 'Serilog');
    assert.equal(rows[0]?.querySelector('.version.current')?.textContent, '3.1.1');
    assert.equal(rows[0]?.querySelector('.project-count')?.textContent, '1 project');
    assert.equal(rows[0]?.querySelector('.version.target')?.textContent, '4.2.0');

    rows[0]?.querySelector<HTMLButtonElement>('.row-action')?.click();
    assert.deepEqual(lastPosted('updatePackages').ids, ['Serilog']);
  });

  it('shows only the sources on the Sources tab: no toolbar, banner or lookup notice', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'sources' });
    app.handleMessage({ state: state({ lookupInProgress: true }), type: 'state' });

    assert.equal((root.querySelector('.toolbar') as HTMLElement).hidden, true);
    assert.equal(root.querySelector('.vulnerability-banner'), null);
    assert.doesNotMatch(root.textContent ?? '', /Checking package sources/u);
  });

  it('keeps a banner on the other tabs until the vulnerable packages are shown', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'installed' });
    app.handleMessage({ state: state(), type: 'state' });

    const banner = root.querySelector('.vulnerability-banner');
    assert.match(banner?.textContent ?? '', /^1 installed package has known vulnerabilities\./u);
    assert.ok(banner?.classList.contains('severe'));

    buttonNamed('Show').click();
    assert.equal(persisted?.tab, 'vulnerable');
    assert.equal(root.querySelector('.vulnerability-banner'), null);
  });

  it('does not mark a moderate advisory as severe, nor show a banner without one', () => {
    const moderate = installedPackage({
      id: 'Polly',
      installs: [
        {
          projectName: 'Worker',
          projectUri: WORKER.uri,
          reference: { id: 'Polly', version: '8.4.0', versionOrigin: 'project' },
          vulnerabilities: [{ severity: 'moderate' }],
        },
      ],
      highestSeverity: 'moderate',
    });
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'installed' });
    app.handleMessage({ state: state({ packages: [moderate] }), type: 'state' });
    assert.equal(root.querySelector('.vulnerability-banner.severe'), null);
    assert.ok(root.querySelector('.vulnerability-banner'));

    app.handleMessage({ state: state({ packages: [POLLY] }), type: 'state' });
    assert.equal(root.querySelector('.vulnerability-banner'), null);
  });

  it('says which packages could not be checked, rather than implying they are safe', () => {
    const internal = installedPackage({
      advisoriesUnavailableFrom: 'Local',
      id: 'Internal.Lib',
      installs: [
        {
          advisoriesUnavailableFrom: 'Local',
          projectName: 'App',
          projectUri: APP.uri,
          reference: { id: 'Internal.Lib', version: '2.0.0', versionOrigin: 'project' },
          vulnerabilities: [],
        },
      ],
    });
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'installed' });
    app.handleMessage({ state: state({ packages: [internal] }), type: 'state' });

    assert.match(
      root.querySelector('.status-mark.unchecked')?.getAttribute('aria-label') ?? '',
      /^Not checked for vulnerabilities: Local /u,
    );

    app.handleMessage({ tab: 'vulnerable', type: 'showTab' });
    assert.match(
      root.querySelector('.notice.warning')?.textContent ?? '',
      /1 installed package comes from sources that report no vulnerability data, so it was not checked: Internal\.Lib\./u,
    );
    assert.match(root.textContent ?? '', /No known vulnerabilities were reported/u);
  });

  it('disables package changes while an operation runs or the workspace is untrusted', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'updates' });
    app.handleMessage({ state: state({ operation: 'Installing Serilog 4.2.0' }), type: 'state' });

    assert.equal(buttonNamed('Update all').disabled, true);
    assert.match(root.textContent ?? '', /Installing Serilog 4\.2\.0\.\.\./u);

    app.handleMessage({ state: state({ trusted: false }), type: 'state' });
    assert.equal(buttonNamed('Update all').disabled, true);
    assert.match(root.textContent ?? '', /Workspace trust is required/u);
  });

  it('offers source actions only where provenance allows them', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'sources' });
    app.handleMessage({
      state: state({
        sources: [
          source({ name: 'Workspace feed' }),
          source({
            actionBlockedReason:
              'Declared in /home/me/.nuget/NuGet/NuGet.Config; change it in that file.',
            canRemove: false,
            canToggle: false,
            declaredIn: '/home/me/.nuget/NuGet/NuGet.Config',
            name: 'nuget.org',
            provenance: 'inherited',
          }),
          withoutDeclaration(
            source({ canRemove: false, canToggle: false, name: 'Mystery', provenance: 'unknown' }),
          ),
        ],
      }),
      type: 'state',
    });
    const [workspace, inherited, unknown] = [...root.querySelectorAll('.source')];
    const buttonsOf = (element: Element | undefined): HTMLButtonElement[] => [
      ...(element?.querySelectorAll('button') ?? []),
    ];

    assert.deepEqual(
      buttonsOf(workspace).map((candidate) => [candidate.textContent, candidate.disabled]),
      [
        ['Open', false],
        ['Disable', false],
        ['Remove', false],
      ],
    );
    assert.deepEqual(
      buttonsOf(inherited).map((candidate) => [candidate.textContent, candidate.disabled]),
      [
        ['Open', false],
        ['Disable', true],
        ['Remove', true],
      ],
    );
    assert.match(buttonsOf(inherited)[2]?.title ?? '', /Declared in/u);
    assert.match(inherited?.textContent ?? '', /Inherited from \/home\/me\/\.nuget/u);
    assert.deepEqual(
      buttonsOf(unknown).map((candidate) => candidate.textContent),
      ['Disable', 'Remove'],
    );

    buttonsOf(workspace)[1]?.click();
    assert.deepEqual(lastPosted('setSourceEnabled'), {
      enabled: false,
      name: 'Workspace feed',
      type: 'setSourceEnabled',
      workspaceFolderUri: 'file:///repo',
    });
    buttonsOf(inherited)[0]?.click();
    assert.equal(lastPosted('openSourceConfig').name, 'nuget.org');
  });

  it('says where a source is, and points the Open button at the note that says opening its file shows what it holds', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'sources' });
    app.handleMessage({
      state: state({ sources: [source({ name: 'Workspace feed' })] }),
      type: 'state',
    });
    const open = root.querySelector<HTMLButtonElement>('.source button');

    assert.equal(root.querySelector('.source-location')?.textContent, 'feed.example.test');
    assert.equal(open?.textContent, 'Open');
    assert.equal(open?.getAttribute('aria-label'), 'Open /repo/NuGet.Config');
    assert.equal(open?.hasAttribute('title'), false);

    const panel = root.ownerDocument.getElementById(open?.getAttribute('aria-describedby') ?? '');
    const note = root.querySelector<HTMLButtonElement>('[data-key="source-files-note"]');

    assert.equal(panel?.textContent, CREDENTIAL_FILE_WARNING);
    assert.equal(panel?.hidden, true);
    assert.equal(note?.nextElementSibling, root.querySelector('[data-key="add-source"]'));
    note?.click();
    assert.equal(root.ownerDocument.getElementById('disclosure-source-files-note')?.hidden, false);
  });

  it('draws the note about Open only when a source has a file to open, since the buttons point at it', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'sources' });
    app.handleMessage({
      state: state({
        sources: [
          withoutDeclaration(
            source({ canRemove: false, canToggle: false, name: 'Mystery', provenance: 'unknown' }),
          ),
        ],
      }),
      type: 'state',
    });

    assert.equal(root.querySelector('[data-key^="source-open:"]'), null);
    assert.equal(root.querySelector('[data-key="source-files-note"]'), null);
    assert.equal(root.ownerDocument.getElementById('disclosure-source-files-note'), null);
  });

  it('searches only the feed the host named, not a saved choice that names none now', () => {
    const feeds = [{ key: 'feed-0123456789abcdef', kind: 'remote', name: 'Private' }] as const;

    for (const [saved, sent] of [
      ['feed-0123456789abcdef', 'feed-0123456789abcdef'],
      ['https://old.example.test/index.json', undefined],
    ] as const) {
      root.replaceChildren();
      const app = createApp({ feedKey: saved, projectFilter: '', query: '', tab: 'installed' });
      app.handleMessage({ state: state({ feeds }), type: 'state' });
      buttonNamed('Browse').click();

      assert.equal(lastPosted('search').feedKey, sent, saved);
    }
  });

  it('searches when browsing and ignores responses to superseded searches', async () => {
    const app = createApp();
    app.handleMessage({ state: state(), type: 'state' });
    buttonNamed('Browse').click();
    const first = lastPosted('search');

    const input = root.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(input);
    input.value = 'serilog';
    input.dispatchEvent(new dom.window.Event('input'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = lastPosted('search');
    assert.equal(second.query, 'serilog');

    app.handleMessage({
      append: false,
      errors: [],
      hasMore: false,
      requestId: first.requestId,
      results: [
        { feedName: 'nuget.org', id: 'Stale.Result', installedVersions: [], version: '1.0.0' },
      ],
      type: 'searchResults',
    });
    assert.doesNotMatch(root.textContent ?? '', /Stale\.Result/u);

    app.handleMessage({
      append: false,
      errors: ['Private: requires authentication'],
      hasMore: true,
      requestId: second.requestId,
      results: [
        {
          deprecation: { reasons: ['Legacy'] },
          description: 'Structured logging',
          feedName: 'nuget.org',
          highestSeverity: 'high',
          id: 'Serilog',
          installedVersions: ['3.1.1'],
          publisher: { name: 'serilog', ownersFrom: 'nuget.org', verified: true },
          totalDownloads: 3_300_000_000,
          version: '4.2.0',
        },
      ],
      type: 'searchResults',
    });

    assert.match(root.textContent ?? '', /Serilog/u);
    const result = root.querySelector('.package-row');
    assert.equal(
      result?.querySelector('.package-publisher')?.textContent,
      'serilog· 3.3B downloads · nuget.org',
    );
    assert.ok(result?.querySelector('[aria-label="Verified owner"]'));
    assert.ok(result?.querySelector('.status-mark.deprecated'));
    assert.ok(result?.querySelector('.status-mark.vulnerable.high'));
    assert.equal(
      result?.querySelector('.project-count')?.getAttribute('aria-label'),
      'Installed in 2 projects: App, Worker',
    );
    assert.equal(result?.querySelector('.version.target')?.textContent, '4.2.0');
    assert.match(
      root.querySelector('.notice.error')?.textContent ?? '',
      /requires authentication/u,
    );
    assert.match(root.textContent ?? '', /Plain HTTP sources are not queried/u);

    buttonNamed('Load more').click();
    assert.equal(lastPosted('search').skip, 1);
  });

  it('re-runs the search when the prerelease setting changes', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: 'x', tab: 'browse' });
    app.handleMessage({ state: state(), type: 'state' });
    const before = posted.filter((message) => message.type === 'search').length;

    const checkbox = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][0];
    assert.ok(checkbox);
    checkbox.checked = true;
    checkbox.dispatchEvent(new dom.window.Event('change'));
    assert.equal(lastPosted('setIncludePrerelease').includePrerelease, true);

    app.handleMessage({ state: state({ includePrerelease: true }), type: 'state' });
    assert.equal(posted.filter((message) => message.type === 'search').length, before + 1);
  });

  it('shows package details and installs the chosen version into selectable projects', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'updates' });
    app.handleMessage({ state: state(), type: 'state' });
    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    const request = lastPosted('loadPackageDetails');
    assert.deepEqual(request, {
      id: 'Serilog',
      requestId: request.requestId,
      type: 'loadPackageDetails',
      version: '4.2.0',
    });

    app.handleMessage({
      details: { ...DETAILS, id: 'Stale' },
      requestId: request.requestId - 1,
      type: 'packageDetails',
    });
    assert.doesNotMatch(root.textContent ?? '', /Stale/u);

    app.handleMessage({ details: DETAILS, requestId: request.requestId, type: 'packageDetails' });

    const options = [...root.querySelectorAll('select[aria-label="Version"] option')].map(
      (option) => option.textContent,
    );
    assert.deepEqual(options, ['4.2.0', '3.1.1 (installed, deprecated, vulnerable)']);
    assert.match(root.textContent ?? '', /System\.Memory \(>= 4\.5\.5\)/u);
    const owners = [...root.querySelectorAll('.metadata dt')].find(
      (term) => term.textContent === 'Owners',
    )?.nextElementSibling;
    assert.equal(owners?.textContent, 'serilog');
    assert.equal(
      owners?.querySelector('[role="img"]')?.getAttribute('aria-label'),
      'Verified owner',
    );
    assert.equal(
      root.querySelector<HTMLAnchorElement>('a[href^="https://licenses.nuget.org/"]')?.textContent,
      'Apache-2.0',
    );
    assert.match(root.textContent ?? '', /\$\(SerilogVersion\)/u);

    const install = buttonNamed('Update 4.2.0');
    assert.equal(install.disabled, false);
    install.click();
    // Opened from Updates, so the install is the row's update, which a hold blocks.
    assert.deepEqual(lastPosted('installPackage'), {
      id: 'Serilog',
      origin: 'updates',
      projectUris: [APP.uri],
      type: 'installPackage',
      version: '4.2.0',
    });

    buttonNamed('Uninstall').click();
    assert.deepEqual(lastPosted('uninstallPackage').projectUris, [APP.uri, WORKER.uri]);
  });

  it('disables Update, saying why, when every selected project already has the chosen version', () => {
    const { updateVersion: _moved, ...app4 } = SERILOG.installs[0] as PackageInstall;
    const current = installedPackage({
      id: 'Serilog',
      installs: [
        { ...app4, reference: { id: 'Serilog', version: '4.2.0', versionOrigin: 'project' } },
      ],
      versions: ['4.2.0'],
    });
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'installed' });
    app.handleMessage({ state: state({ packages: [current] }), type: 'state' });
    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    const request = lastPosted('loadPackageDetails');

    app.handleMessage({ details: DETAILS, requestId: request.requestId, type: 'packageDetails' });

    const install = buttonNamed('Already on 4.2.0');
    assert.equal(install.disabled, true);
    assert.equal(buttonNamed('Uninstall').disabled, false);
  });

  it('hides the filters when asked, and the toolbar and banner while a package is open', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: 'ser', tab: 'installed' });
    app.handleMessage({ state: state(), type: 'state' });

    assert.deepEqual(filters.at(-1), {
      available: true,
      shown: true,
      type: 'filtersState',
    });
    app.handleMessage({ shown: false, type: 'setFilters' });
    assert.equal(root.querySelector<HTMLElement>('.toolbar')?.hidden, true);
    assert.equal(root.querySelector<HTMLInputElement>('.search input')?.value, '');
    assert.deepEqual(filters.at(-1), {
      available: true,
      shown: false,
      type: 'filtersState',
    });
    app.handleMessage({ shown: true, type: 'setFilters' });
    assert.equal(root.querySelector<HTMLElement>('.toolbar')?.hidden, false);

    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    assert.equal(root.querySelector<HTMLElement>('.toolbar')?.hidden, true);
    assert.equal(root.querySelector('.vulnerability-banner'), null);
  });

  it('warns about the installed version in the details, before it is opened, and says how severe', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'installed' });
    app.handleMessage({ state: state({ packages: [SERILOG] }), type: 'state' });
    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    const request = lastPosted('loadPackageDetails');

    // The chosen version is 4.2.0, which has no advisory; the installed 3.1.1 has a high one.
    app.handleMessage({ details: DETAILS, requestId: request.requestId, type: 'packageDetails' });

    const warning = root.querySelector<HTMLButtonElement>('[data-key="advisories"]');
    assert.match(warning?.textContent ?? '', /High severity/u);
    assert.match(warning?.textContent ?? '', /installed version has known vulnerabilities/u);
    assert.ok(root.querySelector('.advisory-notice.severity-high'));
    assert.equal(warning?.getAttribute('aria-expanded'), 'false');
    assert.equal(root.querySelector('[data-key="advisories-version"]'), null);

    warning?.click();

    assert.deepEqual(
      [...root.querySelectorAll('.advisory-notice li')].map((item) => item.textContent),
      ['High severity Advisory: 3.1.1 in App'],
    );
  });

  it('consolidates to the host-chosen version even when no source lists it', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'consolidate' });
    app.handleMessage({
      state: state({ packages: [POLLY, { ...SERILOG, consolidationVersion: '4.0.0' }] }),
      type: 'state',
    });
    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    const request = lastPosted('loadPackageDetails');
    assert.equal(request.version, '4.0.0');

    app.handleMessage({ details: DETAILS, requestId: request.requestId, type: 'packageDetails' });
    const select = root.querySelector<HTMLSelectElement>('select[aria-label="Version"]');
    assert.equal(select?.value, '4.0.0');
    assert.equal(select?.selectedOptions[0]?.textContent, '4.0.0 (not listed by any source)');
    assert.ok(buttonNamed('Update 4.0.0'));
  });

  it('starts a held project unticked in a Consolidate row, and says the install is a consolidation', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'consolidate' });
    const held = {
      ...SERILOG,
      consolidationVersion: '4.0.0',
      installs: SERILOG.installs.map((install) =>
        install.projectUri === WORKER.uri ? { ...install, held: 'here' as const } : install,
      ),
    };
    app.handleMessage({ state: state({ packages: [POLLY, held] }), type: 'state' });
    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    app.handleMessage({
      details: DETAILS,
      requestId: lastPosted('loadPackageDetails').requestId,
      type: 'packageDetails',
    });

    assert.deepEqual(
      [...root.querySelectorAll<HTMLInputElement>('.project-choice input[type="checkbox"]')].map(
        (box) => box.checked,
      ),
      [true, false],
    );

    buttonNamed('Update 4.0.0').click();
    const install = lastPosted('installPackage');
    assert.equal(install.origin, 'consolidate');
    assert.deepEqual(install.projectUris, [APP.uri]);
  });

  it('sends no origin for an install from Browse, which a hold does not block', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'browse' });
    app.handleMessage({ state: state(), type: 'state' });
    app.handleMessage({
      append: false,
      errors: [],
      hasMore: false,
      requestId: lastPosted('search').requestId,
      results: [{ feedName: 'nuget.org', id: 'Serilog', installedVersions: [], version: '4.2.0' }],
      type: 'searchResults',
    });
    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    app.handleMessage({
      details: DETAILS,
      requestId: lastPosted('loadPackageDetails').requestId,
      type: 'packageDetails',
    });
    const action = [...root.querySelectorAll<HTMLButtonElement>('.details button')].find(
      (button) => /^(Install|Update) /u.test(button.textContent ?? '') && !button.disabled,
    );
    assert.ok(action);
    action.click();

    assert.equal(lastPosted('installPackage').origin, undefined);
  });

  it('keeps project checkbox selections across state updates and requests other versions', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'browse' });
    app.handleMessage({ state: state(), type: 'state' });
    app.handleMessage({
      append: false,
      errors: [],
      hasMore: false,
      requestId: lastPosted('search').requestId,
      results: [{ feedName: 'nuget.org', id: 'Dapper', installedVersions: [], version: '2.1.35' }],
      type: 'searchResults',
    });
    root.querySelector<HTMLButtonElement>('.row-main')?.click();
    const request = lastPosted('loadPackageDetails');
    app.handleMessage({
      details: {
        id: 'Dapper',
        selected: { ...SELECTED, version: '2.1.35' },
        versions: [
          {
            deprecated: false,
            feedName: 'nuget.org',
            prerelease: false,
            version: '2.1.35',
            vulnerable: false,
          },
          {
            deprecated: false,
            feedName: 'nuget.org',
            prerelease: false,
            version: '2.0.0',
            vulnerable: false,
          },
        ],
      },
      requestId: request.requestId,
      type: 'packageDetails',
    });

    assert.equal(buttonNamed('Install 2.1.35').disabled, true);
    const workerCheckbox = [
      ...root.querySelectorAll<HTMLInputElement>('.project-choice input[type="checkbox"]'),
    ][1];
    assert.ok(workerCheckbox);
    workerCheckbox.checked = true;
    workerCheckbox.dispatchEvent(new dom.window.Event('change'));
    app.handleMessage({ state: state({ lookupInProgress: true }), type: 'state' });

    assert.equal(
      root.querySelectorAll<HTMLInputElement>('.project-choice input:checked').length,
      1,
    );
    buttonNamed('Install 2.1.35').click();
    assert.deepEqual(lastPosted('installPackage').projectUris, [WORKER.uri]);

    const select = root.querySelector<HTMLSelectElement>('select[aria-label="Version"]');
    assert.ok(select);
    select.value = '2.0.0';
    select.dispatchEvent(new dom.window.Event('change'));
    assert.equal(lastPosted('loadPackageDetails').version, '2.0.0');
  });

  it('shows host icons and ignores anything that is not an image data URI', () => {
    const app = createApp();
    app.handleMessage({
      state: state({
        packages: [
          { ...POLLY, iconKey: 'polly' },
          { ...SERILOG, iconKey: 'serilog' },
        ],
      }),
      type: 'state',
    });
    app.handleMessage({
      icons: {
        polly: 'data:image/png;base64,AAAA',
        serilog: 'https://tracker.example.test/pixel.png',
      },
      type: 'icons',
    });

    assert.deepEqual(
      [...root.querySelectorAll('img')].map((image) => image.getAttribute('src')),
      ['data:image/png;base64,AAAA'],
    );
  });

  it('keeps the search box focused, with its caret, while updates re-render the view', () => {
    const app = createApp();
    app.handleMessage({ state: state(), type: 'state' });
    const input = root.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(input);
    input.focus();
    input.value = 'serilog';
    input.setSelectionRange(3, 3);
    const observer = new dom.window.MutationObserver(() => undefined);
    observer.observe(root, { childList: true, subtree: true });

    app.handleMessage({ state: state({ lookupInProgress: true }), type: 'state' });
    app.handleMessage({ icons: { serilog: 'data:image/png;base64,AAAA' }, type: 'icons' });
    const removed = observer.takeRecords().flatMap((record) => [...record.removedNodes]);
    observer.disconnect();

    assert.ok(removed.length > 0, 'Expected the view to re-render');
    assert.equal(
      removed.some((node) => node === input || node.contains(input)),
      false,
      'The search box must never be detached while the user may be typing',
    );
    assert.equal(dom.window.document.activeElement, input);
    assert.equal(input.selectionStart, 3);
  });

  it('reports load failures and restores the persisted tab', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'sources' });
    app.handleMessage({
      state: state({ status: 'error', warnings: ['Package information could not be loaded.'] }),
      type: 'state',
    });

    assert.match(root.querySelector('.notice.error')?.textContent ?? '', /could not be loaded/u);
    assert.equal(root.querySelector('.tab.selected')?.textContent, 'Sources');
    buttonNamed('Installed').click();
    assert.equal(persisted?.tab, 'installed');
  });

  it('opens the tab the host asks for and ignores unknown tabs', () => {
    const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'browse' });
    app.handleMessage({ state: state(), type: 'state' });

    app.handleMessage({ tab: 'updates', type: 'showTab' });
    assert.equal(root.querySelector('.tab.selected')?.textContent, 'Updates1');
    assert.equal(persisted?.tab, 'updates');

    app.handleMessage({ tab: 'settings', type: 'showTab' });
    assert.equal(persisted?.tab, 'updates');
  });

  describe('why an action is unavailable', () => {
    const INHERITED = source({
      actionBlockedReason:
        'Declared in /home/me/.nuget/NuGet/NuGet.Config; change it in that file.',
      canRemove: false,
      canToggle: false,
      declaredIn: '/home/me/.nuget/NuGet/NuGet.Config',
      name: 'nuget.org',
      provenance: 'inherited',
    });
    const DISABLED_ELSEWHERE = source({
      actionBlockedReason:
        'Disabled by /home/me/.nuget/NuGet/NuGet.Config; enable it in that file.',
      canToggle: false,
      disabledIn: '/home/me/.nuget/NuGet/NuGet.Config',
      enabled: false,
      name: 'Private',
    });
    const DISABLED_HERE = source({
      disabledIn: '/repo/NuGet.Config',
      enabled: false,
      name: 'Local',
    });
    const sources = [
      source({ name: 'Workspace feed' }),
      INHERITED,
      DISABLED_ELSEWHERE,
      DISABLED_HERE,
      withoutDeclaration(
        source({
          actionBlockedReason:
            'The configuration file that declares this source could not be determined.',
          canRemove: false,
          canToggle: false,
          name: 'Mystery',
          provenance: 'unknown',
        }),
      ),
    ];

    it('is said in the row, because the disabled button cannot be reached and a tooltip is only a hover', () => {
      const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'sources' });
      app.handleMessage({ state: state({ sources }), type: 'state' });
      const origins = [...root.querySelectorAll('.source-origin')].map((row) => row.textContent);

      assert.deepEqual(origins, [
        'repo · workspace NuGet.Config',
        'Inherited from /home/me/.nuget/NuGet/NuGet.Config · Declared in /home/me/.nuget/NuGet/NuGet.Config; change it in that file.',
        'repo · workspace NuGet.Config · Disabled by /home/me/.nuget/NuGet/NuGet.Config; enable it in that file.',
        'repo · workspace NuGet.Config · Disabled by /repo/NuGet.Config',
        'Origin unknown · The configuration file that declares this source could not be determined.',
      ]);
      assert.equal(root.querySelector('.source-state[title]'), null);
    });

    it('has a tooltip on a disabled button only when the view says the same in text, in every state', () => {
      let checked = 0;

      for (const [name, overrides] of [
        ['untrusted', { trusted: false }],
        ['busy', { operation: 'Installing Serilog 4.2.0' }],
        ['ready', {}],
      ] as const) {
        for (const tab of [
          'installed',
          'vulnerable',
          'updates',
          'consolidate',
          'sources',
        ] as const) {
          root.replaceChildren();
          const app = createApp({ feedKey: '', projectFilter: '', query: '', tab });
          app.handleMessage({ state: state({ sources, ...overrides }), type: 'state' });

          checked += assertDisabledTitlesShown(root, `${name}, ${tab}`);
        }

        for (const id of ['Serilog', 'Polly']) {
          root.replaceChildren();
          const app = createApp({ feedKey: '', projectFilter: '', query: '', tab: 'installed' });
          app.handleMessage({ state: state({ sources, ...overrides }), type: 'state' });
          root.querySelector<HTMLButtonElement>(`[data-key="installed:${id}"]`)?.click();
          const request = lastPosted('loadPackageDetails');
          app.handleMessage({
            details: { ...DETAILS, id },
            requestId: request.requestId,
            type: 'packageDetails',
          });

          checked += assertDisabledTitlesShown(root, `${name}, ${id} open`);
        }
      }

      assert.ok(checked > 20, `looked at ${checked} disabled buttons`);
    });
  });
});
