// What the JavaScript view is shown: enough to measure its fixed regions and to draw the parts of
// the stylesheet only it uses (the registry rows, with and without a credential).
const WEB = {
  manager: 'npm',
  managerSource: 'lockfile',
  name: 'web',
  packages: [],
  relativePath: 'web/package.json',
  uri: 'file:///web/package.json',
};
const API = {
  ...WEB,
  name: 'api',
  relativePath: 'api/package.json',
  uri: 'file:///api/package.json',
};

const AXIOS = {
  consolidationNeeded: true,
  consolidationVersion: '1.7.2',
  description: 'Promise based HTTP client for the browser and node.js',
  highestSeverity: 'high',
  id: 'axios',
  installs: [
    {
      baseline: '1.6.0',
      baselineSource: 'lockfile',
      kind: 'runtime',
      projectName: 'web',
      projectUri: WEB.uri,
      range: '^1.6.0',
      updateVersion: '1.7.2',
      vulnerabilities: [{ advisoryUrl: 'https://a.test/1', severity: 'high', title: 'SSRF' }],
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
  lookup: 'found',
  ranges: ['^1.6.0', '^1.7.0'],
  updateVersion: '1.7.2',
};
const REACT = {
  consolidationNeeded: false,
  description: 'React is a JavaScript library for building user interfaces.',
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
  lookup: 'found',
  ranges: ['^18.0.0'],
};

// A fresh clone: no lockfile and no installed copy, so its version is not known and is not guessed.
const LEFT_PAD = {
  consolidationNeeded: false,
  description: 'String left pad',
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
  lookup: 'found',
  ranges: ['^1.3.0'],
  vulnerabilityCheckGap:
    'Not checked for updates or vulnerabilities: no lockfile or installed copy says which version is installed.',
};

// One package for each severity a row can be marked with, and one that is deprecated.
const ADVISED = ['low', 'moderate', 'critical', 'unknown'].map((severity) => ({
  consolidationNeeded: false,
  description: `Has one ${severity}-severity advisory`,
  highestSeverity: severity,
  id: `advised-${severity}`,
  installs: [
    {
      baseline: '1.0.0',
      baselineSource: 'lockfile',
      kind: 'runtime',
      projectName: 'web',
      projectUri: WEB.uri,
      range: '^1.0.0',
      vulnerabilities: [{ advisoryUrl: `https://a.test/${severity}`, severity, title: 'Advisory' }],
    },
  ],
  lookup: 'found',
  ranges: ['^1.0.0'],
}));
const DEPRECATED = {
  consolidationNeeded: false,
  deprecated: 'Use something that is kept up.',
  description: 'A package its authors have retired',
  id: 'retired',
  installs: [
    {
      baseline: '2.0.0',
      baselineSource: 'lockfile',
      kind: 'runtime',
      projectName: 'web',
      projectUri: WEB.uri,
      range: '^2.0.0',
      vulnerabilities: [],
    },
  ],
  lookup: 'found',
  ranges: ['^2.0.0'],
};

// Held: Updates marks it, gives it no tick box and disables its Update; its details offer Release.
const HELD = {
  consolidationNeeded: false,
  description: 'A package the user keeps where it is',
  id: 'kept',
  installs: [
    {
      baseline: '3.0.0',
      baselineSource: 'lockfile',
      held: 'here',
      kind: 'runtime',
      projectName: 'web',
      projectUri: WEB.uri,
      range: '^3.0.0',
      updateVersion: '3.1.0',
      vulnerabilities: [],
    },
  ],
  lookup: 'found',
  ranges: ['^3.0.0'],
  updateVersion: '3.1.0',
};

const base = {
  includePrerelease: false,
  lookupInProgress: false,
  packages: [AXIOS, REACT, LEFT_PAD, DEPRECATED, HELD, ...ADVISED],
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
  ],
  sourceTarget: '.npmrc',
  status: 'ready',
  trusted: true,
  warnings: [],
};
const states = {
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['web/package.json could not be read.'],
  },
  normal: base,
  busy: {
    ...base,
    lookupInProgress: true,
    operation: 'Updating axios',
    warnings: ['A package.json could not be read.'],
  },
};

const tab = (name) => ({ click: `[data-key="tab:${name}"]` });

// Enough packages not checked that the sentence keeps the rest behind Show all, so the audit measures
// that control (the link colour of its summary, and its list) in each manager, closed and open.
states.manyUnchecked = {
  ...base,
  packages: base.packages.map((entry) => ({
    ...entry,
    vulnerabilityCheckGap: 'An advisory could not be read.',
  })),
};

exports.initial = 'normal';
exports.reply = (message, current) => {
  switch (message.type) {
    case 'ready':
    case 'audit-state':
      return [{ state: states[current], type: 'state' }];
    case 'loadPackageDetails':
      return [
        {
          details: {
            id: message.id,
            selected: {
              dependencies: [{ name: 'follow-redirects', range: '^1.15.6' }],
              description: 'Promise based HTTP client',
              keywords: ['http'],
              license: 'MIT',
              maintainers: ['someone'],
              version: '1.7.2',
              vulnerabilities: [
                { advisoryUrl: 'https://a.test/1', severity: 'high', title: 'SSRF' },
                { advisoryUrl: 'https://a.test/3', severity: 'critical', title: 'Remote code' },
                { advisoryUrl: 'https://a.test/4', severity: 'low', title: 'Minor leak' },
                {
                  advisoryUrl: 'https://a.test/2',
                  severity: 'moderate',
                  title: 'Request smuggling',
                },
              ],
            },
            versions: [
              { deprecated: false, prerelease: false, tags: ['latest'], version: '1.7.2' },
              { deprecated: false, prerelease: false, tags: [], version: '1.6.0' },
            ],
          },
          requestId: message.requestId,
          type: 'packageDetails',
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
  tab('updates'),
  { probe: 'Updates' },
  { click: '[data-key="select:axios"]' },
  { probe: 'Updates, one chosen, one held' },
  { click: '[data-key="updates:kept"]' },
  { probe: 'Details, held, with Release' },
  { click: '[data-key="details-back"]' },
  tab('vulnerable'),
  { probe: 'Vulnerable' },
  tab('consolidate'),
  { probe: 'Consolidate' },
  tab('sources'),
  { probe: 'Sources' },
  { click: '[data-key="source-files-note"]' },
  { probe: 'Sources, Open note open' },
  { click: '[data-key="source-files-note"]' },
  tab('installed'),
  { click: '[data-key="installed:axios"]' },
  { probe: 'Details, installed with advisories' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, advisories open' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:react"]' },
  { click: `[data-key="project:${API.uri}"]` },
  { click: '[data-key="details-install-more"]' },
  { probe: 'Details, install choices open' },
  { click: '[data-key="details-back"]' },
  { state: 'busy' },
  { probe: 'Notices while busy' },
  { reduceMotion: true },
  { probe: 'Notices while busy, reduced motion' },
  { reduceMotion: false },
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
exports.notDrawn = {
  '.source-form input[type="text"]':
    'Only Composer has a form that adds a source; here the host asks in its own prompts.',
  '.source-status': 'A registry cannot be switched off, so its row has no state dot.',
  '.source.disabled .source-status': 'A registry cannot be switched off, so no row is disabled.',
  '.status-mark.issue':
    'Only Composer and NuGet report a declaration that cannot be restored or installed.',
  '.verified-mark': 'The npm registry does not say whether a publisher is verified.',
};
