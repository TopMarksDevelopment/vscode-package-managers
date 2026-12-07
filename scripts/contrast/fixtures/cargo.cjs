// What the Cargo view is shown, phases 1 to 3a (reading, checks and changes): a workspace member and a package of its own,
// a yanked locked version, a crate locked at two versions, a renamed and a target dependency, a
// path and a git dependency, a workspace dependency, a crate from another registry, and one that
// crates.io does not have.
const APP = {
  lock: { kind: 'read', relativePath: 'cargo/Cargo.lock', version: 4 },
  name: 'app',
  notes: [],
  packages: [],
  relativePath: 'cargo/crates/app/Cargo.toml',
  uri: 'file:///cargo/crates/app/Cargo.toml',
  workspace: { name: 'cargo (workspace)', uri: 'file:///cargo/Cargo.toml' },
};
const LIBRARY = {
  canCreateLock: true,
  changeBlockedReason:
    'No Cargo.lock: every Cargo command would create one, which may be a file this project does not keep, so nothing is changed here.',
  lock: { kind: 'none' },
  name: 'library',
  notes: [
    'No Cargo.lock: requirements are shown, and no version is assumed to be installed. Cargo writes one the first time it resolves the project.',
  ],
  packages: [],
  relativePath: 'cargo/library/Cargo.toml',
  uri: 'file:///cargo/library/Cargo.toml',
};
const install = (project, overrides) => ({
  inherited: false,
  key: overrides.key ?? 'x',
  kind: 'runtime',
  optional: false,
  projectName: project.name,
  projectUri: project.uri,
  source: 'registry',
  informational: [],
  vulnerabilities: [],
  yanked: false,
  ...overrides,
});

const SERDE = {
  description: 'A generic serialization/deserialization framework',
  id: 'serde',
  installs: [
    install(APP, {
      baseline: '1.0.95',
      inherited: true,
      key: 'serde',
      requirement: '1',
      yanked: true,
    }),
    install(LIBRARY, { key: 'serde', kind: 'development', requirement: '1.0' }),
  ],
  lookup: 'found',
  yanked:
    'Yanked: 1.0.95 in app. crates.io has withdrawn this version; the project still builds from its lock, but should move.',
};
const LOG = {
  description: 'A lightweight logging facade for Rust',
  id: 'log',
  installs: [
    install(APP, { baseline: '0.4.34', key: 'logger', requirement: '0.4', target: 'cfg(windows)' }),
    install(APP, { baseline: '0.3.9', key: 'log', kind: 'build', requirement: '0.3' }),
  ],
  lookup: 'found',
};
const HELPER = {
  id: 'helper',
  installs: [
    install(APP, {
      key: 'helper',
      note: 'A path dependency: it is part of the workspace, so there is no release to compare.',
      source: 'path',
    }),
  ],
  lookup: 'notAsked',
};
const FORK = {
  id: 'fork',
  installs: [
    install(LIBRARY, {
      key: 'fork',
      note: 'From a Git repository, so there is no release to compare.',
      optional: true,
      source: 'git',
    }),
  ],
  lookup: 'notAsked',
};
const PRIVATE = {
  id: 'private-crate',
  installs: [install(APP, { key: 'private-crate', requirement: '2' })],
  lookup: 'skipped',
  lookupMessage: 'From the registry `private`, which this version does not ask.',
};
const GONE = {
  id: 'gone',
  installs: [install(LIBRARY, { key: 'gone', requirement: '0.1' })],
  lookup: 'notFound',
  lookupMessage: 'gone was not found on crates.io.',
};
const SHARED = {
  id: 'anyhow',
  installs: [
    install(
      { name: 'cargo (workspace)', uri: 'file:///cargo/Cargo.toml' },
      {
        key: 'anyhow',
        kind: 'workspace',
        note: 'Inherited by app.',
        requirement: '1',
      },
    ),
  ],
  lookup: 'notAsked',
};

