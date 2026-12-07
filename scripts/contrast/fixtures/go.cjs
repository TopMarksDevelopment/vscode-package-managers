// What the Go view is shown, phases 1 to 3 (reading, checks and changes): two members of a go.work, a
// requirement with no hash in go.sum, a pseudo-version replaced by a folder, a deprecated module, a
// retracted version, a module that is not asked about, one the proxy does not have, a project with no
// go.sum that Create go.sum is offered for, a vendored one nothing can be changed in, and modules
// Consolidate moves, holds back and leaves out.
const VENDOR =
  'It has a vendor/modules.txt, so Go builds from the vendor folder, and a change to go.mod would leave the folder inconsistent with it. Run go mod vendor yourself after changing go.mod.';
const NO_SUM =
  'No go.sum: the first go get would write the hashes of whatever the proxy answers at that moment, as your click, so nothing is changed here. Create go.sum to record them first.';

const APP = {
  canCreateLock: false,
  goVersion: '1.22.0',
  indirectCount: 2,
  lock: { kind: 'read', relativePath: 'go/go.work.sum' },
  name: 'sandbox.example/app',
  notes: ['2 indirect requirements are not listed.'],
  packages: [],
  relativePath: 'go/app/go.mod',
  uri: 'file:///go/app/go.mod',
  vendored: false,
  workspace: { name: 'go (go.work)', uri: 'file:///go/go.work' },
};
const LIBRARY = {
  canCreateLock: false,
  changeBlockedReason: VENDOR,
  indirectCount: 0,
  lock: { kind: 'none' },
  name: 'sandbox.example/library',
  notes: ['It has a vendor/modules.txt, so Go builds from the vendor folder.'],
  packages: [],
  relativePath: 'go/library/go.mod',
  uri: 'file:///go/library/go.mod',
  vendored: true,
  workspace: { name: 'go (go.work)', uri: 'file:///go/go.work' },
};
// A project with requirements and no go.sum: its own notice offers Create go.sum.
const TOOLS = {
  canCreateLock: true,
  changeBlockedReason: NO_SUM,
  indirectCount: 3,
  lock: { kind: 'none' },
  name: 'sandbox.example/tools',
  notes: ['3 indirect requirements are not listed.'],
  packages: [],
  relativePath: 'go/tools/go.mod',
  uri: 'file:///go/tools/go.mod',
  vendored: false,
};
const install = (project, overrides) => ({
  ...(project.changeBlockedReason
    ? {
        changeBlockedReason: project.changeBlockedReason,
        removeBlockedReason: project.changeBlockedReason,
      }
    : {}),
  checksum: 'recorded',
  line: 5,
  projectName: project.name,
  projectUri: project.uri,
  pseudo: false,
  retracted: false,
  vulnerabilities: [],
  ...overrides,
});

const advisory = (id, severity) => ({
  advisoryUrl: `https://pkg.go.dev/vuln/${id}`,
  aliases: [],
  id,
  severity,
  title: `A ${severity} problem in the module`,
});

