import assert from 'node:assert/strict';

import type { OperationPlan, PackageOperation } from '../extension/packages/packageOperations';
import { planPackageOperations } from '../extension/packages/packageOperations';
import { MsbuildFileLoader } from '../extension/projects/projectContext';
import { summarizeProjects } from '../extension/projects/projectSummaries';
import type { ProjectSummary } from '../shared/model';
import { MemoryFileSystem } from './support/memoryFileSystem';

const APP = '/repo/src/App/App.csproj';
const BUILD_PROPS = '/repo/Directory.Build.props';
const PACKAGES_PROPS = '/repo/Directory.Packages.props';
const BUILD_PROPS_REFERENCE = { displayPath: 'Directory.Build.props', uri: BUILD_PROPS };
const SHARED_FILE_REASON =
  'StyleCop.Analyzers is declared in Directory.Build.props, which applies to every project below it; change it there.';

async function summarize(fileSystem: MemoryFileSystem): Promise<ProjectSummary> {
  const result = await summarizeProjects([APP], fileSystem);
  assert.deepEqual(result.warnings, []);
  const [project] = result.projects;
  assert.ok(project);
  return project;
}

async function plan(
  fileSystem: MemoryFileSystem,
  operation: PackageOperation,
): Promise<OperationPlan> {
  const contexts = new Map([
    [APP, await new MsbuildFileLoader(fileSystem).loadProjectContext(APP)],
  ]);
  return planPackageOperations({ contexts, knownProjects: [], operations: [operation] });
}

describe('Directory.Build.props package references', () => {
  it('lists inherited references but leaves the shared file for the user to change', async () => {
    const fileSystem = new MemoryFileSystem({
      [APP]: `<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Serilog" Version="4.2.0" />
  </ItemGroup>
</Project>
`,
      [BUILD_PROPS]: `<Project>
  <ItemGroup>
    <PackageReference Include="StyleCop.Analyzers" Version="1.1.118" PrivateAssets="all" />
    <PackageReference Include="Serilog" Version="3.0.0" />
    <PackageReference Update="Runs.Before.Projects" Version="1.0.0" />
  </ItemGroup>
</Project>
`,
    });

    assert.deepEqual((await summarize(fileSystem)).packages, [
      { id: 'Serilog', version: '4.2.0', versionOrigin: 'project' },
      {
        declaredIn: BUILD_PROPS_REFERENCE,
        id: 'StyleCop.Analyzers',
        removeBlockedReason: SHARED_FILE_REASON,
        updateBlockedReason: SHARED_FILE_REASON,
        version: '1.1.118',
        versionFile: BUILD_PROPS_REFERENCE,
        versionOrigin: 'project',
      },
    ]);

    const update = await plan(fileSystem, {
      id: 'StyleCop.Analyzers',
      kind: 'install',
      projectLocations: [APP],
      version: '1.2.0',
    });
    const removal = await plan(fileSystem, {
      id: 'StyleCop.Analyzers',
      kind: 'uninstall',
      projectLocations: [APP],
    });

    assert.deepEqual(update.changes, []);
    assert.deepEqual(update.skipped, [`src/App/App.csproj: ${SHARED_FILE_REASON}`]);
    assert.deepEqual(removal.changes, []);
    assert.deepEqual(removal.skipped, [`src/App/App.csproj: ${SHARED_FILE_REASON}`]);
  });

  it('updates a centrally versioned inherited reference in Directory.Packages.props', async () => {
    const fileSystem = new MemoryFileSystem({
      [APP]: `<Project Sdk="Microsoft.NET.Sdk">
</Project>
`,
      [BUILD_PROPS]: `<Project>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="StyleCop.Analyzers" PrivateAssets="all" />
  </ItemGroup>
</Project>
`,
      [PACKAGES_PROPS]: `<Project>
  <ItemGroup>
    <PackageVersion Include="StyleCop.Analyzers" Version="1.1.118" />
  </ItemGroup>
</Project>
`,
    });

    const [styleCop] = (await summarize(fileSystem)).packages;
    assert.deepEqual(styleCop, {
      declaredIn: BUILD_PROPS_REFERENCE,
      id: 'StyleCop.Analyzers',
      removeBlockedReason: SHARED_FILE_REASON,
      version: '1.1.118',
      versionFile: { displayPath: 'Directory.Packages.props', uri: PACKAGES_PROPS },
      versionOrigin: 'central',
    });

    const update = await plan(fileSystem, {
      id: 'StyleCop.Analyzers',
      kind: 'install',
      projectLocations: [APP],
      version: '1.2.0',
    });

    assert.deepEqual(
      update.changes.map((change) => change.location),
      [PACKAGES_PROPS],
    );
    assert.match(
      update.changes[0]?.after ?? '',
      /<PackageVersion Include="StyleCop.Analyzers" Version="1.2.0" \/>/u,
    );
  });
});