// An update that needs a new requirement and has a newer version left out by the project's Rust.
const RAND = {
  description: 'Random number generators and other randomness functionality',
  id: 'rand',
  installs: [
    install(APP, {
      baseline: '0.8.5',
      heldBack: '0.10.3 needs Rust 1.85, and this project declares 1.70.',
      key: 'rand',
      requirement: '0.8',
      updateNote:
        'Needs a new requirement: 0.9.2 is outside 0.8. The lock can still move to 0.8.6 within it.',
      updateRoute: 'requirement',
      updateVersion: '0.9.2',
    }),
  ],
  lookup: 'found',
  updateVersion: '0.9.2',
};
// A crate declared with three different requirements: one moves, one is held (locked above the
// target) and one is the workspace's own, which no Cargo command changes.
const ALIGN = {
  consolidation: { kind: 'needed', requirement: '1.2' },
  description: 'An event-driven, non-blocking I/O platform',
  id: 'tokio',
  installs: [
    install(APP, {
      baseline: '1.0.5',
      consolidation: { kind: 'move', requirement: '1.2' },
      key: 'tokio',
      requirement: '1.0',
    }),
    install(LIBRARY, {
      baseline: '1.4.0',
      consolidation: {
        kind: 'hold',
        reason:
          'It is locked at 1.4.0, which 1.2 does not allow, so consolidating would downgrade it.',
      },
      key: 'tokio',
      requirement: '~1.1',
    }),
    install(APP, {
      baseline: '1.2.0',
      consolidation: { kind: 'move', requirement: '1.2' },
      inherited: true,
      key: 'tokio',
      kind: 'development',
      requirement: '1.1',
      requirementBlockedReason: 'Inherited from [workspace.dependencies]: edit it there.',
    }),
  ],
  lookup: 'found',
};
// A crate Consolidate leaves out whole.
const ODD = {
  consolidation: {
    kind: 'unavailable',
    reason:
      '>=1.0, <2 in app cannot be compared or written, because only plain, caret, tilde and exact requirements can.',
  },
  id: 'oddity',
  installs: [
    install(APP, { key: 'oddity', requirement: '>=1.0, <2' }),
    install(LIBRARY, { key: 'oddity', requirement: '1.5' }),
  ],
  lookup: 'found',
};
// An update that cannot be written: the requirement is the workspace's. The lock can still move.
const INHERITED = {
  description: 'Futures',
  id: 'futures',
  installs: [
    install(APP, {
      baseline: '0.3.30',
      inherited: true,
      key: 'futures',
      requirement: '0.3',
      requirementBlockedReason:
        'Inherited from [workspace.dependencies]: edit it there. `cargo add` here would replace the inheritance, and the project would stop following the workspace.',
      updateNote: 'Needs a new requirement: 0.4.0 is outside 0.3.',
      updateRoute: 'requirement',
      updateVersion: '0.4.0',
    }),
  ],
  lookup: 'found',
  updateVersion: '0.4.0',
};
// A crate with nothing to compare, so the Updates tab names it rather than clearing it.
const NOLOCK = {
  id: 'regex',
  installs: [
    install(LIBRARY, {
      key: 'regex',
      requirement: '1',
      updateGap: 'No Cargo.lock, so no installed version is known.',
    }),
  ],
  lookup: 'notAsked',
};

// Advisories: two for one locked version, one of them with a link, and an informational one.
const TIME = {
  description: 'Date and time library',
  highestSeverity: 'critical',
  id: 'time',
  installs: [
    install(APP, {
      baseline: '0.1.45',
      key: 'time',
      requirement: '0.1',
      vulnerabilities: [
        {
          advisoryUrl: 'https://osv.dev/GHSA-wcg3-cvx6-7396',
          aliases: ['RUSTSEC-2020-0071'],
          cve: 'CVE-2020-26235',
          id: 'GHSA-wcg3-cvx6-7396',
          severity: 'critical',
          title: 'Potential segfault in the time crate',
        },
        {
          aliases: [],
          id: 'GHSA-high',
          severity: 'high',
          title: 'A high one',
        },
        {
          aliases: [],
          id: 'GHSA-moderate',
          severity: 'moderate',
          title: 'A moderate one',
        },
        { aliases: [], id: 'GHSA-low', severity: 'low', title: 'A low one' },
        { aliases: [], id: 'GHSA-unknown', severity: 'unknown', title: 'One with no score' },
      ],
    }),
  ],
  lookup: 'found',
};
const ATTY = {
  description: 'A simple interface for querying atty',
  id: 'atty',
  informational: 'Unmaintained: atty is unmaintained (RUSTSEC-2021-0145).',
  installs: [
    install(APP, {
      baseline: '0.2.14',
      informational: [
        { id: 'RUSTSEC-2021-0145', kind: 'unmaintained', title: 'atty is unmaintained' },
      ],
      key: 'atty',
      requirement: '0.2',
    }),
  ],
  lookup: 'found',
};
// A row is marked by its worst advisory, so each severity needs a crate whose worst it is.
const bySeverity = (severity) => ({
  highestSeverity: severity,
  id: `${severity}-crate`,
  installs: [
    install(APP, {
      baseline: '1.0.0',
      key: `${severity}-crate`,
      requirement: '1',
      vulnerabilities: [
        { aliases: [], id: `GHSA-${severity}`, severity, title: `A ${severity} advisory` },
      ],
    }),
  ],
  lookup: 'found',
});
// Too many advisories to read in one answer: named, not called clear.
const HUGE = {
  id: 'huge',
  installs: [
    install(APP, {
      baseline: '1.0.0',
      key: 'huge',
      requirement: '1',
      vulnerabilityGap: 'OSV has more advisories for this version than one answer holds.',
    }),
  ],
  lookup: 'found',
};

