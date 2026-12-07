// What the NuGet view is shown: enough to measure its fixed regions (it has the extra feed filter)
// and to draw what only it has: the verified owner mark, deprecation and the Sources rows.
const APP = {
  name: 'App',
  packages: [],
  relativePath: 'src/App/App.csproj',
  uri: 'file:///App.csproj',
};
const WORKER = {
  name: 'Worker',
  packages: [],
  relativePath: 'src/Worker/Worker.csproj',
  uri: 'file:///Worker.csproj',
};

const SERILOG = {
  consolidationNeeded: true,
  deprecated: true,
  description: 'Simple .NET logging with fully-structured events',
  highestSeverity: 'high',
  id: 'Serilog',
  installs: [
    {
      deprecation: { reasons: ['Legacy'] },
      projectName: 'App',
      projectUri: APP.uri,
      reference: { id: 'Serilog', version: '3.1.1', versionOrigin: 'project' },
      updateVersion: '4.2.0',
      vulnerabilities: [{ severity: 'high', title: 'Advisory' }],
    },
    {
      projectName: 'Worker',
      projectUri: WORKER.uri,
      reference: { id: 'Serilog', version: '4.0.0', versionOrigin: 'project' },
      updateVersion: '4.2.0',
      vulnerabilities: [],
    },
  ],
  latestVersion: '4.2.0',
  lookup: 'found',
  publisher: { name: 'serilog', ownersFrom: 'owners', verified: true },
  updateVersion: '4.2.0',
  versions: ['3.1.1', '4.0.0'],
};
const POLLY = {
  consolidationNeeded: false,
  deprecated: false,
  description: 'Polly is a resilience and transient-fault-handling library',
  id: 'Polly',
  installs: [
    {
      projectName: 'Worker',
      projectUri: WORKER.uri,
      reference: { id: 'Polly', version: '8.4.0', versionOrigin: 'project' },
      vulnerabilities: [],
    },
  ],
  lookup: 'found',
  versions: ['8.4.0'],
};

// One package for each severity a row can be marked with, and one whose reference cannot restore.
const ADVISED = ['low', 'moderate', 'critical', 'unknown'].map((severity) => ({
  consolidationNeeded: false,
  deprecated: false,
  description: `Has one ${severity}-severity advisory`,
  highestSeverity: severity,
  id: `Advised.${severity}`,
  installs: [
    {
      projectName: 'Worker',
      projectUri: WORKER.uri,
      reference: { id: `Advised.${severity}`, version: '1.0.0', versionOrigin: 'project' },
      vulnerabilities: [{ severity, title: 'Advisory' }],
    },
  ],
  lookup: 'found',
  versions: ['1.0.0'],
}));
const BROKEN = {
  consolidationNeeded: false,
  deprecated: false,
  description: 'A reference that will not restore',
  id: 'Broken.Reference',
  installs: [
    {
      projectName: 'Worker',
      projectUri: WORKER.uri,
      reference: {
        id: 'Broken.Reference',
        issue:
          'NU1008: Projects that use central package management should not define the version.',
        version: '1.0.0',
        versionOrigin: 'project',
      },
      vulnerabilities: [],
    },
  ],
  lookup: 'found',
  versions: ['1.0.0'],
};

const base = {
  feeds: [
    { key: 'https://api.nuget.org/v3/index.json', kind: 'remote', name: 'nuget.org' },
    { key: 'local', kind: 'local', name: 'Local packages' },
  ],
  includePrerelease: false,
  lookupInProgress: false,
  packages: [POLLY, SERILOG, BROKEN, ...ADVISED],
  projects: [APP, WORKER],
  sources: [
    {
      canRemove: true,
      canToggle: true,
      declaredIn: '/repo/NuGet.Config',
      enabled: true,
      place: 'api.nuget.org',
      name: 'nuget.org',
      provenance: 'workspace',
      workspaceFolder: 'repo',
      workspaceFolderUri: 'file:///repo',
    },
    {
      canRemove: false,
      canToggle: false,
      declaredIn: '/home/NuGet.Config',
      enabled: false,
      place: '/packages',
      name: 'Local packages',
      provenance: 'inherited',
      workspaceFolder: 'repo',
      workspaceFolderUri: 'file:///repo',
    },
  ],
  status: 'ready',
  trusted: true,
  warnings: [],
};
const states = {
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['src/App/App.csproj could not be read.'],
  },
  normal: base,
  busy: {
    ...base,
    lookupInProgress: true,
    operation: 'Updating Serilog',
    warnings: ['A project could not be read.'],
  },
};

const tab = (name) => ({ click: `[data-key="tab:${name}"]` });

// Enough packages not checked that the sentence keeps the rest behind Show all, so the audit measures
// that control (the link colour of its summary, and its list) in each manager, closed and open.
states.manyUnchecked = {
  ...base,
  packages: base.packages.map((entry) => ({ ...entry, advisoriesUnavailableFrom: 'Corp feed' })),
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
              authors: 'Serilog Contributors',
              dependencyGroups: [
                {
                  dependencies: [{ id: 'System.Memory', range: '>= 4.5.5' }],
                  targetFramework: 'net8.0',
                },
              ],
              description: 'Structured logging',
              feedName: 'nuget.org',
              id: message.id,
              publisher: { name: 'serilog', ownersFrom: 'owners', verified: true },
              reportsAdvisories: true,
              requireLicenseAcceptance: false,
              tags: ['logging'],
              version: '4.2.0',
              vulnerabilities: [
                { advisoryUrl: 'https://example.test/advisories/1', severity: 'high' },
                { advisoryUrl: 'https://example.test/advisories/2', severity: 'low' },
                { advisoryUrl: 'https://example.test/advisories/3', severity: 'moderate' },
                { advisoryUrl: 'https://example.test/advisories/4', severity: 'critical' },
              ],
            },
            versions: [
              { deprecated: false, prerelease: false, version: '4.2.0', vulnerable: false },
              { deprecated: true, prerelease: false, version: '3.1.1', vulnerable: true },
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
  { click: '[data-key="installed:Serilog"]' },
  { probe: 'Details, installed with advisories' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, advisories open' },
  { click: '[data-key="details-back"]' },
  { state: 'busy' },
  { probe: 'Notices while busy' },
  { reduceMotion: true },
  { probe: 'Notices while busy, reduced motion' },
  { reduceMotion: false },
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
    'Only Composer has a form that adds a source; here the host asks in its own prompts.',
};
