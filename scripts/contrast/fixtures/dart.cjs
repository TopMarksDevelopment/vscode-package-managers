// What the Dart view is shown: a lone package with a lock, a workspace member that shares its root's
// lock, a Flutter project, a package with a repository of its own that is asked only once the
// workspace is trusted, a package that is overridden, git, path and SDK dependencies, a package pub
// has no answer for, one the lock does not have yet, and a discontinued and a retracted one. Then
// the states: loading, busy lookups, untrusted, a default repository that is refused, and a load
// that failed. With the changes (phase 3): an update Update all leaves, packages Consolidate moves,
// holds and leaves out, a change under way, and Dart not found.
const NO_DART = 'Dart was not found on the PATH. Set topMarksDartPackageManager.dartPath.';

const APP = {
  environment: { sdk: '^3.4.0' },
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: 'dart/app/pubspec.lock' },
  name: 'sandbox_app',
  notes: [],
  packages: [],
  relativePath: 'dart/app/pubspec.yaml',
  uri: 'file:///dart/app/pubspec.yaml',
};
const FLUTTER = {
  environment: { flutter: '>=3.22.0', sdk: '^3.4.0' },
  flutter: true,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: 'dart/flutter_app/pubspec.lock' },
  name: 'sandbox_flutter',
  notes: [],
  packages: [],
  relativePath: 'dart/flutter_app/pubspec.yaml',
  uri: 'file:///dart/flutter_app/pubspec.yaml',
};
const MEMBER = {
  environment: { sdk: '^3.6.0' },
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: 'dart/workspace/pubspec.lock' },
  name: 'sandbox_member',
  notes: [],
  packages: [],
  relativePath: 'dart/workspace/packages/member/pubspec.yaml',
  uri: 'file:///dart/workspace/packages/member/pubspec.yaml',
  workspace: { name: 'sandbox_workspace', uri: 'file:///dart/workspace/pubspec.yaml' },
};
const LIBRARY = {
  environment: { sdk: '^3.4.0' },
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'none' },
  name: 'sandbox_library',
  notes: [],
  packages: [],
  relativePath: 'dart/library/pubspec.yaml',
  uri: 'file:///dart/library/pubspec.yaml',
};

const install = (project, overrides) => ({
  notes: [],
  overridden: false,
  projectName: project.name,
  projectUri: project.uri,
  repository: 'pub.dev',
  retracted: false,
  section: 'dependencies',
  source: 'hosted',
  vulnerabilities: [],
  ...overrides,
});
const NO_LOCK = 'No version is locked, so there is nothing to compare.';
const advisory = (id, severity) => ({
  advisoryUrl: `https://osv.dev/vulnerability/${id}`,
  aliases: ['CVE-2099-0001'],
  cve: 'CVE-2099-0001',
  id,
  severity,
  title: `A ${severity} problem in the package`,
});

