import assert from 'node:assert/strict';

import type { NugetConfigFile } from '../extension/sources/nugetSourceParser';
import { assertFast } from '../../../../src/family/test/support/timing';
import { describeNugetSource, mergeWorkspaceSources } from '../extension/sources/sourceCollection';
import type { NugetSource } from '../shared/model';
import {
  parseDetailedNugetSources,
  parseNugetConfigPaths,
  parseNugetConfigSourceNames,
  resolveSourceProvenance,
} from '../extension/sources/nugetSourceParser';

const WORKSPACE = { name: 'sample', uri: 'file:///sample' };
const WORKSPACE_CONFIG = '/sample/NuGet.Config';
const PARENT_CONFIG = '/NuGet.Config';
const USER_CONFIG = '/home/user/.nuget/NuGet/NuGet.Config';
const samePath = (left: string, right: string): boolean => left === right;

function config(path: string, packageSources: string, disabled = ''): NugetConfigFile {
  return {
    path,
    xml: `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>${packageSources}</packageSources>
  <disabledPackageSources>${disabled}</disabledPackageSources>
</configuration>`,
  };
}

function source(
  workspaceFolder: string,
  provenance: NugetSource['provenance'],
  overrides: Partial<NugetSource> = {},
): NugetSource {
  return {
    canRemove: provenance === 'workspace',
    canToggle: provenance === 'workspace',
    declaredIn: provenance === 'workspace' ? `/${workspaceFolder}/NuGet.Config` : USER_CONFIG,
    enabled: true,
    location: 'https://api.nuget.org/v3/index.json',
    name: 'nuget.org',
    provenance,
    workspaceFolder,
    workspaceFolderUri: `file:///${workspaceFolder}`,
    ...overrides,
  };
}

describe('describeNugetSource', () => {
  it('tells the view where a source is, and never its address', () => {
    const addresses: Record<string, string> = {
      'https://deploy:s3cret@pkgs.example.test/org/s3cret/index.json?apikey=s3cret':
        'pkgs.example.test',
      'https://nuget.pkg.example.test/acme/index.json': 'nuget.pkg.example.test',
      'C:\\feeds\\local': 'C:\\feeds\\local',
      '\\\\server\\share\\feed': '\\\\server\\share\\feed',
      'not a url @ all?x=s3cret': 'Address not shown',
    };

    for (const [location, place] of Object.entries(addresses)) {
      const view = describeNugetSource(source('app', 'workspace', { location }));

      assert.equal(view.place, place, location);
      assert.equal('location' in view, false, location);
      assert.doesNotMatch(JSON.stringify(view), /s3cret|deploy|apikey/u, location);
    }
  });

  it('keeps everything else the view acts on', () => {
    const { place: _place, ...rest } = describeNugetSource(source('app', 'inherited'));
    const { location: _location, ...original } = source('app', 'inherited');

    assert.deepEqual(rest, original);
  });
});

describe('mergeWorkspaceSources', () => {
  it('collapses inherited sources shared by roots but preserves workspace declarations', () => {
    const sources = mergeWorkspaceSources([
      source('app', 'inherited'),
      source('tests', 'inherited'),
      source('app', 'workspace'),
      source('tests', 'workspace'),
      source('tests', 'inherited', {
        enabled: false,
        disabledIn: '/tests/NuGet.Config',
      }),
    ]);

    assert.deepEqual(
      sources.map((entry) => [entry.workspaceFolder, entry.provenance, entry.enabled]),
      [
        ['app', 'inherited', true],
        ['app', 'workspace', true],
        ['tests', 'workspace', true],
        ['tests', 'inherited', false],
      ],
    );
  });
});

