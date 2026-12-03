import assert from 'node:assert/strict';

import type { PackageVersionMetadata } from '../extension/feeds/packageFeed';
import type { AggregatedVersion } from '../extension/feeds/packageFeedService';
import type { PackageLookup } from '../extension/packages/installedPackages';
import { buildInstalledPackages, findUpdate } from '../extension/packages/installedPackages';
import { parseVersion } from '../extension/packages/nugetVersion';
import { buildPackageDetails } from '../extension/packages/packageDetails';
import type { PackageReference, ProjectSummary } from '../shared/model';

function version(
  text: string,
  options: { listed?: boolean; metadata?: Partial<PackageVersionMetadata>; feedName?: string } = {},
): AggregatedVersion {
  const parsed = parseVersion(text);
  assert.ok(parsed);
  return {
    feedKey: 'https://api.nuget.org/v3/index.json',
    feedName: options.feedName ?? 'nuget.org',
    listed: options.listed ?? true,
    metadata: {
      dependencyGroups: [],
      id: 'Serilog',
      requireLicenseAcceptance: false,
      tags: [],
      version: text,
      vulnerabilities: [],
      ...options.metadata,
    },
    parsed,
    reportsAdvisories: true,
    version: text,
  };
}

function project(name: string, ...packages: PackageReference[]): ProjectSummary {
  return { name, packages, relativePath: `${name}/${name}.csproj`, uri: `file:///${name}.csproj` };
}

function reference(
  id: string,
  requested: string | undefined,
  extra: Partial<PackageReference> = {},
): PackageReference {
  return {
    id,
    versionOrigin: requested ? 'project' : 'unspecified',
    ...(requested ? { version: requested } : {}),
    ...extra,
  };
}

const SERILOG_VERSIONS: readonly AggregatedVersion[] = [
  version('5.0.0-beta.1'),
  version('4.3.0', { listed: false }),
  version('4.2.0', {
    metadata: {
      description: 'Structured logging',
      iconSource: { key: 'icon-key', load: () => Promise.resolve(undefined) },
    },
  }),
  version('3.1.1', {
    metadata: {
      deprecation: { reasons: ['Legacy'] },
      vulnerabilities: [
        { advisoryUrl: 'https://github.com/advisories/GHSA-1', severity: 'moderate' },
        { severity: 'high' },
      ],
    },
  }),
];

describe('findUpdate', () => {
  it('offers the newest listed version above the requested baseline', () => {
    assert.equal(findUpdate('3.1.1', SERILOG_VERSIONS, false), '4.2.0');
    assert.equal(findUpdate('3.1.1', SERILOG_VERSIONS, true), '5.0.0-beta.1');
    assert.equal(findUpdate('[3.1.1, 4.0.0)', SERILOG_VERSIONS, false), '4.2.0');
    assert.equal(findUpdate('4.2.0', SERILOG_VERSIONS, false), undefined);
  });

  it('never offers an update for floating, exclusive or unresolved requests', () => {
    assert.equal(findUpdate('3.*', SERILOG_VERSIONS, false), undefined);
    assert.equal(findUpdate('(3.0,)', SERILOG_VERSIONS, false), undefined);
    assert.equal(findUpdate('$(SerilogVersion)', SERILOG_VERSIONS, false), undefined);
    assert.equal(findUpdate(undefined, SERILOG_VERSIONS, false), undefined);
  });

  it('does not suggest a stable version older than an installed prerelease', () => {
    assert.equal(findUpdate('5.0.0-beta.1', SERILOG_VERSIONS, false), undefined);
  });
});