const UUID = {
  consolidation: { kind: 'needed', version: 'v1.6.0' },
  id: 'github.com/google/uuid',
  installs: [
    install(APP, {
      baseline: 'v1.3.0',
      consolidation: { kind: 'move', version: 'v1.6.0' },
      note: 'The workspace builds v1.6.0, which sandbox.example/library requires.',
      updateNote:
        'It raises the go line of go.mod from 1.22.0 to 1.23, and Go adds a toolchain line.',
      updateVersion: 'v1.6.0',
    }),
    install(LIBRARY, { baseline: 'v1.6.0' }),
  ],
  lookup: 'found',
  updateVersion: 'v1.6.0',
};
const TEXT = {
  highestSeverity: 'critical',
  id: 'golang.org/x/text',
  installs: [
    install(LIBRARY, { baseline: 'v0.3.0', updateVersion: 'v0.14.0' }),
    install(APP, {
      baseline: 'v0.3.6',
      updateVersion: 'v0.14.0',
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
  updateVersion: 'v0.14.0',
};
const YAML = {
  highestSeverity: 'moderate',
  id: 'gopkg.in/yaml.v2',
  installs: [
    install(APP, {
      baseline: 'v2.2.2',
      updateBlockedReason:
        'It needs Go 1.99, and the Go found is 1.24.7. Every command runs with GOTOOLCHAIN=local, so Go would refuse it.',
      updateVersion: 'v2.4.0',
      vulnerabilities: [advisory('GHSA-aaaa-bbbb-0006', 'moderate')],
    }),
  ],
  lookup: 'found',
  updateVersion: 'v2.4.0',
};
const CHECKED = {
  id: 'github.com/inconshreveable/mousetrap',
  installs: [
    install(LIBRARY, {
      baseline: 'v1.0.0',
      retracted: true,
      updateGap: 'The module proxy does not have this module.',
      vulnerabilityGap: 'An advisory could not be read.',
    }),
  ],
  lookup: 'found',
  retracted:
    "Retracted: v1.0.0 in sandbox.example/library. The module's author has withdrawn this version; the project still builds from it, and Go warns when one is chosen.",
};
const COBRA = {
  consolidation: { kind: 'needed', version: 'v1.8.0' },
  deprecated: 'use github.com/spf13/cobra/v2 instead.',
  id: 'github.com/spf13/cobra',
  installs: [
    install(APP, { baseline: 'v1.8.0', checksum: 'missing' }),
    install(LIBRARY, {
      baseline: 'v1.7.0',
      checksum: 'unknown',
      consolidation: { kind: 'move', version: 'v1.8.0' },
    }),
  ],
  lookup: 'found',
};
const LIB = {
  id: 'sandbox.example/library',
  installs: [
    install(APP, {
      baseline: 'v0.0.0-20240102030405-abcdef123456',
      note: 'The version is a pseudo-version: a commit, not a release. Replaced by a folder in go.mod, so what is built is not this version.',
      pseudo: true,
      replaced: 'folder',
    }),
  ],
  lookup: 'notAsked',
};
// A module Consolidate leaves out whole: a pseudo-version cannot be ordered against a release.
const ODD = {
  consolidation: {
    kind: 'unavailable',
    reason:
      'It is required as a pseudo-version, a commit, in sandbox.example/app, which cannot be ordered against a release.',
  },
  id: 'sandbox.example/odd',
  installs: [
    install(APP, { baseline: 'v0.0.0-20240102030405-abcdef123456', pseudo: true }),
    install(LIBRARY, { baseline: 'v1.0.0' }),
  ],
  lookup: 'notAsked',
};
// A project held back from the target: it excludes it.
const HELD = {
  consolidation: { kind: 'needed', version: 'v2.1.0' },
  id: 'sandbox.example/held',
  installs: [
    install(APP, {
      baseline: 'v2.0.0',
      consolidation: {
        kind: 'hold',
        reason: 'sandbox.example/app excludes v2.1.0, so Go would refuse it.',
      },
    }),
    install(TOOLS, { baseline: 'v2.1.0' }),
  ],
  lookup: 'notAsked',
};
const PRIVATE = {
  id: 'corp.example/internal',
  installs: [install(APP, { baseline: 'v2.0.0' })],
  lookup: 'skipped',
  lookupMessage: 'It is private (GOPRIVATE), so no proxy is asked about it.',
};
const GONE = {
  id: 'gone.example/module',
  installs: [install(LIBRARY, { baseline: 'v0.1.0' })],
  lookup: 'notFound',
  lookupMessage: 'gone.example/module was not found in the module proxy.',
};

// The Sources tab: a proxy with a credential, the one after it, direct, an entry that is not used, the
// patterns with what they cover, and where credentials come from.
const SOURCES = [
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
    key: 'proxy:1',
    kind: 'proxy',
    name: 'proxy.golang.org',
    origin: 'GOPROXY, from your own Go configuration',
    queried: true,
    reason: 'If it fails in any way, the next is asked.',
    userFile: true,
  },
  {
    key: 'direct:2',
    kind: 'direct',
    name: 'direct',
    origin: 'GOPROXY, from your own Go configuration',
    queried: false,
    reason:
      'The version control host a module path names. This view never asks it, so a module that only direct could serve is reported as not asked, not as missing.',
    userFile: true,
  },
  {
    key: 'unusable:3',
    kind: 'proxy',
    name: 'An entry that is not used',
    origin: 'GOPROXY, from your own Go configuration',
    queried: false,
    reason: 'A proxy in GOPROXY is not https, or is a folder.',
    userFile: true,
  },
  {
    coverCount: 2,
    covers: ['corp.example/internal', 'corp.example/tools'],
    key: 'private:0',
    kind: 'private',
    name: 'corp.example/*',
    origin: 'GOPRIVATE, from the environment',
    queried: false,
    reason: 'Private: no proxy and no advisory database is asked about a module it covers.',
  },
  {
    coverCount: 0,
    covers: [],
    key: 'noproxy:0',
    kind: 'noproxy',
    name: 'gone.example',
    origin: 'GONOPROXY, from your own Go configuration',
    queried: false,
    reason: 'No proxy is asked about a module it covers, nor is the advisory database.',
    userFile: true,
  },
  {
    key: 'credentials',
    kind: 'credentials',
    name: 'Credentials',
    origin: 'GOAUTH, from Go’s defaults',
    queried: false,
    reason:
      'An entry of your .netrc for a proxy’s host and port, or a user name and password written in its GOPROXY entry, is sent to that proxy only, over https or to this machine, and follows no redirect. A program is never run to get one.',
  },
];

const base = {
  includePrerelease: false,
  lookupInProgress: false,
  packages: [PRIVATE, GONE, UUID, COBRA, LIB, TEXT, YAML, CHECKED, ODD, HELD],
  projects: [APP, LIBRARY, TOOLS],
  sources: SOURCES,
  status: 'ready',
  trusted: true,
  warnings: [],
};

const states = {
  changing: { ...base, operation: 'Updating github.com/google/uuid' },
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['Package information could not be loaded. See the output channel for details.'],
  },
  loading: { ...base, status: 'loading' },
  noGo: {
    ...base,
    changesBlockedReason: 'Go was not found on the PATH. Set topMarksGoPackageManager.goPath.',
  },
  normal: base,
  untrusted: { ...base, trusted: false },
  warned: {
    ...base,
    warnings: ['go/broken/go.mod is not a valid go.mod: line 4: "v1" is not a version'],
  },
};

const details = (id, version) => ({
  details: {
    deprecated:
      id === 'github.com/spf13/cobra' ? 'use github.com/spf13/cobra/v2 instead.' : undefined,
    id,
    selected: {
      goVersion: '1.23',
      published: '2024-03-02',
      retracted: version === 'v1.7.0',
      version: version ?? 'v1.8.0',
    },
    versions: [
      { prerelease: false, pseudo: false, retracted: false, version: 'v1.8.0' },
      { prerelease: false, pseudo: false, retracted: true, version: 'v1.7.0' },
      { prerelease: false, pseudo: false, retracted: false, version: 'v1.6.0' },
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
      return message.id === 'corp.example/internal'
        ? [
            {
              error: 'It is private (GOPRIVATE), so no proxy is asked about it.',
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
              id: 'github.com/spf13/cobra',
              installedProjects: [APP.name, LIBRARY.name],
              installedVersions: ['v1.8.0', 'v1.7.0'],
              latest: 'v1.8.0',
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
  tab('browse'),
  { text: 'github.com/spf13/cobra', type: '.search input' },
  { probe: 'Browse' },
  { wait: 600 },
  { click: '[data-key="browse:github.com/spf13/cobra"]' },
  { probe: 'Details, deprecated' },
  { click: '[data-key="details-back"]' },
  { text: '', type: '.search input' },
  tab('sources'),
  { probe: 'Sources' },
  { click: '[data-key="source-files-note"]' },
  { probe: 'Sources, the file warning open' },
  tab('installed'),
  { click: '[data-key="installed:github.com/google/uuid"]' },
  { probe: 'Details, two projects' },
  { click: `[data-key="project:${LIBRARY.uri}"]` },
  { probe: 'Details, two projects chosen' },
  { click: '[data-key="details-back"]' },
  tab('vulnerable'),
  { probe: 'Vulnerable' },
  { click: '[data-key="vulnerable:golang.org/x/text"]' },
  { probe: 'Details, advisories closed' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, advisories open' },
  { click: '[data-key="details-back"]' },
  tab('updates'),
  { probe: 'Updates' },
  { click: '[data-key="update-all-note"]' },
  { probe: 'Updates, some left' },
  tab('consolidate'),
  { probe: 'Consolidate' },
  { click: '[data-key="consolidate-all-note"]' },
  { probe: 'Consolidate, some left' },
  { click: '[data-key="consolidate:github.com/spf13/cobra"]' },
  { probe: 'Details, Consolidate' },
  { click: '[data-key="details-back"]' },
  tab('installed'),
  { click: '[data-key="installed:corp.example/internal"]' },
  { probe: 'Details, not asked about' },
  { click: '[data-key="details-back"]' },
  { state: 'warned' },
  { probe: 'A go.mod that could not be read' },
  { state: 'loading' },
  { probe: 'Loading' },
  { reduceMotion: true },
  { probe: 'Loading, reduced motion' },
  { reduceMotion: false },
  { state: 'noGo' },
  { probe: 'No Go to run' },
  { state: 'changing' },
  { probe: 'A change is running' },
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
// a reason that has gone stale; it is the only place that says why. The list was taken from a run of
// the audit.
exports.notDrawn = {
  '.status-mark.vulnerable.low':
    "A row's mark is its module's worst severity, and the fixture's modules have critical and moderate, so no row has this one.",
  '.status-mark.vulnerable.unknown':
    "A row's mark is its module's worst severity, and the fixture's modules have critical and moderate, so no row has this one.",
  '.status-mark.vulnerable.high':
    "A row's mark is its module's worst severity, and the fixture's modules have critical and moderate, so no row has this one.",
  '.source-status':
    'Sources rows have no on/off state: Go’s configuration is read here, never switched.',
  '.source.disabled .source-status':
    'Sources rows have no on/off state: Go’s configuration is read here, never switched.',
  '.source-form input[type="text"]':
    'Adding a source is not offered: it would be go env -w, which writes the user’s own configuration.',
  '.verified-mark':
    'A module proxy does not say whether an owner is verified, so no row has the mark.',
};
