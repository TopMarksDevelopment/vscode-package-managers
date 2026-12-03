import assert from 'node:assert/strict';

import {
  addPackageItem,
  removePackageItems,
  setPackageItemVersion,
} from '../extension/projects/projectEditor';

const lines = (...values: string[]): string => values.join('\n');

describe('project editor', () => {
  describe('setPackageItemVersion', () => {
    it('replaces only the version attribute value', () => {
      const before = lines(
        '<Project Sdk="Microsoft.NET.Sdk">',
        '  <!-- keep this comment -->',
        "  <ItemGroup Condition=\" '$(Configuration)' == 'Debug' \">",
        "    <PackageReference Include='Serilog'   Version='4.0.0'   PrivateAssets=\"all\" />",
        '  </ItemGroup>',
        '</Project>',
        '',
      );

      assert.equal(
        setPackageItemVersion(before, 'PackageReference', 'serilog', {
          name: 'Version',
          value: '4.2.0',
        }),
        before.replace("Version='4.0.0'", "Version='4.2.0'"),
      );
    });

    it('updates a nested version element and a self-closing one', () => {
      const before = lines(
        '<Project>',
        '  <ItemGroup>',
        '    <PackageReference Include="A">',
        '      <Version> 1.0.0 </Version>',
        '    </PackageReference>',
        '    <PackageReference Include="A" Condition="x">',
        '      <Version />',
        '    </PackageReference>',
        '  </ItemGroup>',
        '</Project>',
      );

      assert.equal(
        setPackageItemVersion(before, 'PackageReference', 'A', { name: 'Version', value: '2.0.0' }),
        before
          .replace('<Version> 1.0.0 </Version>', '<Version>2.0.0</Version>')
          .replace('<Version />', '<Version>2.0.0</Version>'),
      );
    });

    it('adds missing version metadata directly after the Include attribute', () => {
      const before =
        '<Project><ItemGroup><PackageReference Include="A" Condition="x"/></ItemGroup></Project>';

      assert.equal(
        setPackageItemVersion(before, 'PackageReference', 'A', {
          name: 'VersionOverride',
          value: '3.0.0',
        }),
        '<Project><ItemGroup><PackageReference Include="A" VersionOverride="3.0.0" Condition="x"/></ItemGroup></Project>',
      );
    });

    it('ignores commented-out items and fails when the package is absent', () => {
      const before = lines(
        '<Project>',
        '  <!-- <PackageReference Include="A" Version="1.0.0" /> -->',
        '</Project>',
      );

      assert.throws(
        () =>
          setPackageItemVersion(before, 'PackageReference', 'A', {
            name: 'Version',
            value: '2.0.0',
          }),
        /No PackageReference for A/u,
      );
    });
  });

  describe('addPackageItem', () => {
    it('inserts into the sorted position of the first unconditional group, keeping CRLF and tabs', () => {
      const before = [
        '<Project>',
        '\t<ItemGroup Condition="x">',
        '\t\t<PackageReference Include="Aaa" Version="1.0.0" />',
        '\t</ItemGroup>',
        '\t<ItemGroup>',
        '\t\t<PackageReference Include="Alpha" Version="1.0.0" />',
        '\t\t<PackageReference Include="Zulu" Version="1.0.0" />',
        '\t</ItemGroup>',
        '</Project>',
      ].join('\r\n');

      assert.equal(
        addPackageItem(before, 'PackageReference', 'Mike', { name: 'Version', value: '2.0.0' }),
        before.replace(
          '\t\t<PackageReference Include="Zulu"',
          '\t\t<PackageReference Include="Mike" Version="2.0.0" />\r\n\t\t<PackageReference Include="Zulu"',
        ),
      );
    });

    it('appends when existing items are not sorted', () => {
      const before = lines(
        '<Project>',
        '  <ItemGroup>',
        '    <PackageVersion Include="Zulu" Version="1.0.0" />',
        '    <PackageVersion Include="Alpha" Version="1.0.0" />',
        '  </ItemGroup>',
        '</Project>',
      );

      assert.equal(
        addPackageItem(before, 'PackageVersion', 'Mike', { name: 'Version', value: '2.0.0' }),
        before.replace(
          '    <PackageVersion Include="Alpha" Version="1.0.0" />',
          '    <PackageVersion Include="Alpha" Version="1.0.0" />\n    <PackageVersion Include="Mike" Version="2.0.0" />',
        ),
      );
    });

    it('creates a new item group with inferred indentation when none is suitable', () => {
      const before = lines(
        '<Project Sdk="Microsoft.NET.Sdk">',
        '    <PropertyGroup>',
        '        <TargetFramework>net8.0</TargetFramework>',
        '    </PropertyGroup>',
        '</Project>',
        '',
      );

      assert.equal(
        addPackageItem(before, 'PackageReference', 'Serilog'),
        lines(
          '<Project Sdk="Microsoft.NET.Sdk">',
          '    <PropertyGroup>',
          '        <TargetFramework>net8.0</TargetFramework>',
          '    </PropertyGroup>',
          '',
          '    <ItemGroup>',
          '        <PackageReference Include="Serilog" />',
          '    </ItemGroup>',
          '</Project>',
          '',
        ),
      );
    });

    it('refuses to add a duplicate', () => {
      assert.throws(
        () =>
          addPackageItem(
            '<Project><ItemGroup><PackageReference Include="serilog" /></ItemGroup></Project>',
            'PackageReference',
            'Serilog',
          ),
        /already exists/u,
      );
    });
  });

  describe('removePackageItems', () => {
    it('removes the item lines and leaves siblings untouched', () => {
      const before = lines(
        '<Project>',
        '  <ItemGroup>',
        '    <PackageReference Include="A" Version="1.0.0" />',
        '    <PackageReference Include="B" Version="1.0.0" />',
        '  </ItemGroup>',
        '</Project>',
      );

      assert.equal(
        removePackageItems(before, 'PackageReference', 'a'),
        before.replace('    <PackageReference Include="A" Version="1.0.0" />\n', ''),
      );
    });

    it('removes include and update items together, dropping groups left empty', () => {
      const before = lines(
        '<Project>',
        '  <ItemGroup>',
        '    <PackageReference Include="A" />',
        '    <PackageReference Include="B" />',
        '  </ItemGroup>',
        '',
        '  <ItemGroup Condition="x">',
        '    <PackageReference Update="A" Version="1.0.0" />',
        '  </ItemGroup>',
        '</Project>',
      );

      assert.equal(
        removePackageItems(before, 'PackageReference', 'A'),
        lines(
          '<Project>',
          '  <ItemGroup>',
          '    <PackageReference Include="B" />',
          '  </ItemGroup>',
          '</Project>',
        ),
      );
    });

    it('keeps a group that still holds a comment', () => {
      const before = lines(
        '<Project>',
        '  <ItemGroup>',
        '    <!-- analyzers -->',
        '    <PackageReference Include="A" />',
        '  </ItemGroup>',
        '</Project>',
      );

      assert.equal(
        removePackageItems(before, 'PackageReference', 'A'),
        before.replace('    <PackageReference Include="A" />\n', ''),
      );
    });

    it('round-trips an added group back to the original text', () => {
      const original = lines(
        '<Project Sdk="Microsoft.NET.Sdk">',
        '  <PropertyGroup>',
        '    <TargetFramework>net8.0</TargetFramework>',
        '  </PropertyGroup>',
        '</Project>',
        '',
      );
      const added = addPackageItem(original, 'PackageReference', 'Serilog', {
        name: 'Version',
        value: '4.2.0',
      });

      assert.equal(removePackageItems(added, 'PackageReference', 'Serilog'), original);
    });
  });
});
