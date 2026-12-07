// What the Maven view is shown, phases 1 to 3 (reading, checks and changes): a reactor root with two
// modules, versions set in the dependency, by a property, by management in the workspace and in a
// remote parent, and by a BOM; a dependency in a profile, one inherited from the parent, one whose
// version could not be worked out, and a POM that could not be read; an update, an advisory of each
// severity, an internal artifact that is not asked about and one Central does not have; and Browse.
// Phase 3 adds a version shared by a property, versions that cannot be changed (a BOM, a remote
// parent), an artifact to consolidate and one whose flavours differ, and a change running.
const ROOT = {
  coordinates: 'org.example.ws:root:1.0-SNAPSHOT',
  name: 'root',
  notes: [],
  packaging: 'pom',
  relativePath: 'maven/pom.xml',
  uri: 'file:///maven/pom.xml',
};
const LIB = {
  aggregator: 'root',
  coordinates: 'org.example.ws:lib:1.0-SNAPSHOT',
  name: 'lib',
  notes: [],
  packaging: 'jar',
  relativePath: 'maven/lib/pom.xml',
  uri: 'file:///maven/lib/pom.xml',
};
const APP = {
  aggregator: 'root',
  coordinates: 'org.example.ws:app:1.0-SNAPSHOT',
  name: 'app',
  notes: [],
  packaging: 'jar',
  relativePath: 'maven/app/pom.xml',
  uri: 'file:///maven/app/pom.xml',
};
const BROKEN = {
  name: 'broken',
  notes: [],
  packaging: 'jar',
  problem: 'It has a document type declaration, which is not read.',
  relativePath: 'maven/broken/pom.xml',
  uri: 'file:///maven/broken/pom.xml',
};

const at = (project, line) => ({ label: project.relativePath, line, uri: project.uri });
const install = (project, overrides) => ({
  declaredAt: at(project, 14),
  optional: false,
  projectName: project.name,
  projectUri: project.uri,
  scope: 'compile',
  vulnerabilities: [],
  ...overrides,
});

const advisory = (id, severity) => ({
  advisoryUrl: `https://github.com/advisories/${id}`,
  aliases: [],
  id,
  severity,
  title: `A ${severity} problem in the artifact`,
});