// Vulnerable where it is locked and unchecked where it has no lock: the two notices of the
// Vulnerable and Updates tabs, and an update outside the constraint.
const HTTP = {
  description: 'A composable, Future-based library for making HTTP requests.',
  highestSeverity: 'moderate',
  id: 'http',
  installs: [
    install(APP, {
      constraint: '^0.13.0',
      lockUpdateVersion: '0.13.6',
      locked: '0.13.0',
      updateNote:
        '1.6.0 is outside ^0.13.0: this changes the constraint to ^1.6.0. The lock can still move to 0.13.6 within it.',
      updateRoute: 'past',
      updateVersion: '1.6.0',
      vulnerabilities: [advisory('GHSA-4rgh-jx4f-qfcq', 'moderate')],
    }),
    install(LIBRARY, {
      constraint: '^1.2.0',
      updateGap: NO_LOCK,
      vulnerabilityGap: NO_LOCK,
    }),
  ],
  lookup: 'found',
  name: 'http',
  updateVersion: '1.6.0',
};
// An update inside the constraint, held back from a newer one by the project's Dart.
const HELD = {
  id: 'held_back',
  installs: [
    install(APP, {
      constraint: '^1.0.0',
      heldBack: '2.0.0 needs Dart ^3.8.0, and this project declares ^3.4.0.',
      locked: '1.0.0',
      updateRoute: 'within',
      updateVersion: '1.4.0',
    }),
  ],
  lookup: 'found',
  name: 'held_back',
  updateVersion: '1.4.0',
};
// Every severity a row's mark can show, and a package with five advisories.
const JINJA = {
  highestSeverity: 'critical',
  id: 'many_advisories',
  installs: [
    install(APP, {
      constraint: '^1.0.0',
      locked: '1.0.0',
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
  name: 'many_advisories',
};
const bySeverity = (severity) => ({
  highestSeverity: severity,
  id: `advisory_${severity}`,
  installs: [
    install(APP, {
      constraint: '^1.0.0',
      locked: '1.0.0',
      vulnerabilities: [advisory(`GHSA-aaaa-bbbb-${severity}`, severity)],
    }),
  ],
  lookup: 'found',
  name: `advisory_${severity}`,
});
// A third-party repository's own advisories that could not be read in full.
const INCOMPLETE = {
  id: 'corp_partial',
  installs: [
    install(APP, {
      constraint: '^2.0.0',
      locked: '2.0.0',
      repository: 'packages.corp.example.test',
      vulnerabilityGap:
        'The advisory answer has more records than one answer holds, or one that could not be read, so it was not fully checked.',
    }),
  ],
  lookup: 'found',
  name: 'corp_partial',
};
const DIO = {
  description: 'A powerful HTTP client for Dart and Flutter.',
  id: 'dio',
  installs: [
    install(APP, {
      constraint: '^5.4.2',
      locked: '5.4.2',
      retracted: true,
      updateNote: 'This updates the lock only: the constraint already allows it.',
      updateRoute: 'within',
      updateVersion: '5.4.3+1',
    }),
  ],
  lookup: 'found',
  name: 'dio',
  updateVersion: '5.4.3+1',
  retracted:
    'Retracted: 5.4.2 in sandbox_app. The publisher has withdrawn this version; the lock still uses it, but pub will not choose it again.',
};
const PEDANTIC = {
  description: 'Lint rules the Dart team used.',
  discontinued: { replacedBy: 'lints' },
  id: 'pedantic',
  installs: [
    install(APP, { constraint: '^1.11.0', locked: '1.11.0', section: 'dev_dependencies' }),
  ],
  lookup: 'found',
  name: 'pedantic',
};
const CORP = {
  id: 'corp_tools',
  installs: [
    install(APP, {
      constraint: '^2.0.0',
      locked: '2.1.0',
      repository: 'packages.corp.example.test',
    }),
  ],
  lookup: 'found',
  name: 'corp_tools',
};
const CORP_UNTRUSTED = {
  id: 'corp_tools',
  installs: [
    install(APP, {
      constraint: '^2.0.0',
      locked: '2.1.0',
      skippedReason:
        'It names a repository of its own, which is asked only once the workspace is trusted.',
    }),
  ],
  lookup: 'skipped',
  lookupMessage:
    'It names a repository of its own, which is asked only once the workspace is trusted.',
  name: 'corp_tools',
};
const GONE = {
  id: 'gone_package',
  installs: [install(APP, { constraint: '^0.1.0', locked: '0.1.0' })],
  lookup: 'notFound',
  lookupMessage: 'gone_package was not found on pub.dev.',
  name: 'gone_package',
};
const BROKEN = {
  id: 'broken_package',
  installs: [install(APP, { constraint: '^3.0.0', locked: '3.0.1' })],
  lookup: 'failed',
  lookupMessage: 'pub.dev answered 503 for broken_package.',
  name: 'broken_package',
};
const OVERRIDDEN = {
  id: 'path_provider',
  installs: [
    install(FLUTTER, {
      constraint: '^2.1.0',
      locked: '2.1.5',
      notes: [
        'Overridden in dependency_overrides: the override, not the constraint, decides the version.',
      ],
      overridden: true,
      repository: undefined,
      skippedReason: 'An overridden package is not looked up: the override decides its version.',
      updateGap: 'An overridden package is not looked up: the override decides its version.',
      vulnerabilityGap: 'An overridden package is not looked up: the override decides its version.',
    }),
  ],
  lookup: 'skipped',
  lookupMessage: 'An overridden package is not looked up: the override decides its version.',
  name: 'path_provider',
};
const GIT = {
  id: 'forked_lib',
  installs: [
    install(APP, {
      repository: undefined,
      skippedReason: 'A git dependency is not looked up.',
      source: 'git',
      updateGap: 'A git dependency is not looked up.',
      vulnerabilityGap: 'A git dependency is not looked up.',
    }),
  ],
  lookup: 'skipped',
  lookupMessage: 'A git dependency is not looked up.',
  name: 'forked_lib',
};
const LOCAL = {
  id: 'local_helpers',
  installs: [
    install(APP, {
      repository: undefined,
      skippedReason: 'A path dependency is not looked up.',
      source: 'path',
      updateGap: 'A path dependency is not looked up.',
      vulnerabilityGap: 'A path dependency is not looked up.',
    }),
  ],
  lookup: 'skipped',
  lookupMessage: 'A path dependency is not looked up.',
  name: 'local_helpers',
};
const FLUTTER_SDK = {
  id: 'flutter',
  installs: [
    install(FLUTTER, {
      repository: undefined,
      sdk: 'flutter',
      skippedReason: 'A package of the flutter SDK moves with the SDK and is not looked up.',
      source: 'sdk',
    }),
  ],
  lookup: 'skipped',
  lookupMessage: 'A package of the flutter SDK moves with the SDK and is not looked up.',
  name: 'flutter',
};
const UNLOCKED = {
  id: 'lints',
  installs: [
    install(LIBRARY, {
      constraint: '^4.0.0',
      notes: ['pubspec.lock does not have it yet: pub has not resolved this declaration.'],
      section: 'dev_dependencies',
      updateGap: NO_LOCK,
      vulnerabilityGap: NO_LOCK,
    }),
  ],
  lookup: 'found',
  name: 'lints',
};
// Locked at two versions: Consolidate moves the member's lock and holds the library's.
const SHARED = {
  consolidation: { kind: 'needed', version: '1.19.1' },
  id: 'collection',
  installs: [
    install(MEMBER, {
      consolidation: { kind: 'move', version: '1.19.1', via: 'upgrade' },
      constraint: '^1.18.0',
      locked: '1.18.0',
    }),
    install(APP, { constraint: '^1.18.0', locked: '1.19.1' }),
    install(FLUTTER, {
      consolidation: {
        kind: 'hold',
        reason:
          'pub upgrade would move it to 1.20.0, the newest ^1.17.0 allows, not 1.19.1: change the constraint in pubspec.yaml to stop there.',
      },
      constraint: '^1.17.0',
      locked: '1.17.2',
    }),
  ],
  lookup: 'found',
  name: 'collection',
};
// An update only past the constraint, which Update all leaves; and one left out of Consolidate.
const MAJOR = {
  consolidation: {
    kind: 'unavailable',
    reason:
      'Projects take it from different repositories (pub.dev, corp.example); one name in two repositories may be two packages, so they are not aligned.',
  },
  id: 'args',
  installs: [
    install(APP, {
      constraint: '^2.4.0',
      locked: '2.7.0',
      updateNote: '3.0.0 is outside ^2.4.0: this changes the constraint to ^3.0.0.',
      updateRoute: 'past',
      updateVersion: '3.0.0',
    }),
    install(MEMBER, { constraint: '^2.0.0', locked: '2.5.0', repository: 'corp.example' }),
  ],
  lookup: 'found',
  name: 'args',
  updateVersion: '3.0.0',
};

// The Sources tab: the default repository, hosted addresses (one asked with a token from a variable,
// one whose token was refused, one on the same host not asked), and the token file.
const SOURCES = [
  {
    key: 'default',
    kind: 'default',
    name: 'pub.dev',
    origin: 'Built in, as PUB_HOSTED_URL is not set',
    queried: true,
    token: 'No token: your pub-tokens.json has none for this address',
    usedBy: ['sandbox_app', 'sandbox_flutter', 'sandbox_library', 'sandbox_member'],
  },
  {
    key: 'corp-one',
    kind: 'hosted',
    name: 'corp.example',
    origin: 'A hosted: address in a pubspec (one of 2 addresses on this host)',
    queried: true,
    token: 'A token from CORP_PUB_TOKEN is sent to it',
    usedBy: ['sandbox_app'],
  },
  {
    key: 'corp-two',
    kind: 'hosted',
    name: 'corp.example',
    origin: 'A hosted: address in a pubspec (one of 2 addresses on this host)',
    queried: false,
    reason:
      'Not asked: each lock records another address for these packages, and the lock is where pub resolved them',
    token: 'No token: your pub-tokens.json has none for this address',
    usedBy: ['sandbox_library'],
  },
  {
    key: 'packages-org',
    kind: 'hosted',
    name: 'packages.example.org:8443',
    origin: 'A hosted: address in a pubspec',
    queried: true,
    token: 'It did not accept the token your pub-tokens.json has for it (401)',
    usedBy: ['sandbox_member'],
  },
  {
    key: 'tokens',
    kind: 'tokens',
    name: 'pub-tokens.json',
    origin: 'Your own Dart configuration folder, where dart pub token add writes',
    queried: true,
    reason:
      '3 entries read · One entry of pub-tokens.json is skipped, as pub skips it: an address pub does not accept, or not exactly one of token and env',
    usedBy: [],
  },
];

const UNTRUSTED_SOURCES = [
  { ...SOURCES[0], token: 'No token is read until the workspace is trusted' },
  {
    ...SOURCES[1],
    queried: false,
    reason: 'Not asked until the workspace is trusted',
    token: 'No token is read until the workspace is trusted',
  },
  {
    key: 'tokens',
    kind: 'tokens',
    name: 'pub-tokens.json',
    origin: 'Your own Dart configuration folder, where dart pub token add writes',
    queried: false,
    reason:
      'Not read until the workspace is trusted · Tokens are read from your pub-tokens.json once the workspace is trusted',
    usedBy: [],
  },
];

const base = {
  defaultRepository: { host: 'pub.dev', origin: 'pub.dev' },
  includePrerelease: false,
  lookupInProgress: false,
  packages: [
    ...['high', 'low', 'unknown'].map(bySeverity),
    BROKEN,
    MAJOR,
    SHARED,
    CORP,
    DIO,
    FLUTTER_SDK,
    GIT,
    GONE,
    HELD,
    HTTP,
    INCOMPLETE,
    JINJA,
    LOCAL,
    UNLOCKED,
    OVERRIDDEN,
    PEDANTIC,
  ],
  projects: [APP, FLUTTER, MEMBER, LIBRARY],
  sources: SOURCES,
  status: 'ready',
  trusted: true,
  warnings: [],
};

const states = {
  blocked: { ...base, changesBlockedReason: NO_DART },
  changing: { ...base, operation: 'Updating collection' },
  checking: { ...base, lookupInProgress: true },
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['Package information could not be loaded. See the output channel for details.'],
  },
  // Everything was checked and nothing was found: what the two tabs say when they are empty.
  clear: { ...base, packages: [PEDANTIC] },
  loading: { ...base, status: 'loading' },
  normal: base,
  refused: {
    ...base,
    sources: [
      {
        key: 'default',
        kind: 'default',
        name: 'Address not shown',
        origin: 'PUB_HOSTED_URL in the environment VS Code was started with',
        queried: false,
        reason:
          'PUB_HOSTED_URL is not an address pub accepts (the address must start with https:// or http://), so the packages of the default repository are not looked up.',
        usedBy: [],
      },
      ...SOURCES.slice(1),
    ],
    defaultRepository: {
      origin: 'environment',
      problem:
        'PUB_HOSTED_URL is not an address pub accepts (the address must start with https:// or http://), so the packages of the default repository are not looked up.',
    },
    warnings: [
      'PUB_HOSTED_URL is not an address pub accepts (the address must start with https:// or http://), so the packages of the default repository are not looked up.',
    ],
  },
  // Nothing is sent to OSV, so no pub.dev package has an advisory to show, and each says why.
  untrusted: {
    ...base,
    sources: UNTRUSTED_SOURCES,
    packages: base.packages.map((entry) =>
      entry.id === 'corp_tools'
        ? CORP_UNTRUSTED
        : {
            ...entry,
            installs: entry.installs.map((one) => ({
              ...one,
              vulnerabilities: [],
              vulnerabilityGap:
                one.vulnerabilityGap ??
                'The workspace is not trusted, so no package is sent to the advisory database.',
            })),
            highestSeverity: undefined,
          },
    ),
    trusted: false,
    warnings: [
      'dart/app/pubspec.yaml names a repository of its own, which is not asked until the workspace is trusted.',
    ],
  },
  warned: {
    ...base,
    warnings: [
      'dart/broken/pubspec.yaml could not be read: line 4, column 3: a key is repeated',
      'dart/workspace/pubspec.yaml lists packages/stray, which has no pubspec.yaml.',
    ],
  },
};

const details = (id, version) => ({
  details: {
    description: 'A composable, Future-based library for making HTTP requests.',
    id,
    links: [{ label: 'pub.dev', url: `https://pub.dev/packages/${id}` }],
    name: id,
    notes: [],
    repository: 'pub.dev',
    score: {
      downloads30Days: 4_200_000,
      grantedPoints: 150,
      likes: 8_100,
      maxPoints: 160,
      tags: ['sdk:dart', 'sdk:flutter', 'platform:web', 'publisher:dart.dev'],
    },
    selected: {
      flutter: '>=3.0.0',
      published: '2024-05-29T15:37:47.000000Z',
      retracted: version === '5.8.0',
      sdk: '^3.4.0',
      version: version ?? '1.2.2',
    },
    versions: [
      { prerelease: false, retracted: false, version: '1.2.2' },
      { prerelease: true, retracted: false, version: '1.3.0-beta.1' },
      { prerelease: false, retracted: true, version: '5.8.0' },
      { prerelease: false, retracted: false, version: '0.13.0' },
    ],
  },
  type: 'packageDetails',
});

const tab = (name) => ({ click: `[data-key="tab:${name}"]` });

exports.initial = 'normal';
exports.reply = (message, current) => {
  switch (message.type) {
    case 'ready':
    case 'audit-state':
      return [{ state: states[current], type: 'state' }];
    case 'loadPackageDetails':
      return message.id === 'gone_package'
        ? [
            {
              error: GONE.lookupMessage,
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
          notes: [
            'Names are searched on this machine, in pub.dev’s list of its most used packages; a package outside it is found by typing its exact name.',
          ],
          requestId: message.requestId,
          results: [
            {
              description: 'A composable, Future-based library for making HTTP requests.',
              id: 'http',
              installedProjects: [APP.name, LIBRARY.name],
              installedVersions: ['0.13.0'],
              latest: '1.2.2',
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
  { probe: 'Installed, with the vulnerability banner' },
  { click: '[data-key="tab-more"]' },
  { probe: 'Installed, More open' },
  { click: '[data-key="tab-more"]' },
  tab('vulnerable'),
  { probe: 'Vulnerable, with what was not checked' },
  { click: '[data-key="vulnerable:http"]' },
  { probe: 'Details, advisories closed' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, advisories open' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="vulnerable:many_advisories"]' },
  { probe: 'Details, five advisories' },
  { click: '[data-key="details-back"]' },
  tab('consolidate'),
  { probe: 'Consolidate' },
  { click: '[data-key="consolidate-all-note"]' },
  { probe: 'Consolidate, some left' },
  tab('updates'),
  { probe: 'Updates, with what was not checked' },
  { click: '[data-key="update-all-note"]' },
  { probe: 'Updates, Update all leaves some' },
  { click: '[data-key="updates:http"]' },
  { probe: 'Details, an update outside the constraint' },
  { click: '[data-key="details-back"]' },
  tab('installed'),
  { click: '[data-key="installed:dio"]' },
  { probe: 'Details, a retracted lock' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:pedantic"]' },
  { probe: 'Details, a discontinued package' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:path_provider"]' },
  { probe: 'Details, an overridden package' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:http"]' },
  { probe: 'Details, two projects' },
  { click: `[data-key="project:${LIBRARY.uri}"]` },
  { probe: 'Details, a project chosen' },
  { click: '[data-key="details-back"]' },
  tab('browse'),
  { text: 'http', type: '.search input' },
  { probe: 'Browse' },
  { text: '', type: '.search input' },
  tab('installed'),
  { state: 'changing' },
  { probe: 'Installed, a change running' },
  tab('updates'),
  { probe: 'Updates, a change running' },
  tab('installed'),
  { state: 'blocked' },
  { probe: 'Installed, no Dart' },
  { click: '[data-key="installed:http"]' },
  { probe: 'Details, no Dart' },
  { click: '[data-key="details-back"]' },
  { state: 'normal' },
  { state: 'checking' },
  { probe: 'Installed, the repositories being asked' },
  tab('updates'),
  { probe: 'Updates, the repositories being asked' },
  tab('vulnerable'),
  { probe: 'Vulnerable, OSV being asked' },
  { state: 'clear' },
  { probe: 'Vulnerable, nothing found' },
  tab('updates'),
  { probe: 'Updates, nothing to update' },
  { state: 'normal' },
  tab('installed'),
  { state: 'warned' },
  { probe: 'A pubspec that could not be read, and a workspace entry with none' },
  { state: 'refused' },
  { probe: 'A default repository pub would refuse' },
  tab('sources'),
  { probe: 'Sources' },
  tab('installed'),
  { state: 'loading' },
  { probe: 'Loading' },
  { reduceMotion: true },
  { probe: 'Loading, reduced motion' },
  { reduceMotion: false },
  { state: 'untrusted' },
  { probe: 'Untrusted workspace' },
  tab('sources'),
  { probe: 'Sources, untrusted workspace' },
  tab('vulnerable'),
  { probe: 'Vulnerable, untrusted workspace' },
  tab('installed'),
  { state: 'failed' },
  { probe: 'Load failed' },
];

// Rules of the shared stylesheet that no state of this view can draw. The audit says so, and flags
// a reason that has gone stale; it is the only place that says why.
const READ_ONLY =
  'The Sources tab is read-only: a repository has no on/off state, and none is added here, since the environment and pub-tokens.json are the user’s own.';
exports.notDrawn = {
  '.source-form input[type="text"]': READ_ONLY,
  '.source-status': READ_ONLY,
  '.source.disabled .source-status': READ_ONLY,
  '.verified-mark':
    'pub.dev does not say whether a publisher is verified in what is asked, so no row has the mark.',
};
