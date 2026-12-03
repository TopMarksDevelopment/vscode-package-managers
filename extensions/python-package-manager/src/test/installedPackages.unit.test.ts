import assert from 'node:assert/strict';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import type { PackageLookup } from '../extension/installedPackages';
import { buildInstalledPackages } from '../extension/installedPackages';
import { describePackage, latestVersion } from '../extension/packageDetails';
import { discoverProjects } from '../extension/projects';
import type { IndexVersion } from '../extension/pypi';
import { NO_USER_CONFIGURATION } from '../extension/userConfig';
import { fixtureWorkspace, memoryFiles } from './support/files';

const VERSIONS: readonly IndexVersion[] = [
  { version: '2.1.0rc1', wheel: true, yanked: false },
  { version: '2.0.0', wheel: true, yanked: false },
  { requiresPython: '>=3.8', version: '1.2.0', wheel: true, yanked: true, yankedReason: 'broken' },
  { published: '2021-03-04T10:00:00Z', version: '1.1.0', wheel: false, yanked: false },
];
const FOUND: PackageLookup = {
  description: 'A package',
  status: 'found',
  truncated: false,
  versions: VERSIONS,
};

describe('the Installed list', () => {
  it('groups every declaration of the fixture workspace by normalised name', async () => {
    const { projects } = await discoverProjects(fixtureWorkspace(), {
      trusted: true,
      user: NO_USER_CONFIGURATION,
    });
    const packages = buildInstalledPackages(projects, new Map());

    assert.deepEqual(
      packages.map((entry) => `${entry.id} (${entry.name}) ${String(entry.installs.length)}`),
      [
        'alpha (alpha) 9',
        'beta-pkg (beta-pkg) 4',
        'core (core) 1',
        'delta (delta) 7',
        'forked (forked) 4',
        'local-lib (local-lib) 1',
        'vendored (vendored) 1',
        'wheelfile (wheelfile) 1',
      ],
    );
    assert.deepEqual(
      [
        ...new Set(
          packages.find((entry) => entry.id === 'beta-pkg')?.installs.map((i) => i.baseline),
        ),
      ],
      ['0.1.0', undefined],
    );
  });

  it('is skipped, with the reason, when every declaration that could be asked cannot be', async () => {
    const { projects } = await discoverProjects(fixtureWorkspace(), {
      trusted: false,
      user: NO_USER_CONFIGURATION,
    });
    const packages = buildInstalledPackages(projects, new Map());
    const of = (id: string): (typeof packages)[number] | undefined =>
      packages.find((entry) => entry.id === id);

    // Every declaration of it that could be asked is in a project that names the scratch index,
    // which is a workspace file's to name and so is not read here.
    assert.equal(of('forked')?.lookup, 'skipped');
    assert.match(of('forked')?.lookupMessage ?? '', /until the workspace is trusted/u);
    // Local only: nothing to ask, and nothing to say about a lookup.
    assert.equal(of('vendored')?.lookup, 'notAsked');
    assert.equal(of('vendored')?.lookupMessage, undefined);
    // alpha is also in a requirements file with no index of its own, which PyPI may be asked about.
    assert.equal(of('alpha')?.lookup, 'notAsked');
  });

  it('says what a lookup found, and marks a yanked baseline with the index’s reason', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'a/requirements.txt': 'Sample_Pkg==1.2.0\n',
        'b/requirements.txt': 'sample-pkg==1.1.0\n',
        'c/requirements.txt': 'sample.pkg>=1\n',
      }),
      { trusted: true, user: NO_USER_CONFIGURATION },
    );
    const [entry] = buildInstalledPackages(projects, new Map([['sample-pkg', FOUND]]));

    assert.equal(entry?.id, 'sample-pkg');
    assert.equal(entry?.name, 'Sample_Pkg');
    assert.equal(entry?.lookup, 'found');
    assert.equal(entry?.description, 'A package');
    assert.deepEqual(
      entry?.installs.map((install) => [install.projectName, install.baseline, install.yanked]),
      [
        ['a/requirements.txt', '1.2.0', true],
        ['b/requirements.txt', '1.1.0', false],
        ['c/requirements.txt', undefined, false],
      ],
    );
    assert.equal(
      entry?.yanked,
      'Yanked: 1.2.0 in a/requirements.txt (broken). The index has withdrawn this version; a lock or a pin still installs it, but the project should move.',
    );
  });

  it('says a package is not on PyPI, failed, or is still being asked about, and never more', async () => {
    const { projects } = await discoverProjects(memoryFiles({ 'requirements.txt': 'thing==1\n' }), {
      trusted: true,
      user: NO_USER_CONFIGURATION,
    });
    const of = (lookup: PackageLookup): unknown => {
      const [entry] = buildInstalledPackages(projects, new Map([['thing', lookup]]));

      return [entry?.lookup, entry?.lookupMessage];
    };

    assert.deepEqual(of({ status: 'notFound' }), ['notFound', 'thing was not found on PyPI.']);
    assert.deepEqual(of({ message: 'pypi.org answered 503 for thing.', status: 'failed' }), [
      'failed',
      'pypi.org answered 503 for thing.',
    ]);
    assert.deepEqual(of({ status: 'pending' }), ['pending', undefined]);
  });

  it('groups a name that is a property of every object like any other', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({ 'requirements.txt': 'constructor==1\ntoString==2\nvalueOf==3\n' }),
      { trusted: true, user: NO_USER_CONFIGURATION },
    );

    assert.deepEqual(
      buildInstalledPackages(projects, new Map()).map((entry) => entry.id),
      ['constructor', 'tostring', 'valueof'],
    );
  });
});