const GUAVA = {
  artifactId: 'guava',
  groupId: 'com.google.guava',
  id: 'com.google.guava:guava',
  installs: [
    install(LIB, {
      origin: {
        kind: 'property',
        place: at(ROOT, 20),
        summary: 'Property guava.version, set in maven/pom.xml line 20',
      },
      sharedWith: ['root'],
      updateVersion: '33.8.0-jre',
      version: '33.2.1-jre',
      written: '${guava.version}',
    }),
    install(APP, {
      origin: {
        kind: 'literal',
        place: at(APP, 12),
        summary: 'Written in maven/app/pom.xml line 12',
      },
      updateVersion: '33.8.0-jre',
      version: '32.1.3-jre',
    }),
  ],
  consolidation: { kind: 'needed', version: '33.2.1-jre' },
  lookup: 'found',
  updateVersion: '33.8.0-jre',
};
const COMMONS = {
  artifactId: 'commons-lang3',
  groupId: 'org.apache.commons',
  id: 'org.apache.commons:commons-lang3',
  installs: [
    install(LIB, {
      origin: {
        kind: 'managed',
        place: at(ROOT, 32),
        summary:
          'Managed in maven/pom.xml line 32, by property commons.version, set in maven/pom.xml line 21',
      },
      version: '3.14.0',
      vulnerabilities: [advisory('GHSA-j288-q9x7-2f5v', 'moderate')],
    }),
  ],
  highestSeverity: 'moderate',
  lookup: 'found',
};
const JACKSON = {
  artifactId: 'jackson-databind',
  groupId: 'com.fasterxml.jackson.core',
  id: 'com.fasterxml.jackson.core:jackson-databind',
  installs: [
    install(APP, {
      origin: {
        kind: 'bom',
        place: at(ROOT, 39),
        summary: 'BOM com.fasterxml.jackson:jackson-bom:2.17.1, imported in maven/pom.xml line 39',
      },
      changeBlockedReason:
        'Its version comes from the BOM com.fasterxml.jackson:jackson-bom:2.17.1, imported in maven/pom.xml line 39. A BOM’s versions are not changed here: changing the import moves everything the BOM manages.',
      updateVersion: '2.17.2',
      version: '2.17.1',
      vulnerabilities: [advisory('GHSA-aaaa-bbbb-0002', 'high')],
    }),
  ],
  highestSeverity: 'high',
  lookup: 'found',
};
const SLF4J = {
  artifactId: 'slf4j-api',
  groupId: 'org.slf4j',
  id: 'org.slf4j:slf4j-api',
  installs: [
    install(LIB, {
      changeBlockedReason:
        'Its version is managed in the parent org.example.remote:company-parent:4, which is outside the workspace, so it is not changed here.',
      inheritedFrom: at(ROOT, 50),
      declaredAt: at(ROOT, 50),
      removeBlockedReason:
        'It is inherited from maven/pom.xml line 50; remove it there, which changes every module that inherits it.',
      origin: {
        kind: 'managed',
        place: { label: 'org.example.remote:company-parent:4', line: 8 },
        summary: 'Managed in the parent org.example.remote:company-parent:4 (from Maven Central)',
      },
      version: '2.0.13',
      vulnerabilities: [advisory('GHSA-aaaa-bbbb-0003', 'low')],
    }),
  ],
  highestSeverity: 'low',
  lookup: 'found',
};
const LOG4J = {
  artifactId: 'log4j-core',
  groupId: 'org.apache.logging.log4j',
  highestSeverity: 'critical',
  id: 'org.apache.logging.log4j:log4j-core',
  installs: [
    install(APP, {
      origin: {
        kind: 'literal',
        place: at(APP, 18),
        summary: 'Written in maven/app/pom.xml line 18',
      },
      version: '2.14.1',
      vulnerabilities: [
        advisory('GHSA-jfh8-c2jp-5v3q', 'critical'),
        advisory('GHSA-aaaa-bbbb-0004', 'unknown'),
      ],
    }),
  ],
  lookup: 'found',
};
const NETTY = {
  artifactId: 'netty-codec',
  groupId: 'io.netty',
  highestSeverity: 'unknown',
  id: 'io.netty:netty-codec',
  installs: [
    install(LIB, {
      origin: {
        kind: 'literal',
        place: at(LIB, 22),
        summary: 'Written in maven/lib/pom.xml line 22',
      },
      version: '4.1.100.Final',
      vulnerabilities: [advisory('GHSA-aaaa-bbbb-0005', 'unknown')],
    }),
  ],
  lookup: 'found',
};
// An artifact that is a project of this workspace: its name is sent to no one.
const INTERNAL = {
  artifactId: 'internal',
  groupId: 'org.example.ws',
  id: 'org.example.ws:internal',
  installs: [
    install(APP, {
      origin: {
        kind: 'literal',
        place: at(APP, 24),
        summary: 'Written in maven/app/pom.xml line 24',
      },
      updateGap: 'It is a project of this workspace, so its name is not sent to Maven Central.',
      version: '1.2.0',
      vulnerabilityGap:
        'It is a project of this workspace, so its name is not sent to Maven Central. Nothing about it is sent to the advisory database either.',
    }),
  ],
  lookup: 'skipped',
  lookupMessage: 'It is a project of this workspace, so its name is not sent to Maven Central.',
};
// Central does not have it: its lookup failed to find it.
const MISSING = {
  artifactId: 'gone',
  groupId: 'org.example.old',
  id: 'org.example.old:gone',
  installs: [
    install(LIB, {
      origin: {
        kind: 'literal',
        place: at(LIB, 26),
        summary: 'Written in maven/lib/pom.xml line 26',
      },
      updateGap:
        'org.example.old:gone is not on Maven Central, so there is nothing to compare its version with.',
      version: '0.9',
      vulnerabilityGap:
        'org.example.old:gone is not on Maven Central, and only what Central lists is sent to the advisory database.',
    }),
  ],
  lookup: 'notFound',
  lookupMessage: 'org.example.old:gone was not found on Maven Central.',
};
const JUNIT = {
  artifactId: 'junit-jupiter',
  groupId: 'org.junit.jupiter',
  id: 'org.junit.jupiter:junit-jupiter',
  installs: [
    install(APP, {
      origin: {
        kind: 'unknown',
        summary: '${junit.version} is not set in any POM read. It may be set on the command line.',
      },
      problem: '${junit.version} is not set in any POM read. It may be set on the command line.',
      profile: 'in profile ci (when the property ci is set)',
      scope: 'test',
      written: '${junit.version}',
    }),
  ],
  lookup: 'notAsked',
};

