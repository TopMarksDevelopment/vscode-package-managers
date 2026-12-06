import assert from 'node:assert/strict';

import type { OperationPlan, PackageOperation } from '../extension/packages/packageOperations';
import { planPackageOperations, verifyPackageEdit } from '../extension/packages/packageOperations';
import { needsConfirmation } from '../extension/packages/updateOperations';
import { MsbuildFileLoader } from '../extension/projects/projectContext';
import type { ProjectSummary } from '../shared/model';
import { MemoryFileSystem } from './support/memoryFileSystem';

const APP = '/repo/src/App/App.csproj';
const LEGACY = '/repo/legacy/Legacy/Legacy.csproj';
const ROOT_PROPS = '/repo/Directory.Packages.props';
const SRC_PROPS = '/repo/src/Directory.Packages.props';

async function plan(
  fileSystem: MemoryFileSystem,
  operations: PackageOperation[],
  knownProjects: ProjectSummary[] = [],
): Promise<OperationPlan> {
  const loader = new MsbuildFileLoader(fileSystem);
  const locations = [...new Set(operations.flatMap((operation) => operation.projectLocations))];
  const contexts = new Map(
    await Promise.all(
      locations.map(
        async (location) => [location, await loader.loadProjectContext(location)] as const,
      ),
    ),
  );
  return planPackageOperations({ contexts, knownProjects, operations });
}

function after(result: OperationPlan, location: string): string | undefined {
  return result.changes.find((change) => change.location === location)?.after;
}

function install(id: string, version: string, ...projectLocations: string[]): PackageOperation {
  return { id, kind: 'install', projectLocations, version };
}

