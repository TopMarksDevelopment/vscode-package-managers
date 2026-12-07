// What the Python view is shown, all four phases (reading, checks, changes and Sources): a uv project
// with no lock that Create uv.lock is offered for, a Poetry project whose tool was not found (the
// reason names a setting, which has no space to break at), a requirements file nothing is changed in,
// a package that has an advisory where it is pinned and is unchecked where it is a range, a yanked
// pin, a package held back by the project's Python, one pinned to an index that is not asked, one
// PyPI does not have, a folder dependency, packages Consolidate moves, holds and leaves out, and the
// indexes of each tool with and without a credential.
const NO_LOCK =
  'No uv.lock: every uv command would create one, locking whatever the index answers at that moment, so nothing is changed here. Create uv.lock to record the versions first.';
const NO_POETRY = 'Poetry was not found on the PATH. Set topMarksPythonPackageManager.poetryPath.';
const READ_ONLY =
  'A requirements file is never changed from here: pip has no command that edits one, and this view does not edit one itself.';
const NO_VERSION = 'No version is locked or pinned, so there is nothing to compare.';

const APP = {
  canCreateLock: true,
  changeBlockedReason: NO_LOCK,
  kind: 'pyproject',
  lock: { kind: 'none' },
  name: 'sandbox-app',
  notes: ['Changes are made with uv.'],
  packages: [],
  relativePath: 'python/app/pyproject.toml',
  requiresPython: '>=3.9',
  sections: [
    { kind: 'group', name: 'dev' },
    { kind: 'optional', name: 'yaml' },
  ],
  tool: 'uv',
  uri: 'file:///python/app/pyproject.toml',
};
const LIBRARY = {
  changeBlockedReason: NO_POETRY,
  kind: 'pyproject',
  lock: { kind: 'read', relativePath: 'python/library/poetry.lock' },
  name: 'sandbox-library',
  notes: ['Changes are made with Poetry.'],
  packages: [],
  relativePath: 'python/library/pyproject.toml',
  requiresPython: '^3.9',
  requiresPythonSyntax: 'poetry',
  sections: [{ kind: 'group', name: 'dev' }],
  tool: 'poetry',
  uri: 'file:///python/library/pyproject.toml',
};
const TOOLS = {
  kind: 'pyproject',
  lock: { kind: 'read', relativePath: 'python/uv.lock' },
  name: 'sandbox-tools',
  notes: ['Changes are made with uv.'],
  packages: [],
  relativePath: 'python/tools/pyproject.toml',
  requiresPython: '>=3.9',
  sections: [],
  tool: 'uv',
  uri: 'file:///python/tools/pyproject.toml',
  workspace: { name: 'sandbox (uv workspace)', uri: 'file:///python/pyproject.toml' },
};
const SERVICE = {
  changeBlockedReason: READ_ONLY,
  kind: 'requirements',
  lock: { kind: 'none' },
  name: 'service/requirements.txt',
  notes: [],
  packages: [],
  relativePath: 'python/service/requirements.txt',
  sections: [],
  uri: 'file:///python/service/requirements.txt',
};

const install = (project, overrides) => ({
  pinned: false,
  projectName: project.name,
  projectUri: project.uri,
  section: { kind: 'runtime' },
  source: 'index',
  syntax: project.tool === 'poetry' ? 'poetry' : 'pep440',
  table:
    project.kind === 'requirements'
      ? 'requirements'
      : project.tool === 'poetry'
        ? 'poetry'
        : 'project',
  vulnerabilities: [],
  yanked: false,
  ...(project.changeBlockedReason ? { removeBlockedReason: project.changeBlockedReason } : {}),
  ...overrides,
});
const unchecked = (project, overrides) =>
  install(project, { updateGap: NO_VERSION, vulnerabilityGap: NO_VERSION, ...overrides });
const advisory = (id, severity) => ({
  advisoryUrl: `https://osv.dev/vulnerability/${id}`,
  aliases: ['PYSEC-2099-1'],
  cve: 'CVE-2099-0001',
  id,
  severity,
  title: `A ${severity} problem in the package`,
});