// Declared as two builds of the library, which Consolidate does not make one.
const NETTY_FLAVOURS = {
  artifactId: 'netty-tcnative',
  consolidation: {
    kind: 'unavailable',
    reason:
      'Its versions are different builds (2.0.65.Final-linux, 2.0.61.Final-osx), so they are not made one.',
  },
  groupId: 'io.netty',
  id: 'io.netty:netty-tcnative',
  installs: [
    install(LIB, {
      origin: {
        kind: 'literal',
        place: at(LIB, 30),
        summary: 'Written in maven/lib/pom.xml line 30',
      },
      version: '2.0.65.Final-linux',
    }),
    install(APP, {
      origin: {
        kind: 'literal',
        place: at(APP, 30),
        summary: 'Written in maven/app/pom.xml line 30',
      },
      version: '2.0.61.Final-osx',
    }),
  ],
  lookup: 'found',
};

const SOURCES = [
  {
    answered:
      'corp (nexus.example.test) answered 401: it did not accept the credential from your settings.',
    credential:
      'The credential of server corp in your settings is sent to it, and to nothing else.',
    file: 'user',
    key: 'mirror:corp',
    kind: 'mirror',
    location: 'nexus.example.test',
    name: 'corp',
    origin: 'Mirror of corp-releases, central, in your ~/.m2/settings.xml',
    queried: true,
  },
  {
    credential:
      'Its password is encrypted, which this view never decrypts. Put the password in an environment variable and write <password>${env.NAME}</password>; Maven reads that too.',
    file: 'user',
    key: 'repository:0',
    kind: 'repository',
    location: 'ci.example.test',
    name: 'ci-only',
    origin: 'Repository of settings profile ci, in your ~/.m2/settings.xml',
    queried: false,
    reason:
      'Its profile is turned on by a condition this view does not decide, so it is not asked.',
  },
  {
    key: 'pom-repositories',
    kind: 'pomRepositories',
    location: 'Never asked',
    name: 'Repositories in pom.xml files',
    origin: 'Declared by 1 POM of this workspace',
    queried: false,
    reason:
      'A repository a POM declares is never asked, and no credential from your settings is ever sent to one, whatever its id. Maven would send a server’s credential to any repository with that id.',
  },
];

const base = {
  includePrerelease: false,
  lookupInProgress: false,
  lookupPlace: 'corp (nexus.example.test)',
  packages: [
    GUAVA,
    COMMONS,
    JACKSON,
    SLF4J,
    LOG4J,
    NETTY,
    NETTY_FLAVOURS,
    INTERNAL,
    MISSING,
    JUNIT,
  ],
  projects: [APP, LIB, ROOT, BROKEN],
  sources: SOURCES,
  status: 'ready',
  trusted: true,
  warnings: [],
};

const states = {
  failed: {
    ...base,
    packages: [],
    status: 'error',
    warnings: ['The POMs could not be read. See the output channel for details.'],
  },
  checking: { ...base, lookupInProgress: true },
  loading: { ...base, status: 'loading' },
  normal: base,
  operating: { ...base, operation: 'Updating com.google.guava:guava' },
  prerelease: { ...base, includePrerelease: true },
  untrusted: { ...base, trusted: false },
  warned: {
    ...base,
    warnings: ['More than 1000 pom.xml files were found; only the first 1000 are read.'],
  },
};

const tab = (name) => ({ click: `[data-key="tab:${name}"]` });

