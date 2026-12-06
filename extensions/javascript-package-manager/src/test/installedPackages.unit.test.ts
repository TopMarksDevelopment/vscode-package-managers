import assert from 'node:assert/strict';

import type { PackageLookup } from '../extension/installedPackages';
import { buildInstalledPackages, NO_INSTALLED_VERSION } from '../extension/installedPackages';
import type { DependencyReference, ProjectSummary } from '../shared/model';

function project(
  name: string,
  packages: DependencyReference[],
  overrides: Partial<ProjectSummary> = {},
): ProjectSummary {
  return {
    manager: 'npm',
    managerSource: 'lockfile',
    name,
    packages,
    relativePath: `${name}/package.json`,
    uri: `file:///${name}/package.json`,
    ...overrides,
  };
}

const dependency = (
  name: string,
  range: string,
  overrides: Partial<DependencyReference> = {},
): DependencyReference => ({ kind: 'runtime', name, range, ...overrides });

function found(...versions: string[]): PackageLookup {
  return {
    latest: versions.at(-1) as string,
    status: 'found',
    versions: versions.map((version) => ({ deprecated: false, version })),
  };
}

describe('buildInstalledPackages', () => {
  it('groups a dependency across projects and sorts by name', () => {
    const packages = buildInstalledPackages(
      [
        project('web', [dependency('react', '^18.0.0'), dependency('axios', '1.6.0')]),
        project('api', [dependency('axios', '1.6.0')]),
      ],
      new Map(),
      false,
    );

    assert.deepEqual(
      packages.map((entry) => [entry.id, entry.installs.length]),
      [
        ['axios', 2],
        ['react', 1],
      ],
    );
    assert.equal(packages[0]?.lookup, 'pending');
  });

  it('offers the highest newer version from the registry', () => {
    const [axios] = buildInstalledPackages(
      [project('web', [dependency('axios', '^1.6.0', { resolved: '1.6.0' })])],
      new Map([['axios', found('1.6.0', '1.7.2', '1.7.9')]]),
      false,
    );

    assert.equal(axios?.updateVersion, '1.7.9');
    assert.equal(axios?.installs[0]?.updateVersion, '1.7.9');
    assert.equal(axios?.latestVersion, '1.7.9');
  });

  it('guesses nothing from a range that allows more than one version', () => {
    const lookup: PackageLookup = {
      ...found('1.6.0', '1.7.2', '1.7.9'),
      advisories: new Map([['1.6.0', [{ advisoryUrl: 'https://a.test/1', severity: 'high' }]]]),
    };
    const [axios] = buildInstalledPackages(
      [project('web', [dependency('axios', '^1.6.0')])],
      new Map([['axios', lookup]]),
      false,
    );
    const [install] = axios?.installs ?? [];

    assert.equal(install?.baseline, undefined);
    assert.equal(install?.updateVersion, undefined);
    assert.deepEqual(install?.vulnerabilities, []);
    assert.equal(axios?.updateVersion, undefined);
    assert.equal(axios?.highestSeverity, undefined);
    assert.equal(axios?.vulnerabilityCheckGap, NO_INSTALLED_VERSION);
  });

  it('takes a range that names one version as that version', () => {
    const [axios] = buildInstalledPackages(
      [project('web', [dependency('axios', '1.6.0')])],
      new Map([['axios', found('1.6.0', '1.7.2')]]),
      false,
    );

    assert.equal(axios?.installs[0]?.baseline, '1.6.0');
    assert.equal(axios?.installs[0]?.baselineSource, 'range');
    assert.equal(axios?.updateVersion, '1.7.2');
    assert.equal(axios?.vulnerabilityCheckGap, undefined);
  });

  it('says a package whose range is not a version at all is not checked for that reason', () => {
    const [shared] = buildInstalledPackages(
      [project('web', [dependency('shared', 'workspace:*')])],
      new Map(),
      false,
    );

    assert.match(shared?.vulnerabilityCheckGap ?? '', /not a registry version/u);
  });

  it('still lines projects up by the lowest version each range declares, for Consolidate', () => {
    const [axios] = buildInstalledPackages(
      [
        project('web', [dependency('axios', '^1.6.0')]),
        project('api', [dependency('axios', '^1.7.0')]),
      ],
      new Map([['axios', found('1.6.0', '1.7.0')]]),
      false,
    );

    assert.deepEqual(
      axios?.installs.map((install) => [install.baseline, install.declaredVersion]),
      [
        [undefined, '1.6.0'],
        [undefined, '1.7.0'],
      ],
    );
    assert.equal(axios?.consolidationNeeded, true);
    assert.equal(axios?.consolidationVersion, '1.7.0');
  });

  it('compares the lockfile version rather than the range floor', () => {
    const [axios] = buildInstalledPackages(
      [project('web', [dependency('axios', '^1.6.0', { resolved: '1.7.9' })])],
      new Map([['axios', found('1.6.0', '1.7.9')]]),
      false,
    );

    assert.equal(axios?.updateVersion, undefined);
    assert.equal(axios?.installs[0]?.baselineSource, 'lockfile');
  });

  it('blocks updates for specifiers the registry cannot answer for', () => {
    const [shared] = buildInstalledPackages(
      [project('web', [dependency('shared', 'workspace:*')])],
      new Map([['shared', found('1.0.0', '2.0.0')]]),
      false,
    );

    assert.equal(shared?.updateVersion, undefined);
    assert.match(shared?.installs[0]?.updateBlockedReason ?? '', /not a registry version range/u);
  });

  it('keeps peer dependencies and blocked projects read-only', () => {
    const [react] = buildInstalledPackages(
      [
        project('lib', [dependency('react', '>=17', { kind: 'peer' })]),
        project('mixed-app', [dependency('react', '^17.0.0')], {
          writeBlockedReason:
            'Lockfiles for bun and npm are present, so the package manager is ambiguous.',
        }),
      ],
      new Map([['react', found('17.0.0', '18.2.0')]]),
      false,
    );

    assert.equal(react?.updateVersion, undefined);
    assert.match(react?.installs[0]?.removeBlockedReason ?? '', /Peer dependencies/u);
    assert.match(react?.installs[1]?.updateBlockedReason ?? '', /ambiguous/u);
  });

  it('reports advisories for the baseline version with the highest severity', () => {
    const lookup: PackageLookup = {
      ...found('4.17.15', '4.17.21'),
      advisories: new Map([
        [
          '4.17.15',
          [
            { advisoryUrl: 'https://a.test/1', severity: 'moderate' },
            { advisoryUrl: 'https://a.test/2', severity: 'high' },
          ],
        ],
      ]),
    };
    const [lodash] = buildInstalledPackages(
      [project('web', [dependency('lodash', '4.17.15')])],
      new Map([['lodash', lookup]]),
      false,
    );

    assert.equal(lodash?.highestSeverity, 'high');
    assert.equal(lodash?.installs[0]?.vulnerabilities.length, 2);
  });

  it('says so when advisories could not be checked', () => {
    const [lodash] = buildInstalledPackages(
      [project('web', [dependency('lodash', '4.17.15')])],
      new Map([['lodash', { ...found('4.17.15'), auditError: 'The registry answered 503.' }]]),
      false,
    );

    assert.match(lodash?.vulnerabilityCheckGap ?? '', /could not be checked.*503/u);
  });

  it('proposes consolidation on the highest declared version', () => {
    const [axios] = buildInstalledPackages(
      [
        project('web', [dependency('axios', '^1.2.0')]),
        project('api', [dependency('axios', '^1.6.0')]),
      ],
      new Map(),
      false,
    );

    assert.equal(axios?.consolidationNeeded, true);
    assert.equal(axios?.consolidationVersion, '1.6.0');
  });

  it('does not propose consolidation when ranges differ only in style', () => {
    const [axios] = buildInstalledPackages(
      [
        project('web', [dependency('axios', '^1.6.0')]),
        project('api', [dependency('axios', '~1.6.0')]),
      ],
      new Map(),
      false,
    );

    assert.equal(axios?.consolidationNeeded, false);
  });
});