// Vulnerable where it is pinned and unchecked where it is a range with no lock: the two notices of
// the Vulnerable and Updates tabs.
const REQUESTS = {
  consolidation: { kind: 'needed', version: '2.31.0' },
  description: 'Python HTTP for Humans.',
  highestSeverity: 'moderate',
  id: 'requests',
  installs: [
    unchecked(APP, { requirement: '>=2.25,<2.30' }),
    install(LIBRARY, {
      baseline: '2.31.0',
      requirement: '^2.25',
      updateRoute: 'lock',
      updateVersion: '2.34.2',
    }),
    install(SERVICE, {
      baseline: '2.25.1',
      consolidation: {
        kind: 'hold',
        reason:
          'service/requirements.txt is a requirements file, which is never changed from here.',
      },
      line: 2,
      pinned: true,
      requirement: '==2.25.1',
      updateNote: 'Replaces the pin: the requirement becomes ==2.34.2.',
      updateRoute: 'pin',
      updateVersion: '2.34.2',
      vulnerabilities: [advisory('GHSA-j8r2-6x86-q33q', 'moderate')],
    }),
  ],
  lookup: 'found',
  name: 'requests',
  updateVersion: '2.34.2',
};
const JINJA = {
  highestSeverity: 'critical',
  id: 'jinja2',
  installs: [
    unchecked(APP, { pinned: true, requirement: '==3.0.0' }),
    install(SERVICE, {
      baseline: '2.11.3',
      line: 4,
      pinned: true,
      requirement: '==2.11.3',
      updateRoute: 'pin',
      updateVersion: '3.1.6',
      vulnerabilities: [
        advisory('GHSA-aaaa-bbbb-0001', 'critical'),
        advisory('GHSA-aaaa-bbbb-0002', 'high'),
        advisory('GHSA-aaaa-bbbb-0003', 'moderate'),
        advisory('GHSA-aaaa-bbbb-0004', 'low'),
        advisory('GHSA-aaaa-bbbb-0005', 'unknown'),
      ],
    }),
  ],
  lookup: 'found',
  name: 'Jinja2',
  updateVersion: '3.1.6',
};
// Checked nowhere: every declaration is a range with no lock.
const CLICK = {
  id: 'click',
  installs: [
    unchecked(APP, {
      note: 'Only where python_version >= "3.9".',
      requirement: '>=8.0',
    }),
    unchecked(SERVICE, { line: 5, requirement: '>=7.0' }),
  ],
  lookup: 'found',
  name: 'click',
};
// A yanked pin, in a project that can be changed, moved by Consolidate.
const URLLIB = {
  consolidation: { kind: 'needed', version: '2.5.0' },
  id: 'urllib3',
  installs: [
    install(TOOLS, {
      baseline: '1.26.5',
      consolidation: { kind: 'move', version: '2.5.0' },
      pinned: true,
      requirement: '==1.26.5',
      updateNote: 'Replaces the pin: the requirement becomes ==2.5.0.',
      updateRoute: 'pin',
      updateVersion: '2.5.0',
      yanked: true,
    }),
    install(LIBRARY, { baseline: '2.5.0', pinned: true, requirement: '2.5.0' }),
  ],
  lookup: 'found',
  name: 'urllib3',
  updateVersion: '2.5.0',
  yanked:
    'Yanked: 1.26.5 in sandbox-tools (broken metadata). The index has withdrawn this version; a lock or a pin still installs it, but the project should move.',
};
// An update outside the range, and a newer one held back by the project's Python.
const PYTEST = {
  id: 'pytest',
  installs: [
    install(TOOLS, {
      baseline: '7.4.4',
      heldBack: '9.0.0 needs Python >=3.10, and this project declares >=3.9.',
      lockUpdateVersion: '7.4.5',
      requirement: '>=7.0,<8',
      section: { kind: 'group', name: 'dev' },
      table: 'dependency-groups',
      updateNote:
        '8.4.0 is outside >=7.0,<8, which is not a pin, so the requirement is yours to change. The lock can still move to 7.4.5 within it.',
      updateRoute: 'outside',
      updateVersion: '8.4.0',
    }),
  ],
  lookup: 'found',
  name: 'pytest',
  updateVersion: '8.4.0',
};
const PRIVATE = {
  id: 'corp-thing',
  installs: [
    install(TOOLS, {
      baseline: '2.0.0',
      index: 'corp',
      requirement: '>=2',
      updateGap:
        'It would be asked of corp, which is not asked. Its address is plain http to another machine, which is not asked.',
      vulnerabilityGap:
        'It would be asked of corp, which is not asked. Its address is plain http to another machine, which is not asked.',
    }),
  ],
  lookup: 'skipped',
  lookupMessage:
    'It would be asked of corp, which is not asked. Its address is plain http to another machine, which is not asked.',
  name: 'corp-thing',
};
const GONE = {
  id: 'gone-package',
  installs: [
    install(TOOLS, {
      baseline: '0.1.0',
      requirement: '>=0.1',
      updateGap: 'gone-package was not found on PyPI.',
    }),
  ],
  lookup: 'notFound',
  lookupMessage: 'gone-package was not found on PyPI.',
  name: 'gone-package',
};
const VENDORED = {
  id: 'vendored',
  installs: [
    install(TOOLS, {
      note: 'It comes from a folder, not from an index, so there is no release to compare.',
      source: 'local',
      vulnerabilityGap: 'It does not come from an index, so there is nothing to ask about.',
    }),
  ],
  lookup: 'notAsked',
  name: 'vendored',
};
// Left out of Consolidate whole.
const ODD = {
  consolidation: {
    kind: 'unavailable',
    reason:
      'It is locked at more than one version in sandbox-tools, so there is no one version to compare.',
  },
  id: 'forked',
  installs: [
    install(TOOLS, { requirement: '>=1', updateGap: NO_VERSION, vulnerabilityGap: NO_VERSION }),
    install(LIBRARY, { baseline: '1.0.0', requirement: '^1' }),
  ],
  lookup: 'found',
  name: 'forked',
};