describe('what the checks add to the Installed list', () => {
  const projects = async (files: Readonly<Record<string, string>>, trusted = true) =>
    (await discoverProjects(memoryFiles(files), { trusted, user: NO_USER_CONFIGURATION })).projects;
  const lookups = new Map<string, PackageLookup>([['sample-pkg', FOUND]]);

  it('offers an update by the project’s own rules: its requirement, its Python and its tool', async () => {
    const [entry] = buildInstalledPackages(
      await projects({
        'pin/requirements.txt': 'sample-pkg==1.1.0\n',
        'poetry/poetry.lock':
          '[[package]]\nname = "sample-pkg"\nversion = "1.1.0"\n[metadata]\nlock-version = "2.1"\n',
        'poetry/pyproject.toml':
          '[tool.poetry]\nname = "p"\n[tool.poetry.dependencies]\npython = "^3.9"\nsample-pkg = "^1.0"\n',
        'uv/pyproject.toml':
          '[project]\nname = "u"\nrequires-python = ">=3.9"\ndependencies = ["sample-pkg>=1"]\n',
        'uv/uv.lock':
          'version = 1\n[[package]]\nname = "u"\nversion = "0"\nsource = { virtual = "." }\ndependencies = [{ name = "sample-pkg" }]\n' +
          '[[package]]\nname = "sample-pkg"\nversion = "1.1.0"\nsource = { registry = "https://pypi.org/simple" }\n',
      }),
      lookups,
    );

    assert.deepEqual(
      entry?.installs.map((install) => [
        install.projectName,
        install.updateVersion,
        install.updateRoute,
        install.lockUpdateVersion,
      ]),
      [
        ['p', '2.0.0', 'outside', undefined],
        ['u', '2.0.0', 'lock', undefined],
        ['pin/requirements.txt', '2.0.0', 'pin', undefined],
      ],
    );
    assert.equal(entry?.updateVersion, '2.0.0');
    assert.match(entry?.installs[0]?.updateNote ?? '', /2\.0\.0 is outside \^1\.0/u);
  });

  it('offers a pre-release only when asked for', async () => {
    const files = { 'requirements.txt': 'sample-pkg==2.0.0\n' };

    assert.equal(
      buildInstalledPackages(await projects(files), lookups)[0]?.installs[0]?.updateVersion,
      undefined,
    );
    assert.equal(
      buildInstalledPackages(await projects(files), lookups, { includePrerelease: true })[0]
        ?.installs[0]?.updateVersion,
      '2.1.0rc1',
    );
  });

  it('says why nothing could be compared, and never reads that as up to date', async () => {
    const list = await projects({
      'requirements.txt': 'ranged>=1\nfailed==1\nmissing==1\n./local\n',
    });
    const built = buildInstalledPackages(
      list,
      new Map<string, PackageLookup>([
        ['failed', { message: 'pypi.org answered 503 for failed.', status: 'failed' }],
        ['missing', { status: 'notFound' }],
      ]),
    );
    const gap = (id: string): string | undefined =>
      built.find((entry) => entry.id === id)?.installs[0]?.updateGap;

    assert.equal(gap('ranged'), 'No version is locked or pinned, so there is nothing to compare.');
    assert.equal(gap('failed'), 'pypi.org answered 503 for failed.');
    assert.equal(gap('missing'), 'missing was not found on PyPI.');
  });

  it('says the index listed more than was read, beside an update found in what was', async () => {
    const [entry] = buildInstalledPackages(
      await projects({ 'requirements.txt': 'sample-pkg==1.1.0\n' }),
      new Map([['sample-pkg', { ...FOUND, truncated: true }]]),
    );

    assert.match(entry?.installs[0]?.updateNote ?? '', /lists more files than are read/u);
  });

  it('reports what OSV found for the version in use, with the worst severity on the package', async () => {
    const audits = new Map<string, AuditResult>([
      [
        'sample-pkg@1.1.0',
        {
          findings: [
            {
              aliases: ['PYSEC-2099-1'],
              cve: 'CVE-2099-0001',
              id: 'GHSA-aaaa-bbbb-cccc',
              severity: 'high',
              title: 'Reads a file',
              url: 'https://example.test/a',
            },
            { aliases: [], id: 'PYSEC-2099-2', severity: 'low', title: 'Minor' },
          ],
          status: 'checked',
          unreadable: [],
        },
      ],
    ]);
    const [entry] = buildInstalledPackages(
      await projects({
        'a/requirements.txt': 'sample-pkg==1.1.0\n',
        'b/requirements.txt': 'sample-pkg==2.0.0\n',
      }),
      lookups,
      { audits },
    );

    assert.equal(entry?.highestSeverity, 'high');
    assert.deepEqual(entry?.installs[0]?.vulnerabilities, [
      {
        advisoryUrl: 'https://example.test/a',
        aliases: ['PYSEC-2099-1'],
        cve: 'CVE-2099-0001',
        id: 'GHSA-aaaa-bbbb-cccc',
        severity: 'high',
        title: 'Reads a file',
      },
      { aliases: [], id: 'PYSEC-2099-2', severity: 'low', title: 'Minor' },
    ]);
    assert.deepEqual(entry?.installs[1]?.vulnerabilities, []);
    assert.equal(entry?.installs[1]?.vulnerabilityGap, undefined);
  });

  it('names what could not be checked for vulnerabilities, each with its reason', async () => {
    const list = await projects({
      'corp/pyproject.toml':
        '[project]\nname = "corp"\ndependencies = ["private-thing==1"]\n[[tool.uv.index]]\nurl = "https://corp.example.test/simple"\n',
      'requirements.txt':
        'ranged>=1\nfailed==1\nincomplete==1\nunclear==1\nd @ https://example.test/d.whl\n',
    });
    const built = buildInstalledPackages(list, new Map(), {
      audits: new Map<string, AuditResult>([
        ['failed@1', { message: 'api.osv.dev answered 500.', status: 'failed' }],
        ['incomplete@1', { status: 'incomplete' }],
        ['unclear@1', { findings: [], status: 'checked', unreadable: ['PYSEC-2099-2'] }],
      ]),
    });
    const gap = (id: string): string | undefined =>
      built.find((entry) => entry.id === id)?.installs[0]?.vulnerabilityGap;

    assert.match(gap('private-thing') ?? '', /another index than PyPI alone/u);
    assert.match(gap('ranged') ?? '', /No version is locked or pinned/u);
    assert.match(
      gap('failed') ?? '',
      /Advisories could not be fetched: api\.osv\.dev answered 500\./u,
    );
    assert.match(gap('incomplete') ?? '', /not fully checked/u);
    assert.match(gap('unclear') ?? '', /Could not read the affected versions of PYSEC-2099-2/u);
    assert.match(gap('d') ?? '', /does not come from an index/u);
  });

  it('says of an untrusted workspace that nothing is sent to the advisory database', async () => {
    const [entry] = buildInstalledPackages(
      await projects({ 'requirements.txt': 'sample-pkg==1.1.0\n' }, false),
      lookups,
      { trusted: false },
    );

    assert.equal(
      entry?.installs[0]?.vulnerabilityGap,
      'The workspace is not trusted, so no package is sent to the advisory database.',
    );
    // An update is still offered: PyPI may be asked for a project that names no index.
    assert.equal(entry?.installs[0]?.updateVersion, '2.0.0');
  });
});