describe('parseDetailedNugetSources', () => {
  it('reads named enabled, disabled, remote and local NuGet sources in CLI order', () => {
    const output = [
      'warning: something unrelated',
      'Registered Sources:',
      '  1.  nuget.org [Enabled]',
      '      https://api.nuget.org/v3/index.json',
      '  2.  Company feed [Disabled]',
      '      https://packages.example.test/v3/index.json',
      '  3.  Local packages [Enabled]',
      '      C:\\packages',
    ].join('\r\n');

    assert.deepEqual(parseDetailedNugetSources(output), [
      { enabled: true, location: 'https://api.nuget.org/v3/index.json', name: 'nuget.org' },
      {
        enabled: false,
        location: 'https://packages.example.test/v3/index.json',
        name: 'Company feed',
      },
      { enabled: true, location: 'C:\\packages', name: 'Local packages' },
    ]);
  });

  it('reads configuration paths reported by dotnet nuget config paths', () => {
    assert.deepEqual(
      parseNugetConfigPaths(
        'C:\\repo\\NuGet.Config\r\n\r\nC:\\Users\\me\\AppData\\Roaming\\NuGet\\NuGet.Config\r\n',
      ),
      ['C:\\repo\\NuGet.Config', 'C:\\Users\\me\\AppData\\Roaming\\NuGet\\NuGet.Config'],
    );
  });

  it('reads source names after the last clear in a NuGet configuration', () => {
    const xml = `<configuration>
  <packageSources>
    <add key="Before clear" value="https://before.example.test/v3/index.json" />
    <clear />
    <add key="Company feed" value="https://packages.example.test/v3/index.json" />
    <add key="Local packages" value="./packages" />
  </packageSources>
</configuration>`;

    assert.deepEqual([...parseNugetConfigSourceNames(xml)], ['company feed', 'local packages']);
  });
});

describe('parseDetailedNugetSources on hostile output', () => {
  it('reads a heading in time that does not grow with the white space in a name', () => {
    // dotnet prints a source's name as the NuGet.Config the repository wrote has it.
    const spaced = `  1.${' '.repeat(2000)}x\n      https://feed.example.test/\n`;

    assertFast('a long run of spaces', () =>
      assert.deepEqual(parseDetailedNugetSources(spaced), []),
    );
    assertFast('a long run of spaces before a state', () =>
      assert.deepEqual(
        parseDetailedNugetSources(
          `  1.  a${' '.repeat(2000)}b  [Enabled]\n      https://feed.example.test/\n`,
        ),
        [{ enabled: true, location: 'https://feed.example.test/', name: `a${' '.repeat(2000)}b` }],
      ),
    );
  });

  it('keeps a name that holds brackets, and takes the last state as the state', () => {
    assert.deepEqual(
      parseDetailedNugetSources(
        [
          '  1.  Team [Enabled] feed  [Disabled]',
          '      https://a.example.test/',
          '  2.  Odd [x]  [Enabled]  ',
          '      /home/feeds',
          '  3.  No state',
          '      https://c.example.test/',
          '  4.  [Enabled]',
          '      https://d.example.test/',
        ].join('\n'),
      ),
      [
        { enabled: false, location: 'https://a.example.test/', name: 'Team [Enabled] feed' },
        { enabled: true, location: '/home/feeds', name: 'Odd [x]' },
      ],
    );
  });
});