describe('buildInstalledPackages', () => {
  const lookups = new Map<string, PackageLookup>([
    ['serilog', { status: 'found', versions: SERILOG_VERSIONS }],
    ['missing.package', { message: 'Not found on any source.', status: 'notFound', versions: [] }],
  ]);

  it('groups references by package with update, consolidation and advisory state', () => {
    const [missing, serilog] = buildInstalledPackages(
      [
        project('App', reference('Serilog', '3.1.1'), reference('Missing.Package', '1.0.0')),
        project('Worker', reference('serilog', '4.2.0')),
      ],
      lookups,
      false,
    );

    assert.deepEqual(missing, {
      consolidationNeeded: false,
      consolidationVersion: '1.0.0',
      deprecated: false,
      id: 'Missing.Package',
      installs: [
        {
          projectName: 'App',
          projectUri: 'file:///App.csproj',
          reference: reference('Missing.Package', '1.0.0'),
          vulnerabilities: [],
        },
      ],
      lookup: 'notFound',
      lookupMessage: 'Not found on any source.',
      versions: ['1.0.0'],
    });

    assert.ok(serilog);
    assert.equal(serilog.id, 'Serilog');
    assert.equal(serilog.consolidationNeeded, true);
    assert.equal(serilog.deprecated, true);
    assert.equal(serilog.highestSeverity, 'high');
    assert.equal(serilog.latestVersion, '4.2.0');
    assert.equal(serilog.updateVersion, '4.2.0');
    assert.equal(serilog.description, 'Structured logging');
    assert.equal(serilog.iconKey, 'icon-key');
    assert.deepEqual(serilog.versions, ['3.1.1', '4.2.0']);
    assert.deepEqual(
      serilog.installs.map((install) => [
        install.projectName,
        install.updateVersion,
        install.vulnerabilities.length,
      ]),
      [
        ['App', '4.2.0', 2],
        ['Worker', undefined, 0],
      ],
    );
  });

  it('treats equivalent version spellings as consolidated', () => {
    const [serilog] = buildInstalledPackages(
      [
        project('App', reference('Serilog', '4.2')),
        project('Worker', reference('Serilog', '4.2.0.0')),
      ],
      lookups,
      false,
    );

    assert.equal(serilog?.consolidationNeeded, false);
  });

  it('targets the highest exact installed version when consolidating', () => {
    const [serilog] = buildInstalledPackages(
      [
        project('App', reference('Serilog', '3.1.1')),
        project('Worker', reference('Serilog', '4.2.0')),
        project('Tests', reference('Serilog', '[5.0.0, 6.0.0)')),
        project('Tools', reference('Serilog', '$(SerilogVersion)')),
      ],
      lookups,
      false,
    );

    assert.equal(serilog?.consolidationNeeded, true);
    assert.equal(serilog?.consolidationVersion, '4.2.0');
  });

  it('marks packages as pending until their feed lookup completes', () => {
    const [pending] = buildInstalledPackages(
      [project('App', reference('Dapper', '2.1.35'))],
      new Map(),
      false,
    );

    assert.equal(pending?.lookup, 'pending');
    assert.equal(pending?.updateVersion, undefined);
  });

  it('names the feed that supplies a version it cannot check for vulnerabilities', () => {
    const local = { ...version('2.0.0', { feedName: 'Local' }), reportsAdvisories: false };
    const [unchecked, checked] = buildInstalledPackages(
      [project('App', reference('Internal.Lib', '2.0.0'), reference('Serilog', '4.2.0'))],
      new Map<string, PackageLookup>([
        ['internal.lib', { status: 'found', versions: [local] }],
        ['serilog', { status: 'found', versions: SERILOG_VERSIONS }],
      ]),
      false,
    );

    assert.equal(unchecked?.advisoriesUnavailableFrom, 'Local');
    assert.equal(unchecked?.installs[0]?.advisoriesUnavailableFrom, 'Local');
    assert.equal(checked?.advisoriesUnavailableFrom, undefined);
  });

  it('does not call a version unchecked when no feed supplies it', () => {
    const [missing] = buildInstalledPackages(
      [project('App', reference('Serilog', '9.9.9'))],
      new Map([['serilog', { status: 'found', versions: SERILOG_VERSIONS }]]),
      false,
    );

    assert.equal(missing?.advisoriesUnavailableFrom, undefined);
  });

  it('prefers feed owners to declared authors, and verifies only owners', () => {
    const versions = [version('4.2.0', { metadata: { authors: 'Serilog Contributors' } })];
    const build = (lookup: PackageLookup) =>
      buildInstalledPackages(
        [project('App', reference('Serilog', '4.2.0'))],
        new Map([['serilog', lookup]]),
        false,
      )[0]?.publisher;

    assert.deepEqual(
      build({
        ownership: { feedName: 'nuget.org', owners: 'serilog', verified: true },
        status: 'found',
        versions,
      }),
      { name: 'serilog', ownersFrom: 'nuget.org', verified: true },
    );
    assert.deepEqual(build({ status: 'found', versions }), {
      name: 'Serilog Contributors',
      verified: false,
    });
  });
});

describe('buildPackageDetails', () => {
  it('selects the latest listed version allowed by the prerelease setting', () => {
    const details = buildPackageDetails(
      { id: 'serilog', includePrerelease: false, totalDownloads: 12 },
      { errors: [], found: true, versions: SERILOG_VERSIONS },
    );

    assert.equal(details.id, 'Serilog');
    assert.equal(details.selected?.version, '4.2.0');
    assert.equal(details.selected?.totalDownloads, 12);
    assert.deepEqual(
      details.versions.map((entry) => [
        entry.version,
        entry.prerelease,
        entry.deprecated,
        entry.vulnerable,
      ]),
      [
        ['5.0.0-beta.1', true, false, false],
        ['4.2.0', false, false, false],
        ['3.1.1', false, true, true],
      ],
    );
  });

  it('describes a requested version with formatted dependencies and license', () => {
    const details = buildPackageDetails(
      { id: 'Serilog', includePrerelease: true, version: '3.1.1' },
      {
        errors: [],
        found: true,
        versions: [
          version('3.1.1', {
            metadata: {
              authors: 'Serilog Contributors',
              dependencyGroups: [
                {
                  dependencies: [{ id: 'System.Memory', range: '[4.5.5, )' }, { id: 'Any' }],
                  targetFramework: 'net8.0',
                },
              ],
              licenseExpression: 'Apache-2.0',
              requireLicenseAcceptance: true,
              title: 'Serilog',
            },
          }),
        ],
      },
    );

    assert.deepEqual(details.selected, {
      authors: 'Serilog Contributors',
      dependencyGroups: [
        {
          dependencies: [
            { id: 'System.Memory', range: '>= 4.5.5' },
            { id: 'Any', range: 'any version' },
          ],
          targetFramework: 'net8.0',
        },
      ],
      feedName: 'nuget.org',
      license: { expression: 'Apache-2.0' },
      publisher: { name: 'Serilog Contributors', verified: false },
      reportsAdvisories: true,
      requireLicenseAcceptance: true,
      tags: [],
      version: '3.1.1',
      vulnerabilities: [],
    });
  });

  it('names the feed owners of the selected version rather than its declared authors', () => {
    const details = buildPackageDetails(
      { id: 'Serilog', includePrerelease: false },
      {
        errors: [],
        found: true,
        versions: [version('4.2.0', { metadata: { authors: 'Serilog Contributors' } })],
      },
      { feedName: 'nuget.org', owners: 'serilog', verified: true },
    );

    assert.deepEqual(details.selected?.publisher, {
      name: 'serilog',
      ownersFrom: 'nuget.org',
      verified: true,
    });
  });
});