const details = (id, requestId) => ({
  details: {
    artifactId: id.split(':')[1],
    groupId: id.split(':')[0],
    id,
    latest: '33.8.0-jre',
    release: '33.8.0-jre',
    total: 187,
    versions: [
      { prerelease: false, version: '33.8.0-jre' },
      { prerelease: false, version: '33.8.0-android' },
      { prerelease: true, version: '33.9.0-rc1-jre' },
      { prerelease: false, version: '33.7.2-jre' },
    ],
  },
  requestId,
  type: 'packageDetails',
});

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
      return message.id === 'org.example.ws:internal'
        ? [
            {
              error: 'It is a project of this workspace, so its name is not sent to Maven Central.',
              requestId: message.requestId,
              type: 'packageDetails',
            },
          ]
        : [details(message.id, message.requestId)];
    case 'search':
      return [
        {
          append: false,
          errors: [],
          hasMore: false,
          requestId: message.requestId,
          results: [
            {
              artifactId: 'guava',
              groupId: 'com.google.guava',
              id: 'com.google.guava:guava',
              installedProjects: [APP.name, LIB.name],
              installedVersions: ['33.2.1-jre', '32.1.3-jre'],
              latest: '33.8.0-jre',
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
  // At the audit's 300px, some tabs are behind More, which carries their counts.
  { click: '[data-key="tab-more"]' },
  { probe: 'Installed, More open' },
  { click: '[data-key="tab-more"]' },
  tab('browse'),
  { text: 'com.google.guava:guava', type: '.search input' },
  { probe: 'Browse' },
  { wait: 600 },
  { click: '[data-key="browse:com.google.guava:guava"]' },
  { probe: 'Details, on Maven Central' },
  { click: '[data-key="details-back"]' },
  { text: '', type: '.search input' },
  { text: 'guava', type: '.search input' },
  { probe: 'Browse, not coordinates' },
  { text: '', type: '.search input' },
  tab('installed'),
  { click: '[data-key="installed:com.google.guava:guava"]' },
  { probe: 'Details, two projects, an update' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:org.junit.jupiter:junit-jupiter"]' },
  { probe: 'Details, a version not worked out' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:org.slf4j:slf4j-api"]' },
  { probe: 'Details, inherited and managed remotely' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="installed:org.example.ws:internal"]' },
  { probe: 'Details, not asked about' },
  { click: '[data-key="details-back"]' },
  tab('vulnerable'),
  { probe: 'Vulnerable' },
  { click: '[data-key="vulnerable:org.apache.logging.log4j:log4j-core"]' },
  { probe: 'Details, advisories closed' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, advisories open' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="vulnerable:org.apache.commons:commons-lang3"]' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, a moderate advisory' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="vulnerable:com.fasterxml.jackson.core:jackson-databind"]' },
  { click: '[data-key="advisories"]' },
  { probe: 'Details, a high advisory' },
  { click: '[data-key="details-back"]' },
  { click: '[data-key="vulnerable:com.fasterxml.jackson.core:jackson-databind"]' },
  { probe: 'Details, a version a BOM sets' },
  { click: '[data-key="details-back"]' },
  tab('updates'),
  { probe: 'Updates' },
  { state: 'operating' },
  { probe: 'Updates, a change running' },
  { state: 'untrusted' },
  { probe: 'Updates, untrusted' },
  { state: 'normal' },
  { click: '[data-key="tab-more"]' },
  tab('consolidate'),
  { probe: 'Consolidate' },
  { state: 'operating' },
  { probe: 'Consolidate, a change running' },
  { state: 'normal' },
  tab('updates'),
  { state: 'prerelease' },
  { probe: 'Updates, pre-releases included' },
  { state: 'normal' },
  { state: 'checking' },
  { probe: 'Updates, still checking' },
  { state: 'normal' },
  { click: '[data-key="tab-more"]' },
  tab('sources'),
  { probe: 'Sources' },
  { click: '[data-key="source-files-note"]' },
  { probe: 'Sources, the file warning open' },
  { state: 'untrusted' },
  { probe: 'Sources, untrusted' },
  { state: 'normal' },
  { click: '[data-key="tab-more"]' },
  tab('updates'),
  { state: 'warned' },
  { probe: 'More POMs than are read' },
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

// Rules of the shared stylesheet that no state of this view can draw. Filled from a run of the
// audit; each reason says why this view has no such element.
exports.notDrawn = {
  '.status-mark.deprecated':
    'Nothing in this version says whether an artifact is deprecated: Maven Central’s metadata has no such field.',
  '.source-status':
    'A repository has no on/off state: the user’s settings are read here, never switched.',
  '.source.disabled .source-status':
    'A repository has no on/off state: the user’s settings are read here, never switched.',
  '.source-form input[type="text"]':
    'Sources is read-only: the user’s settings say where to ask, and the view adds nothing to them.',
  '.verified-mark':
    'Maven Central does not say whether an owner is verified, and nothing is asked of it for a row.',
};