// One package for each severity a row's mark can show that the packages above do not have.
const bySeverity = (severity) => ({
  highestSeverity: severity,
  id: `advisory-${severity}`,
  installs: [
    install(TOOLS, {
      baseline: '1.0.0',
      pinned: true,
      requirement: '==1.0.0',
      vulnerabilities: [advisory(`GHSA-aaaa-bbbb-${severity}`, severity)],
    }),
  ],
  lookup: 'found',
  name: `advisory-${severity}`,
});

// The Sources tab: PyPI, an index of the user's own with a credential, a workspace index asked
// without the credential its tool would send, one whose host the user listed, and one not asked.
const SOURCES = [
  {
    credentialSet: false,
    key: 'pypi',
    kind: 'The default index',
    name: 'PyPI',
    origin: 'Built in',
    place: 'pypi.org',
    queried: true,
    usedBy: [APP.name, LIBRARY.name, SERVICE.name, TOOLS.name],
  },
  {
    credentialSet: true,
    key: 'i1',
    kind: 'Extra index',
    name: 'mine',
    origin: 'your own uv configuration',
    place: 'packages.example.test',
    queried: true,
    reason: 'The credential is the entry of your .netrc for packages.example.test.',
    tool: 'uv',
    usedBy: [TOOLS.name],
    userFile: 'uv',
  },
  {
    credentialSet: false,
    file: { uri: LIBRARY.uri },
    key: 'i2',
    kind: 'Supplemental source',
    name: 'internal',
    origin: 'python/library/pyproject.toml',
    place: 'internal.example.test',
    queried: true,
    reason:
      'It is asked without the credential your own configuration holds for the name internal, which is sent only to an index your own configuration declares, or one whose host is in topMarksPythonPackageManager.trustedIndexHosts.',
    tool: 'Poetry',
    usedBy: [LIBRARY.name],
  },
  {
    credentialSet: true,
    file: { uri: LIBRARY.uri },
    key: 'i3',
    kind: 'Primary source',
    name: 'trusted',
    origin: 'python/library/pyproject.toml',
    place: 'trusted.example.test:8443',
    queried: true,
    reason:
      'Its host is in topMarksPythonPackageManager.trustedIndexHosts, so the credential your own configuration holds for the name trusted is sent to it.',
    tool: 'Poetry',
    usedBy: [LIBRARY.name],
  },
  {
    credentialSet: false,
    file: { uri: TOOLS.uri },
    key: 'i4',
    kind: 'Index',
    name: 'corp',
    origin: 'python/tools/pyproject.toml',
    place: 'corp.example.test',
    queried: false,
    reason: 'Its address is plain http to another machine, which is not asked.',
    tool: 'uv',
    usedBy: [],
  },
];