describe('resolveSourceProvenance', () => {
  it('does not offer to change a source whose name dotnet would read as an option', () => {
    const names = ['--configfile', '--configfile=/home/user/.nuget/NuGet/NuGet.Config', '-h'];
    const sources = resolveSourceProvenance(
      names.map((name) => ({ enabled: true, location: 'https://feed.example.test/v3', name })),
      [
        config(
          WORKSPACE_CONFIG,
          names
            .map((name) => `<add key="${name}" value="https://feed.example.test/v3" />`)
            .join(''),
        ),
      ],
      WORKSPACE_CONFIG,
      WORKSPACE,
      samePath,
    );

    assert.equal(sources.length, names.length);

    for (const source of sources) {
      assert.equal(source.canToggle, false, source.name);
      assert.equal(source.canRemove, false, source.name);
      assert.match(source.actionBlockedReason ?? '', /option/u, source.name);
      // It is still listed and still tells the user where it is declared.
      assert.equal(source.declaredIn, WORKSPACE_CONFIG, source.name);
    }
  });

  it('allows changes only to sources declared in the workspace configuration', () => {
    const [workspace, inherited] = resolveSourceProvenance(
      [
        { enabled: true, location: '/sample/packages', name: 'Workspace' },
        { enabled: true, location: 'https://api.nuget.org/v3/index.json', name: 'nuget.org' },
      ],
      [
        config(WORKSPACE_CONFIG, '<add key="workspace" value="./packages" />'),
        config(USER_CONFIG, '<add key="nuget.org" value="https://api.nuget.org/v3/index.json" />'),
      ],
      WORKSPACE_CONFIG,
      WORKSPACE,
      samePath,
    );

    assert.deepEqual(workspace, {
      canRemove: true,
      canToggle: true,
      declaredIn: WORKSPACE_CONFIG,
      enabled: true,
      location: '/sample/packages',
      name: 'Workspace',
      provenance: 'workspace',
      workspaceFolder: 'sample',
      workspaceFolderUri: 'file:///sample',
    });
    assert.deepEqual(inherited, {
      actionBlockedReason: `Declared in ${USER_CONFIG}; change it in that file.`,
      canRemove: false,
      canToggle: false,
      declaredIn: USER_CONFIG,
      enabled: true,
      location: 'https://api.nuget.org/v3/index.json',
      name: 'nuget.org',
      provenance: 'inherited',
      workspaceFolder: 'sample',
      workspaceFolderUri: 'file:///sample',
    });
  });

  it('reports an inherited declaration that a workspace source shadows', () => {
    const [source] = resolveSourceProvenance(
      [{ enabled: true, location: 'https://ws.example.test/index.json', name: 'Shared' }],
      [
        config(WORKSPACE_CONFIG, '<add key="Shared" value="https://ws.example.test/index.json" />'),
        config(
          PARENT_CONFIG,
          '<add key="shared" value="https://parent.example.test/index.json" />',
        ),
      ],
      WORKSPACE_CONFIG,
      WORKSPACE,
      samePath,
    );

    assert.equal(source?.provenance, 'workspace');
    assert.equal(source?.shadowedDeclaration, PARENT_CONFIG);
  });

  it('stops at a clear so farther declarations are not treated as the origin', () => {
    const [shadowed, ghost] = resolveSourceProvenance(
      [
        { enabled: true, location: 'https://ws.example.test/index.json', name: 'Shared' },
        { enabled: true, location: 'https://parent.example.test/index.json', name: 'Parent only' },
      ],
      [
        config(
          WORKSPACE_CONFIG,
          '<clear /><add key="Shared" value="https://ws.example.test/index.json" />',
        ),
        config(
          PARENT_CONFIG,
          '<add key="Shared" value="https://parent.example.test/index.json" /><add key="Parent only" value="x" />',
        ),
      ],
      WORKSPACE_CONFIG,
      WORKSPACE,
      samePath,
    );

    assert.equal(shadowed?.shadowedDeclaration, undefined);
    assert.equal(ghost?.provenance, 'unknown');
    assert.equal(ghost?.canRemove, false);
  });

  it('only offers enable when the workspace configuration is what disables the source', () => {
    const sources = resolveSourceProvenance(
      [
        { enabled: false, location: 'https://a.example.test/index.json', name: 'Disabled here' },
        { enabled: false, location: 'https://b.example.test/index.json', name: 'Disabled above' },
      ],
      [
        config(
          WORKSPACE_CONFIG,
          '<add key="Disabled here" value="https://a.example.test/index.json" /><add key="Disabled above" value="https://b.example.test/index.json" />',
          '<add key="Disabled here" value="true" /><add key="disabled above" value="true" />',
        ),
        config(PARENT_CONFIG, '', '<add key="Disabled above" value="true" />'),
      ],
      WORKSPACE_CONFIG,
      WORKSPACE,
      samePath,
    );

    assert.deepEqual(
      sources.map((source) => [source.canToggle, source.disabledIn, source.actionBlockedReason]),
      [
        [true, WORKSPACE_CONFIG, undefined],
        [false, PARENT_CONFIG, `Disabled by ${PARENT_CONFIG}; enable it in that file.`],
      ],
    );
  });

  it('reports an unknown origin when configuration files are unavailable or malformed', () => {
    const [source] = resolveSourceProvenance(
      [{ enabled: true, location: 'https://a.example.test/index.json', name: 'A' }],
      [{ path: WORKSPACE_CONFIG, xml: '<configuration><packageSources>' }],
      WORKSPACE_CONFIG,
      WORKSPACE,
      samePath,
    );

    assert.equal(source?.provenance, 'unknown');
    assert.equal(source?.canToggle, false);
    assert.equal(
      source?.actionBlockedReason,
      'The configuration file that declares this source could not be determined.',
    );
  });
});