describe('planPackageOperations', () => {
  let fileSystem: MemoryFileSystem;

  beforeEach(async () => {
    fileSystem = await MemoryFileSystem.fromFixture('central-package-management');
  });

  it('adds a versioned reference to a project without central package management', async () => {
    const result = await plan(fileSystem, [install('Dapper', '2.1.35', LEGACY)]);

    assert.deepEqual(
      result.changes.map((change) => change.location),
      [LEGACY],
    );
    assert.equal(
      after(result, LEGACY),
      fileSystem
        .text(LEGACY)
        .replace(
          '    <PackageReference Include="Newtonsoft.Json"',
          '    <PackageReference Include="Dapper" Version="2.1.35" />\n    <PackageReference Include="Newtonsoft.Json"',
        ),
    );
    assert.deepEqual(result.descriptions, ['legacy/Legacy/Legacy.csproj: install Dapper 2.1.35']);
  });

  it('puts the files that must change together in one step, and the rest in their own', async () => {
    const together = await plan(fileSystem, [install('Dapper', '2.1.35', APP)]);
    const apart = await plan(fileSystem, [install('Dapper', '2.1.35', LEGACY, APP)]);

    assert.deepEqual(
      together.steps.map((step) => step.map((change) => change.location)),
      [[APP, SRC_PROPS]],
    );
    assert.deepEqual(
      apart.steps.map((step) => step.map((change) => change.location)),
      [[LEGACY], [APP, SRC_PROPS]],
    );
    assert.deepEqual(
      apart.steps.flat(),
      apart.changes,
      'every changed file is in exactly one step, in the order it was planned',
    );
  });

  it('keeps a second project that shares a central file with the first in the same step', async () => {
    const other = '/repo/src/Other/Other.csproj';
    fileSystem.files.set(other, fileSystem.text(APP));
    const result = await plan(fileSystem, [install('Dapper', '2.1.35', APP, other)]);

    assert.deepEqual(
      result.steps.map((step) => step.map((change) => change.location)),
      [[APP, SRC_PROPS, other]],
    );
  });

  it('has no steps when nothing changes', async () => {
    const result = await plan(fileSystem, [install('Newtonsoft.Json', '12.0.1', LEGACY)]);

    assert.deepEqual(result.steps, []);
  });

  it('updates an existing project version in place', async () => {
    const result = await plan(fileSystem, [install('newtonsoft.json', '13.0.3', LEGACY)]);

    assert.equal(
      after(result, LEGACY),
      fileSystem.text(LEGACY).replace('Version="12.0.1"', 'Version="13.0.3"'),
    );
    assert.deepEqual(result.descriptions, [
      'legacy/Legacy/Legacy.csproj: Newtonsoft.Json 12.0.1 → 13.0.3',
    ]);
  });

  it('installs a centrally managed package as a versionless reference plus a PackageVersion', async () => {
    const result = await plan(fileSystem, [install('Dapper', '2.1.35', APP)]);

    assert.equal(
      after(result, APP),
      fileSystem
        .text(APP)
        .replace(
          '    <PackageReference Include="Humanizer" />',
          '    <PackageReference Include="Dapper" />\n    <PackageReference Include="Humanizer" />',
        ),
    );
    assert.equal(
      after(result, SRC_PROPS),
      fileSystem
        .text(SRC_PROPS)
        .replace(
          '    <PackageVersion Include="Humanizer" Version="2.14.1" />',
          '    <PackageVersion Include="Humanizer" Version="2.14.1" />\n    <PackageVersion Include="Dapper" Version="2.1.35" />',
        ),
    );
    assert.equal(after(result, ROOT_PROPS), undefined);
  });

  it('updates the central file that defines the version and reports other affected projects', async () => {
    const other: ProjectSummary = {
      name: 'Other',
      packages: [
        {
          id: 'Humanizer',
          version: '2.14.1',
          versionFile: { displayPath: 'src/Directory.Packages.props', uri: SRC_PROPS },
          versionOrigin: 'central',
        },
      ],
      relativePath: 'src/Other/Other.csproj',
      uri: '/repo/src/Other/Other.csproj',
    };
    const result = await plan(fileSystem, [install('Humanizer', '3.0.0', APP)], [other]);

    assert.deepEqual(
      result.changes.map((change) => change.location),
      [SRC_PROPS],
    );
    assert.equal(
      after(result, SRC_PROPS),
      fileSystem.text(SRC_PROPS).replace('Version="2.14.1"', 'Version="3.0.0"'),
    );
    assert.deepEqual(result.indirectlyAffectedProjects, ['src/Other/Other.csproj']);
    assert.deepEqual(result.changedProjects, ['/repo/src/Other/Other.csproj']);
  });

  it('counts every project a shared file changes, though only that file is written', async () => {
    const otherUri = '/repo/src/Other/Other.csproj';
    fileSystem.files.set(otherUri, fileSystem.text(APP));
    const readsHumanizerCentrally = (uri: string, relativePath: string): ProjectSummary => ({
      name: relativePath,
      packages: [
        {
          id: 'Humanizer',
          version: '2.14.1',
          versionFile: { displayPath: 'src/Directory.Packages.props', uri: SRC_PROPS },
          versionOrigin: 'central',
        },
      ],
      relativePath,
      uri,
    });
    const operations = [install('Humanizer', '3.0.0', APP, otherUri)];
    const result = await plan(fileSystem, operations, [
      readsHumanizerCentrally(APP, 'src/App/App.csproj'),
      readsHumanizerCentrally(otherUri, 'src/Other/Other.csproj'),
    ]);

    assert.deepEqual(
      result.changes.map((change) => change.location),
      [SRC_PROPS],
    );
    assert.deepEqual(result.changedProjects, [APP, otherUri]);
    assert.deepEqual(result.indirectlyAffectedProjects, [], 'both projects were chosen');
    assert.equal(needsConfirmation(operations, result), true);
  });

  it('counts one project whose own file is the only one written', async () => {
    const operations = [install('newtonsoft.json', '13.0.3', LEGACY)];
    const result = await plan(fileSystem, operations);

    assert.deepEqual(result.changedProjects, [LEGACY]);
    assert.equal(needsConfirmation(operations, result), false);
  });

  it('updates a Version on an Update item inherited from a parent Directory.Packages.props', async () => {
    const result = await plan(fileSystem, [install('Newtonsoft.Json', '13.0.3', APP)]);

    assert.equal(
      after(result, SRC_PROPS),
      fileSystem.text(SRC_PROPS).replace('Version="13.0.1"', 'Version="13.0.3"'),
    );
    assert.equal(after(result, ROOT_PROPS), undefined);
  });

  it('changes a VersionOverride without touching the central version', async () => {
    const result = await plan(fileSystem, [install('xunit', '2.9.3', APP)]);

    assert.deepEqual(
      result.changes.map((change) => change.location),
      [APP],
    );
    assert.equal(
      after(result, APP),
      fileSystem.text(APP).replace('VersionOverride="2.9.0"', 'VersionOverride="2.9.3"'),
    );
  });

  it('updates a global package reference where it is declared', async () => {
    const result = await plan(fileSystem, [install('StyleCop.Analyzers', '1.2.0-beta.556', APP)]);
    assert.equal(result.changes.length, 0);

    const updated = await plan(fileSystem, [install('StyleCop.Analyzers', '1.3.0', APP)]);
    assert.equal(
      after(updated, ROOT_PROPS),
      fileSystem.text(ROOT_PROPS).replace('Version="1.2.0-beta.556"', 'Version="1.3.0"'),
    );
  });

  it('skips references whose version cannot be changed safely', async () => {
    const result = await plan(fileSystem, [
      install('Serilog', '4.3.0', APP),
      install('Polly', '8.5.0', APP),
      install('Moq', '4.20.73', APP),
    ]);

    assert.equal(result.changes.length, 0);
    assert.equal(result.skipped.length, 3);
    assert.match(result.skipped[0] ?? '', /more than one version of Serilog/u);
    assert.match(result.skipped[1] ?? '', /\$\(PollyVersion\)/u);
    assert.match(result.skipped[2] ?? '', /Move the version of Moq/u);
  });

  it('does nothing when the requested version is already installed', async () => {
    const result = await plan(fileSystem, [install('Newtonsoft.Json', '12.0.1.0', LEGACY)]);
    assert.equal(result.changes.length, 0);
  });

  it('removes project references but refuses global and missing packages', async () => {
    const result = await plan(fileSystem, [
      { id: 'Humanizer', kind: 'uninstall', projectLocations: [APP] },
      { id: 'StyleCop.Analyzers', kind: 'uninstall', projectLocations: [APP] },
      { id: 'Dapper', kind: 'uninstall', projectLocations: [APP] },
    ]);

    assert.equal(
      after(result, APP),
      fileSystem.text(APP).replace('    <PackageReference Include="Humanizer" />\n', ''),
    );
    assert.equal(after(result, SRC_PROPS), undefined);
    assert.deepEqual(result.skipped, [
      'src/App/App.csproj: Global package references apply to every project; remove StyleCop.Analyzers from Directory.Packages.props.',
      'src/App/App.csproj: Dapper is not installed.',
    ]);
  });

  it('refuses central installs when central package management has no props file', async () => {
    const noProps = new MemoryFileSystem({
      '/repo/App/App.csproj':
        '<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup></Project>',
    });
    const result = await plan(noProps, [install('Dapper', '2.1.35', '/repo/App/App.csproj')]);

    assert.equal(result.changes.length, 0);
    assert.match(result.skipped[0] ?? '', /no Directory\.Packages\.props was found/u);
  });
});