// crates.io, a private sparse registry that a provider unlocks, a Git index, one the user declared and
// a vendored folder: the shapes a row can take.
const SOURCES = [
  {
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
  },
  {
    file: { uri: 'file:///cargo/.cargo/config.toml' },
    key: 'registry:private:.cargo/config.toml',
    kind: 'sparse',
    name: 'private',
    origin: 'cargo/.cargo/config.toml',
    place: 'registry.example.test',
    providerSet: true,
    queried: true,
    reason:
      'Asked without a token: a registry that needs one answers 401, which is shown as a failure, never as a missing crate. Tokens come in a later version.',
    role: 'registry',
    tokenSet: false,
    usedBy: ['app'],
  },
  {
    file: { uri: 'file:///cargo/.cargo/config.toml' },
    key: 'registry:legacy:.cargo/config.toml',
    kind: 'git',
    name: 'legacy',
    origin: 'cargo/.cargo/config.toml',
    place: 'git.example.test',
    providerSet: false,
    queried: false,
    reason:
      'Its index is a Git repository, which this version does not clone, so its crates are not looked up.',
    role: 'registry',
    tokenSet: false,
    usedBy: [],
  },
  {
    key: 'registry:mine:your own Cargo configuration',
    kind: 'sparse',
    name: 'mine',
    origin: 'your own Cargo configuration',
    place: 'mine.example.test',
    providerSet: false,
    queried: false,
    reason: 'This version does not ask a registry yet, so its crates are not looked up.',
    role: 'registry',
    tokenSet: true,
    usedBy: [],
    userFile: true,
  },
  {
    file: { uri: 'file:///cargo/.cargo/config.toml' },
    key: 'source:vendored:cargo/.cargo/config.toml',
    kind: 'directory',
    name: 'vendored',
    origin: 'cargo/.cargo/config.toml',
    place: 'vendor',
    providerSet: false,
    queried: false,
    reason: 'Cargo reads it from a folder; this version does not look in it.',
    role: 'source',
    tokenSet: false,
    usedBy: [],
  },
];

const base = {
  includePrerelease: false,
  lookupInProgress: false,
  packages: [
    ATTY,
    SHARED,
    FORK,
    GONE,
    HELPER,
    HUGE,
    LOG,
    NOLOCK,
    PRIVATE,
    RAND,
    SERDE,
    TIME,
    INHERITED,
    ALIGN,
    ODD,
    ...['high', 'moderate', 'low', 'unknown'].map(bySeverity),
  ],
  projects: [APP, LIBRARY],
  sources: SOURCES,
  status: 'ready',
  trusted: true,
  warnings: [],
};

const states = {
  blocked: {
    ...base,
    changesBlockedReason: 'Cargo was not found on the PATH. Install Cargo, or set cargoPath.',
  },
  changing: { ...base, operation: 'Updating rand' },
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['Package information could not be loaded. See the output channel for details.'],
  },
  checking: { ...base, lookupInProgress: true },
  loading: { ...base, status: 'loading' },
  normal: base,
  untrusted: {
    ...base,
    trusted: false,
    warnings: [
      'cargo/.cargo/config.toml is ignored until the workspace is trusted, so the registries and sources it declares do not apply.',
    ],
  },
  warned: {
    ...base,
    warnings: [
      'cargo/broken/Cargo.toml is not a valid Cargo.toml: line 4, column 9: unfinished string',
    ],
  },
};