describe('@types/vscode and engines.vscode', () => {
  const registry = found('1.110.0', '1.116.0', '1.116.1', '1.117.0', '1.120.0');
  const types = (resolved = '1.110.0'): DependencyReference =>
    dependency('@types/vscode', '^1.110.0', { kind: 'development', resolved });

  function build(projects: ProjectSummary[], lookup = registry) {
    return buildInstalledPackages(projects, new Map([['@types/vscode', lookup]]), false);
  }

  it('offers the newest version the engine allows, and says why the latest is not offered', () => {
    const [entry] = build([project('ext', [types()], { vscodeEngine: '^1.116.0' })]);
    const install = entry?.installs[0];

    assert.equal(install?.updateVersion, '1.116.1');
    assert.equal(entry?.updateVersion, '1.116.1');
    assert.equal(
      install?.updateCapNote,
      '@types/vscode 1.120.0 needs VS Code 1.120; engines.vscode in ext allows 1.116, so 1.116.1 is offered instead.',
    );
  });

  it('offers no update when every newer version is above the engine, and says so', () => {
    const [entry] = build([project('ext', [types('1.116.1')], { vscodeEngine: '^1.116.0' })]);
    const install = entry?.installs[0];

    assert.equal(install?.updateVersion, undefined);
    assert.equal(entry?.updateVersion, undefined);
    assert.match(
      install?.updateCapNote ?? '',
      /1\.120\.0 needs VS Code 1\.120.*no update is offered/u,
    );
  });

  it('caps each project by its own engine', () => {
    const [entry] = build([
      project('new', [types()], { vscodeEngine: '^1.120.0' }),
      project('old', [types()], { vscodeEngine: '^1.116.0' }),
    ]);

    assert.deepEqual(
      entry?.installs.map((install) => [install.projectName, install.updateVersion]),
      [
        ['new', '1.120.0'],
        ['old', '1.116.1'],
      ],
    );
    assert.equal(entry?.installs[0]?.updateCapNote, undefined);
  });

  it('does not cap a project with no engine', () => {
    const [entry] = build([project('lib', [types()])]);

    assert.equal(entry?.installs[0]?.updateVersion, '1.120.0');
    assert.equal(entry?.installs[0]?.updateCapNote, undefined);
  });

  it('blocks the update, with a reason, when the engine cannot be read', () => {
    const [entry] = build([project('ext', [types()], { vscodeEngine: '*' })]);
    const install = entry?.installs[0];

    assert.equal(install?.updateVersion, undefined);
    assert.match(install?.updateBlockedReason ?? '', /engines\.vscode is not a version range/u);
  });

  it('caps nothing but @types/vscode', () => {
    const [entry] = buildInstalledPackages(
      [
        project('ext', [dependency('typescript', '^5.0.0', { resolved: '5.0.0' })], {
          vscodeEngine: '^1.116.0',
        }),
      ],
      new Map([['typescript', found('5.0.0', '5.9.0')]]),
      false,
    );

    assert.equal(entry?.installs[0]?.updateVersion, '5.9.0');
    assert.equal(entry?.installs[0]?.updateCapNote, undefined);
  });

  it('leaves a project out of Consolidate when its engine is below the target, and says why', () => {
    const [entry] = build([
      project('new', [dependency('@types/vscode', '1.120.0', { kind: 'development' })], {
        vscodeEngine: '^1.120.0',
      }),
      project('old', [dependency('@types/vscode', '1.110.0', { kind: 'development' })], {
        vscodeEngine: '^1.116.0',
      }),
      project('lib', [dependency('@types/vscode', '1.100.0', { kind: 'development' })]),
    ]);

    assert.equal(entry?.consolidationVersion, '1.120.0');
    assert.deepEqual(
      entry?.installs.map((install) => [install.projectName, install.consolidateBlockedReason]),
      [
        ['new', undefined],
        ['old', '@types/vscode 1.120.0 needs VS Code 1.120; engines.vscode in old allows 1.116.'],
        ['lib', undefined],
      ],
    );
  });
});