describe('verifyPackageEdit', () => {
  const before =
    '<Project><ItemGroup><PackageReference Include="A" Version="1.0.0" /><PackageReference Include="B" Version="1.0.0" /></ItemGroup></Project>';
  const edit = {
    id: 'A',
    itemName: 'PackageReference',
    kind: 'setVersion',
    metadata: { name: 'Version', value: '2.0.0' },
  } as const;

  it('accepts output whose package model changed exactly as intended', () => {
    assert.doesNotThrow(() =>
      verifyPackageEdit(
        before,
        before.replace('"A" Version="1.0.0"', '"A" Version="2.0.0"'),
        edit,
        'App.csproj',
      ),
    );
  });

  it('rejects malformed output', () => {
    assert.throws(
      () => verifyPackageEdit(before, '<Project><ItemGroup></Project>', edit, 'App.csproj'),
      /would produce invalid XML/u,
    );
  });

  it('rejects output that changes anything beyond the intended edit', () => {
    const collateral = before
      .replace('"A" Version="1.0.0"', '"A" Version="2.0.0"')
      .replace('"B" Version="1.0.0"', '"B" Version="9.9.9"');

    assert.throws(
      () => verifyPackageEdit(before, collateral, edit, 'App.csproj'),
      /did not produce the expected package change/u,
    );
  });
});