describe('a package’s details', () => {
  it('opens on the version asked for, else the newest release that is not yanked', () => {
    const chosen = describePackage('sample', 'Sample', VERSIONS, undefined, '1.2.0');

    assert.deepEqual(chosen.selected, {
      requiresPython: '>=3.8',
      version: '1.2.0',
      wheel: true,
      yanked: true,
      yankedReason: 'broken',
    });
    assert.equal(
      describePackage('sample', 'Sample', VERSIONS, undefined).selected?.version,
      '2.0.0',
    );
    assert.equal(
      describePackage('sample', 'Sample', VERSIONS, undefined, undefined, true).selected?.version,
      '2.1.0rc1',
    );
    assert.equal(
      describePackage('sample', 'Sample', VERSIONS, undefined, '9.9.9').selected?.version,
      '2.0.0',
    );
  });

  it('lists every version with what is true of it, and PyPI’s words when it has them', () => {
    const details = describePackage('sample', 'Sample', VERSIONS, {
      license: 'MIT',
      links: [{ label: 'Source', url: 'https://code.example.test/s' }],
      summary: 'A sample',
    });

    assert.deepEqual(details.versions, [
      { prerelease: true, version: '2.1.0rc1', yanked: false },
      { prerelease: false, version: '2.0.0', yanked: false },
      { prerelease: false, version: '1.2.0', yanked: true },
      { prerelease: false, version: '1.1.0', yanked: false },
    ]);
    assert.equal(details.description, 'A sample');
    assert.equal(details.license, 'MIT');
    assert.equal(details.name, 'Sample');
    assert.deepEqual(details.links, [{ label: 'Source', url: 'https://code.example.test/s' }]);
  });

  it('has no selected version, and no latest, for an index that lists none', () => {
    assert.equal(describePackage('sample', 'Sample', [], undefined).selected, undefined);
    assert.equal(latestVersion([]), undefined);
  });

  it('names the newest release as latest, a pre-release only when there is nothing else', () => {
    assert.equal(latestVersion(VERSIONS), '2.0.0');
    assert.equal(latestVersion([{ version: '1.0rc1', wheel: true, yanked: false }]), '1.0rc1');
    assert.equal(
      latestVersion([
        { version: '2.0', wheel: true, yanked: true },
        { version: '1.0', wheel: true, yanked: false },
      ]),
      '1.0',
    );
  });
});
