// What the Composer view is shown. It covers every kind of row, notice and control the stylesheet
// styles: an advisory of each severity, an update, an abandoned package, an unchecked one, a
// package declared at different constraints, and Sources with a disabled and a credentialed row.
const APP = {
  about: ['Platform requirements, not packages: php >=8.1, ext-json *.'],
  hasLock: true,
  name: 'sandbox/composer-app',
  notes: [],
  packagistDisabled: false,
  packages: [],
  relativePath: 'composer/app/composer.json',
  uri: 'file:///app/composer.json',
};
const LIBRARY = {
  about: [],
  hasLock: true,
  name: 'sandbox/composer-library',
  notes: [],
  packagistDisabled: false,
  packages: [],
  relativePath: 'composer/library/composer.json',
  uri: 'file:///library/composer.json',
};
const install = (project, overrides) => ({
  constraint: '^3.5',
  kind: 'runtime',
  local: false,
  projectName: project.name,
  projectUri: project.uri,
  vulnerabilities: [],
  ...overrides,
});
const advisory = (id, severity, title) => ({
  advisoryUrl: `https://example.test/${id}`,
  cve: 'CVE-2022-31043',
  id,
  severity,
  title,
});

const GUZZLE = {
  description: 'Guzzle is a PHP HTTP client library',
  highestSeverity: 'critical',
  id: 'guzzlehttp/guzzle',
  installs: [
    install(APP, {
      baseline: '6.5.5',
      constraint: '^6.5',
      locked: '6.5.5',
      updateRoute: 'lock',
      updateVersion: '6.5.8',
      vulnerabilities: [
        advisory('PKSA-1', 'high', 'Fix failure to strip Authorization header on HTTP downgrade'),
        advisory('PKSA-2', 'moderate', 'Cross-domain cookie leakage'),
        advisory('PKSA-3', 'critical', 'Failure to strip the Cookie header on change in host'),
        advisory('PKSA-4', 'low', 'CURLOPT_HTTPAUTH option not cleared on change of origin'),
      ],
    }),
  ],
  lookup: 'found',
  updateVersion: '6.5.8',
};
const MONOLOG = {
  consolidation: { constraint: '^3.12', kind: 'needed' },
  description: 'Sends your logs to files, sockets, inboxes, databases and various web services',
  id: 'monolog/monolog',
  installs: [
    install(APP, { baseline: '3.12.1', constraint: '^3.5', locked: '3.12.1' }),
    install(LIBRARY, {
      baseline: '3.5.0',
      consolidation: { constraint: '^3.12', kind: 'move' },
      constraint: '^3.0',
      locked: '3.5.0',
      updateNote: 'Needs a new constraint.',
      updateRoute: 'constraint',
      updateVersion: '3.12.1',
    }),
  ],
  lookup: 'found',
  updateVersion: '3.12.1',
};
const OLD = {
  abandoned: 'Abandoned; use acme/new instead.',
  description: 'An old package whose lock is behind its constraint',
  id: 'acme/old',
  installs: [
    install(APP, {
      baseline: '1.9.0',
      constraint: '^2.0',
      locked: '1.9.0',
      note: 'composer.lock is out of date: 1.9.0 does not satisfy ^2.0. Run composer update.',
    }),
  ],
  lookup: 'found',
};
const PRIVATE = {
  description: 'A package from a private repository that could not be checked',
  id: 'acme/private',
  installs: [
    install(LIBRARY, {
      baseline: '0.4.0',
      constraint: '^0.4',
      locked: '0.4.0',
      vulnerabilityGap:
        'Packagist does not hold this package, so it was not checked for advisories.',
    }),
  ],
  lookup: 'notFound',
};

// One package for each severity a row can be marked with, so each colour of the mark is drawn.
const ADVISED = ['low', 'moderate', 'high', 'unknown'].map((severity) => ({
  description: `Has one ${severity}-severity advisory`,
  id: `acme/${severity}`,
  installs: [
    install(LIBRARY, {
      baseline: '1.0.0',
      constraint: '^1.0',
      locked: '1.0.0',
      vulnerabilities: [advisory(`PKSA-${severity}`, severity, `A ${severity} advisory`)],
    }),
  ],
  lookup: 'found',
}));

const SOURCES = [
  {
    enabled: true,
    hasCredential: false,
    id: 'packagist.org',
    key: 'packagist',
    place: 'repo.packagist.org',
    queried: true,
    scope: 'default',
    type: 'composer',
  },
  {
    hasCredential: true,
    id: 'private',
    key: 'private',
    place: 'repo.example.test',
    project: { name: APP.name, uri: APP.uri },
    queried: true,
    scope: 'project',
    type: 'composer',
  },
  {
    hasCredential: false,
    id: 'local',
    key: 'local',
    place: '../packages',
    project: { name: LIBRARY.name, uri: LIBRARY.uri },
    queried: false,
    reason: 'A path repository is not asked for versions.',
    removeBlockedReason: 'It is declared in a list entry without an id.',
    scope: 'project',
    type: 'path',
  },
];

