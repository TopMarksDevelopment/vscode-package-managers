import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { assertWellFormedMsbuild, parseMsbuildDocument } from '../extension/projects/projectParser';

describe('parseMsbuildDocument', () => {
  it('reads package references from every ItemGroup with their conditions', async () => {
    const fixture = await readFile(
      path.resolve(__dirname, 'fixtures/multiple-item-groups.csproj'),
      'utf8',
    );

    assert.deepEqual(parseMsbuildDocument(fixture).packageReferences, [
      { id: 'FluentAssertions', kind: 'include', version: '7.0.0' },
      {
        condition: "'$(TargetFramework)' == 'net9.0'",
        id: 'Microsoft.Extensions.Hosting',
        kind: 'include',
        version: '9.0.1',
      },
      { condition: "'$(TargetFramework)' == 'net9.0'", id: 'Serilog', kind: 'include' },
      {
        condition: "'$(Configuration)' == 'Debug'",
        id: 'StyleCop.Analyzers',
        kind: 'update',
        version: '1.2.0-beta.556',
      },
    ]);
  });

  it('rejects XML without a Project root', () => {
    assert.throws(
      () => parseMsbuildDocument('<NotAProject />'),
      /does not contain a Project root/u,
    );
  });

  it('reads central versions, global references, overrides and combined conditions', () => {
    const document = parseMsbuildDocument(`\uFEFF<?xml version="1.0" encoding="utf-8"?>
<Project>
  <!-- <PackageReference Include="Commented.Out" Version="1.0.0" /> -->
  <ItemGroup Condition="'$(Configuration)' == 'Debug'">
    <PackageReference Include="xunit" VersionOverride="2.9.0" Condition="'$(TargetFramework)' == 'net9.0'" />
    <PackageVersion Update="Serilog">
      <Version>4.2.0</Version>
    </PackageVersion>
  </ItemGroup>
  <ItemGroup>
    <GlobalPackageReference Include="StyleCop.Analyzers" Version="1.2.0-beta.556" />
  </ItemGroup>
</Project>`);

    assert.deepEqual(document.packageReferences, [
      {
        condition: "('$(Configuration)' == 'Debug') and ('$(TargetFramework)' == 'net9.0')",
        id: 'xunit',
        kind: 'include',
        versionOverride: '2.9.0',
      },
    ]);
    assert.deepEqual(document.packageVersions, [
      {
        condition: "'$(Configuration)' == 'Debug'",
        id: 'Serilog',
        kind: 'update',
        version: '4.2.0',
      },
    ]);
    assert.deepEqual(document.globalPackageReferences, [
      { id: 'StyleCop.Analyzers', kind: 'include', version: '1.2.0-beta.556' },
    ]);
  });

  it('keeps the last unconditional property definition and detects parent imports', () => {
    const document = parseMsbuildDocument(`<Project>
  <Import Project="$([MSBuild]::GetPathOfFileAbove(Directory.Packages.props, $(MSBuildThisFileDirectory)..))" />
  <PropertyGroup>
    <ManagePackageVersionsCentrally>false</ManagePackageVersionsCentrally>
    <SerilogVersion Condition="'$(X)' == ''">1.0.0</SerilogVersion>
  </PropertyGroup>
  <PropertyGroup Condition="'$(Configuration)' == 'Debug'">
    <ManagePackageVersionsCentrally>ignored</ManagePackageVersionsCentrally>
  </PropertyGroup>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
    <Company>A &amp; B</Company>
  </PropertyGroup>
</Project>`);

    assert.equal(document.importsParentPackagesProps, true);
    assert.deepEqual(
      [...document.properties],
      [
        ['managepackageversionscentrally', 'true'],
        ['company', 'A & B'],
      ],
    );
  });

  it('accepts only well-formed MSBuild XML', () => {
    assert.doesNotThrow(() => assertWellFormedMsbuild('<Project><ItemGroup /></Project>'));
    assert.throws(
      () => assertWellFormedMsbuild('<Project><ItemGroup></Project>'),
      /not well-formed XML/u,
    );
    assert.throws(() => assertWellFormedMsbuild('<Other />'), /Project root/u);
  });
});