const base = {
  includePrerelease: false,
  lookupInProgress: false,
  packages: [
    ...['high', 'low', 'unknown'].map(bySeverity),
    CLICK,
    PRIVATE,
    ODD,
    GONE,
    JINJA,
    PYTEST,
    REQUESTS,
    URLLIB,
    VENDORED,
  ],
  projects: [APP, LIBRARY, TOOLS, SERVICE],
  sources: SOURCES,
  status: 'ready',
  trusted: true,
  warnings: [],
};

const states = {
  blocked: {
    ...base,
    changesBlockedReason: 'uv was not found on the PATH. Set topMarksPythonPackageManager.uvPath.',
  },
  changing: { ...base, operation: 'Updating urllib3' },
  checking: { ...base, lookupInProgress: true },
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['Package information could not be loaded. See the output channel for details.'],
  },
  loading: { ...base, status: 'loading' },
  normal: base,
  untrusted: {
    ...base,
    trusted: false,
    warnings: [
      'python/library/pyproject.toml names indexes of its own, which are not read until the workspace is trusted.',
    ],
  },
  warned: {
    ...base,
    warnings: [
      'python/broken/pyproject.toml is not a pyproject.toml this view can read: line 4, column 9: unfinished string',
      '2 entries of topMarksPythonPackageManager.trustedIndexHosts are not a host name, or a host name and a port, and are not used. A host is matched exactly: no address, no path and no wildcard.',
    ],
  },
};

const details = (id, version) => ({
  details: {
    description: 'Python HTTP for Humans.',
    id,
    license: 'Apache-2.0',
    links: [
      { label: 'Documentation', url: 'https://requests.readthedocs.io' },
      { label: 'Source', url: 'https://github.com/psf/requests' },
      { label: 'PyPI', url: `https://pypi.org/project/${id}/` },
    ],
    name: id,
    selected: {
      published: '2024-05-29T15:37:47.000000Z',
      requiresPython: '>=3.8',
      version: version ?? '2.34.2',
      wheel: version !== '2.25.1',
      yanked: version === '2.32.0',
      ...(version === '2.32.0'
        ? { yankedReason: 'Yanked due to conflicts with CVE-2024-35195 mitigation' }
        : {}),
    },
    versions: [
      { prerelease: false, version: '2.34.2', yanked: false },
      { prerelease: true, version: '2.33.0rc1', yanked: false },
      { prerelease: false, version: '2.32.0', yanked: true },
      { prerelease: false, version: '2.25.1', yanked: false },
    ],
  },
  type: 'packageDetails',
});

const tab = (name) => ({ click: `[data-key="tab:${name}"]` });

// Enough packages not checked that the sentence keeps the rest behind Show all, so the audit measures
// that control (the link colour of its summary, and its list) in each manager, closed and open.
states.manyUnchecked = {
  ...base,
  packages: base.packages.map((entry) => ({
    ...entry,
    installs: entry.installs.map((install) => ({
      ...install,
      vulnerabilityGap: 'An advisory could not be read.',
    })),
  })),
};