const base = {
  includePrerelease: false,
  lookupInProgress: false,
  packages: [GUZZLE, MONOLOG, OLD, PRIVATE, ...ADVISED],
  projects: [APP, LIBRARY],
  sources: SOURCES,
  status: 'ready',
  trusted: true,
  warnings: [],
};

const states = {
  blocked: { ...base, changesBlockedReason: 'Composer 2 was not found on the PATH.' },
  busy: {
    ...base,
    lookupInProgress: true,
    operation: 'Updating guzzlehttp/guzzle',
    warnings: ['composer/app/composer.json could not be read completely.'],
  },
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['composer/app/composer.json could not be read.'],
  },
  normal: base,
  packagistOff: {
    ...base,
    sources: SOURCES.map((source) =>
      source.scope === 'default' ? { ...source, enabled: false } : source,
    ),
  },
  untrusted: { ...base, trusted: false },
};

const details = (id) => ({
  details: {
    id,
    selected: {
      description: 'Sends your logs to files, sockets, inboxes, databases and various web services',
      homepage: `https://example.test/${id}`,
      keywords: ['log', 'logging'],
      license: 'MIT',
      requirements: [
        { constraint: '>=8.1', name: 'php' },
        { constraint: '^2.0 || ^3.0', name: 'psr/log' },
      ],
      version: '3.12.1',
      ...(id === 'acme/old' ? { abandoned: 'Abandoned; use acme/new instead.' } : {}),
    },
    versions: [
      { prerelease: false, version: '3.12.1' },
      { prerelease: false, version: '3.5.0' },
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
      return [{ ...details(message.id), requestId: message.requestId }];
    case 'search':
      return [
        {
          append: false,
          errors: [],
          hasMore: true,
          requestId: message.requestId,
          results: [
            {
              description: 'Logging for PHP',
              downloads: 1200000,
              id: 'monolog/monolog',
              installedProjects: [APP.name],
              installedVersions: ['3.12.1'],
            },
            {
              abandoned: 'Abandoned; use acme/new instead.',
              description: 'Something abandoned',
              downloads: 900,
              id: 'acme/gone',
              installedProjects: [],
              installedVersions: [],
            },
            {
              description: 'Not installed anywhere',
              downloads: 50,
              id: 'acme/fresh',
              installedProjects: [],
              installedVersions: [],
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
  tab('updates'),
  { probe: 'Updates' },
  { click: '[data-key="update-all-note"]' },
  { probe: 'Updates, Update all note open' },
  { click: '[data-key="update-all-note"]' },
  tab('vulnerable'),
  { probe: 'Vulnerable' },
  tab('consolidate'),
  { probe: 'Consolidate' },
  tab('browse'),
  { text: 'monolog', type: '.search input' },
  { probe: 'Browse' },
  { click: '[data-key="browse:acme/fresh"]' },
  { probe: 'Details, not installed' },
  { click: '[data-key="details-back"]' },
  { text: '', type: '.search input' },
  tab('installed'),
  { click: '[data-key="installed:guzzlehttp/guzzle"]' },
  { probe: 'Details, installed with advisories' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, advisories open' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:monolog/monolog"]' },
  { probe: 'Details, installed and up to date in one project' },
  { click: '[data-key="project-about"]' },
  { probe: 'Details, project note open' },
  { click: '[data-key="project-about"]' },
  { click: `[data-key="project:${LIBRARY.uri}"]` },
  { click: '[data-key="details-install-more"]' },
  { probe: 'Details, install choices open' },
  { click: '[data-key="details-back"]' },
  tab('sources'),
  { probe: 'Sources' },
  { click: '[data-key="source-files-note"]' },
  { probe: 'Sources, Open note open' },
  { click: '[data-key="source-files-note"]' },
  { click: '[data-key="source-add"]' },
  { probe: 'Sources, Add form' },
  { state: 'packagistOff' },
  { probe: 'Sources, Packagist off' },
  { state: 'normal' },
  tab('installed'),
  { state: 'busy' },
  { probe: 'Notices while busy' },
  { reduceMotion: true },
  { probe: 'Notices while busy, reduced motion' },
  { reduceMotion: false },
  { state: 'untrusted' },
  { probe: 'Untrusted workspace' },
  { state: 'blocked' },
  { probe: 'Composer missing' },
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
  '.verified-mark':
    'Packagist does not say who owns a package, so no row has a verified owner mark.',
};