const details = (id, version) => ({
  details: {
    description: 'A generic serialization/deserialization framework',
    documentation: 'https://docs.rs/serde',
    homepage: 'https://serde.rs',
    id,
    repository: 'https://github.com/serde-rs/serde',
    selected: {
      dependencies: [
        { kind: 'runtime', name: 'serde_derive', optional: true, requirement: '=1.0.229' },
        { kind: 'development', name: 'serde_json', optional: false, requirement: '^1' },
        {
          kind: 'runtime',
          name: 'libc',
          optional: false,
          requirement: '^0.2',
          target: 'cfg(unix)',
        },
      ],
      features: ['alloc', 'derive', 'rc', 'std', 'unstable'],
      license: 'MIT OR Apache-2.0',
      rustVersion: '1.61',
      version: version ?? '1.0.229',
      yanked: version === '1.0.95',
    },
    versions: [
      { prerelease: false, version: '1.0.229', yanked: false },
      { prerelease: false, version: '1.0.95', yanked: true },
      { prerelease: false, version: '1.0.0', yanked: false },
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
      return message.id === 'private-crate'
        ? [
            {
              error:
                'From the registry `private`, which this version does not ask. So crates.io is not asked about private-crate.',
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
          hasMore: true,
          requestId: message.requestId,
          results: [
            {
              description: 'A generic serialization/deserialization framework',
              downloads: 1602431895,
              id: 'serde',
              installedProjects: [APP.name, LIBRARY.name],
              installedVersions: ['1.0.95', '1.0'],
              latest: '1.0.229',
            },
            {
              description: 'Not declared anywhere',
              downloads: 50,
              id: 'serde-fresh',
              installedProjects: [],
              installedVersions: [],
              latest: '0.1.0',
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
  { probe: 'Vulnerable' },
  { click: '[data-key="vulnerable:time"]' },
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
  { probe: 'Updates' },
  { click: '[data-key="update-all-note"]' },
  { probe: 'Updates, Update all leaves one' },
  { click: '[data-key="updates:rand"]' },
  { probe: 'Details, an update that needs a new requirement' },
  { click: '[data-key="details-back"]' },
  tab('browse'),
  { text: 'serde', type: '.search input' },
  { probe: 'Browse' },
  { click: '[data-key="browse:serde-fresh"]' },
  { probe: 'Details, not declared' },
  { click: '[data-key="details-back"]' },
  { text: '', type: '.search input' },
  tab('installed'),
  { click: '[data-key="installed:serde"]' },
  { probe: 'Details, a yanked locked version' },
  { click: `[data-key="project:${LIBRARY.uri}"]` },
  { probe: 'Details, two projects chosen' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:atty"]' },
  { probe: 'Details, unmaintained' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:private-crate"]' },
  { probe: 'Details, not asked about' },
  { click: '[data-key="details-back"]' },
  { state: 'changing' },
  { probe: 'Installed, a change running' },
  tab('updates'),
  { probe: 'Updates, a change running' },
  tab('installed'),
  { state: 'blocked' },
  { probe: 'Installed, no Cargo' },
  { state: 'normal' },
  { state: 'checking' },
  { probe: 'Installed, crates.io being asked' },
  tab('updates'),
  { probe: 'Updates, crates.io being asked' },
  tab('vulnerable'),
  { probe: 'Vulnerable, OSV being asked' },
  tab('installed'),
  { state: 'warned' },
  { probe: 'A manifest that could not be read' },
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
  { click: '[data-key="show-all:unchecked-vulnerable"]' },
  { probe: 'Vulnerable, many not checked, Show all open' },
  { state: 'failed' },
  { probe: 'Load failed' },
];

// Rules of the shared stylesheet that no state of this view can draw. The audit says so, and flags
// a reason that has gone stale; it is the only place that says why.
// Phase 1 is read-only, so what belongs to the checks, the changes and Sources is not drawn yet.
exports.notDrawn = {
  '.source-form input[type="text"]':
    'A Cargo source has no on/off state, and the tab has no form to add one.',
  '.source-status': 'A Cargo source has no on/off state, and the tab has no form to add one.',
  '.source.disabled .source-status':
    'A Cargo source has no on/off state, and the tab has no form to add one.',
  '.verified-mark': 'crates.io does not say whether an owner is verified, so no row has the mark.',
};