exports.initial = 'normal';
exports.reply = (message, current) => {
  switch (message.type) {
    case 'ready':
    case 'audit-state':
      return [{ state: states[current], type: 'state' }];
    case 'loadPackageDetails':
      return message.id === 'corp-thing'
        ? [
            {
              error: PRIVATE.lookupMessage,
              requestId: message.requestId,
              type: 'packageDetails',
            },
          ]
        : [{ ...details(message.id, message.version), requestId: message.requestId }];
    case 'search':
      return [
        {
          append: false,
          errors: [],
          hasMore: false,
          requestId: message.requestId,
          results: [
            {
              description: 'Python HTTP for Humans.',
              id: 'requests',
              installedProjects: [APP.name, LIBRARY.name, SERVICE.name],
              installedVersions: ['2.31.0', '2.25.1'],
              latest: '2.34.2',
            },
          ],
          type: 'searchResults',
        },
      ];
    default:
      return [];
  }
};
exports.plan = [
  { wait: 600 },
  { probe: 'Installed' },
  // At the audit's 300px, Vulnerable is behind More, which carries its count.
  { click: '[data-key="tab-more"]' },
  { probe: 'Installed, More open' },
  { click: '[data-key="tab-more"]' },
  tab('vulnerable'),
  { probe: 'Vulnerable, with what was not checked' },
  { click: '[data-key="vulnerable:jinja2"]' },
  { probe: 'Details, advisories closed' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, advisories open' },
  { click: '[data-key="details-back"]' },
  tab('sources'),
  { probe: 'Sources' },
  { click: '[data-key="source-files-note"]' },
  { probe: 'Sources, the note about Open' },
  tab('consolidate'),
  { probe: 'Consolidate' },
  { click: '[data-key="consolidate-all-note"]' },
  { probe: 'Consolidate, some left' },
  tab('updates'),
  { probe: 'Updates, with what was not checked' },
  { click: '[data-key="update-all-note"]' },
  { probe: 'Updates, Update all leaves some' },
  { click: '[data-key="updates:pytest"]' },
  { probe: 'Details, an update outside the range' },
  { click: '[data-key="details-back"]' },
  tab('browse'),
  { text: 'requests', type: '.search input' },
  { probe: 'Browse' },
  { text: '', type: '.search input' },
  tab('installed'),
  { click: '[data-key="installed:requests"]' },
  { probe: 'Details, three projects and a tool that was not found' },
  { click: `[data-key="project:${LIBRARY.uri}"]` },
  { probe: 'Details, a project chosen' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:urllib3"]' },
  { probe: 'Details, a yanked pin' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:corp-thing"]' },
  { probe: 'Details, not asked about' },
  { click: '[data-key="details-back"]' },
  { state: 'changing' },
  { probe: 'Installed, a change running' },
  tab('updates'),
  { probe: 'Updates, a change running' },
  tab('installed'),
  { state: 'blocked' },
  { probe: 'Installed, no uv' },
  { state: 'normal' },
  { state: 'checking' },
  { probe: 'Installed, the indexes being asked' },
  tab('updates'),
  { probe: 'Updates, the indexes being asked' },
  tab('vulnerable'),
  { probe: 'Vulnerable, OSV being asked' },
  tab('installed'),
  { state: 'warned' },
  { probe: 'A manifest that could not be read, and a setting entry that is not a host' },
  { state: 'loading' },
  { probe: 'Loading' },
  { reduceMotion: true },
  { probe: 'Loading, reduced motion' },
  { reduceMotion: false },
  { state: 'untrusted' },
  { probe: 'Untrusted workspace' },
  { state: 'manyUnchecked' },
  tab('vulnerable'),
  { probe: 'Vulnerable, many not checked' },
  { click: '[data-key="show-all:unchecked-vulnerabilities"]' },
  { probe: 'Vulnerable, many not checked, Show all open' },
  { state: 'failed' },
  { probe: 'Load failed' },
];

// Rules of the shared stylesheet that no state of this view can draw. The audit says so, and flags
// a reason that has gone stale; it is the only place that says why.
exports.notDrawn = {
  '.source-form input[type="text"]':
    'Adding an index is not offered: it would edit a file of the project’s or the user’s.',
  '.source-status': 'An index has no on/off state: the configuration is read here, never switched.',
  '.source.disabled .source-status':
    'An index has no on/off state: the configuration is read here, never switched.',
  '.verified-mark': 'An index does not say whether an owner is verified, so no row has the mark.',
};
