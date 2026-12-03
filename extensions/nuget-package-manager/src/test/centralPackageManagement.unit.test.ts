import assert from 'node:assert/strict';

import { summarizeProjects } from '../extension/projects/projectSummaries';
import type { ProjectSummary } from '../shared/model';
import { MemoryFileSystem } from './support/memoryFileSystem';

const APP = '/repo/src/App/App.csproj';
const LEGACY = '/repo/legacy/Legacy/Legacy.csproj';

async function summarize(
  fileSystem: MemoryFileSystem,
  locations: string[],
): Promise<readonly ProjectSummary[]> {
  const result = await summarizeProjects(locations, fileSystem);
  assert.deepEqual(result.warnings, []);
  return result.projects;
}

describe('central package management', () => {
  it('resolves versions through nested Directory.Packages.props files and MSBuild properties', async () => {
    const fileSystem = await MemoryFileSystem.fromFixture('central-package-management');
    const [app] = await summarize(fileSystem, [APP]);
    const rootProps = {
      displayPath: 'Directory.Packages.props',
      uri: '/repo/Directory.Packages.props',
    };
    const srcProps = {
      displayPath: 'src/Directory.Packages.props',
      uri: '/repo/src/Directory.Packages.props',
    };

    assert.deepEqual(app, {
      centralPackagesFile: srcProps,
      name: 'App',
      packages: [
        { id: 'Humanizer', version: '2.14.1', versionFile: srcProps, versionOrigin: 'central' },
        {
          id: 'Missing.Package',
          issue:
            'No PackageVersion for Missing.Package is defined in Directory.Packages.props (NU1010).',
          versionOrigin: 'unspecified',
        },
        {
          id: 'Moq',
          issue:
            'NuGet rejects a Version on PackageReference when central package management is enabled (NU1008).',
          updateBlockedReason:
            'Move the version of Moq to Directory.Packages.props or use VersionOverride before updating it here.',
          version: '4.20.72',
          versionOrigin: 'project',
        },
        {
          id: 'Newtonsoft.Json',
          version: '13.0.1',
          versionFile: srcProps,
          versionOrigin: 'central',
        },
        {
          id: 'Polly',
          updateBlockedReason:
            'The version is set by the MSBuild expression $(PollyVersion) in Directory.Packages.props; change it where the property is defined.',
          version: '8.4.0',
          versionFile: rootProps,
          versionOrigin: 'central',
        },
        {
          id: 'Serilog',
          updateBlockedReason:
            'Directory.Packages.props defines more than one version of Serilog; edit it directly.',
          version: '3.1.1 | 4.2.0',
          versionFile: rootProps,
          versionOrigin: 'central',
        },
        {
          id: 'StyleCop.Analyzers',
          removeBlockedReason:
            'Global package references apply to every project; remove StyleCop.Analyzers from Directory.Packages.props.',
          version: '1.2.0-beta.556',
          versionFile: rootProps,
          versionOrigin: 'global',
        },
        { id: 'xunit', version: '2.9.0', versionOrigin: 'versionOverride' },
      ],
      relativePath: 'src/App/App.csproj',
      uri: APP,
    });
  });

  it('honours a project that opts out of central package management', async () => {
    const fileSystem = await MemoryFileSystem.fromFixture('central-package-management');
    const [legacy] = await summarize(fileSystem, [LEGACY]);

    assert.deepEqual(legacy, {
      name: 'Legacy',
      packages: [{ id: 'Newtonsoft.Json', version: '12.0.1', versionOrigin: 'project' }],
      relativePath: 'legacy/Legacy/Legacy.csproj',
      uri: LEGACY,
    });
  });

  it('ignores PackageVersion items unless central package management is enabled', async () => {
    const fileSystem = new MemoryFileSystem({
      '/repo/Directory.Packages.props':
        '<Project><ItemGroup><PackageVersion Include="Serilog" Version="4.2.0" /></ItemGroup></Project>',
      '/repo/App/App.csproj':
        '<Project><ItemGroup><PackageReference Include="Serilog" /></ItemGroup></Project>',
    });
    const [app] = await summarize(fileSystem, ['/repo/App/App.csproj']);

    assert.deepEqual(app?.packages, [{ id: 'Serilog', versionOrigin: 'unspecified' }]);
    assert.equal(app?.centralPackagesFile, undefined);
  });

  it('finds Directory.Packages.props above the workspace and enablement in Directory.Build.props', async () => {
    const fileSystem = new MemoryFileSystem({
      '/outer/Directory.Build.props':
        '<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup></Project>',
      '/outer/Directory.Packages.props':
        '<Project><ItemGroup><PackageVersion Include="Serilog" Version="4.2.0" /></ItemGroup></Project>',
      '/outer/workspace/App/App.csproj':
        '<Project><ItemGroup><PackageReference Include="Serilog" /></ItemGroup></Project>',
    });
    const [app] = await summarize(fileSystem, ['/outer/workspace/App/App.csproj']);

    assert.deepEqual(app?.packages, [
      {
        id: 'Serilog',
        version: '4.2.0',
        versionFile: {
          displayPath: '/outer/Directory.Packages.props',
          uri: '/outer/Directory.Packages.props',
        },
        versionOrigin: 'central',
      },
    ]);
  });

  it('reports unreadable files without hiding other projects', async () => {
    const fileSystem = new MemoryFileSystem({
      '/repo/Broken/Broken.csproj': '<Project><ItemGroup></Project>',
      '/repo/Good/Good.csproj':
        '<Project><ItemGroup><PackageReference Include="A" Version="1.0.0" /></ItemGroup></Project>',
    });
    const result = await summarizeProjects(
      ['/repo/Broken/Broken.csproj', '/repo/Good/Good.csproj'],
      fileSystem,
    );

    assert.deepEqual(
      result.projects.map((project) => project.name),
      ['Good'],
    );
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0] ?? '', /^Could not read Broken\/Broken\.csproj: /u);
  });

  it('marks MSBuild item syntax and update-only items as not editable', async () => {
    const fileSystem = new MemoryFileSystem({
      '/repo/App/App.csproj': `<Project><ItemGroup>
  <PackageReference Include="$(DynamicPackage)" Version="1.0.0" />
  <PackageReference Update="Serilog" Version="4.2.0" />
</ItemGroup></Project>`,
    });
    const [app] = await summarize(fileSystem, ['/repo/App/App.csproj']);

    assert.ok(app?.packages[0]?.updateBlockedReason?.includes('MSBuild syntax'));
    assert.ok(app?.packages[0]?.removeBlockedReason?.includes('MSBuild syntax'));
    assert.equal(app?.packages[1]?.updateBlockedReason, undefined);
    assert.match(app?.packages[1]?.removeBlockedReason ?? '', /included by another file/u);
  });
});
