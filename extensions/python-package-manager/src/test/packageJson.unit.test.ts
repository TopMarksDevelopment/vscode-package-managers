import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { CREDENTIAL_SETTINGS } from '../extension/ownSettings';

interface Manifest {
  readonly activationEvents: readonly string[];
  readonly capabilities: {
    readonly untrustedWorkspaces: { readonly description: string; readonly supported: string };
    readonly virtualWorkspaces: { readonly supported: boolean };
  };
  readonly contributes: {
    readonly configuration?: {
      readonly properties: Record<
        string,
        {
          readonly default?: unknown;
          readonly markdownDescription: string;
          readonly scope?: string;
        }
      >;
    };
  };
  readonly files: readonly string[];
}

const manifest = JSON.parse(
  readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'),
) as Manifest;

describe('the Python manager’s manifest', () => {
  it('says what an untrusted workspace gets: PyPI for what is safely PyPI’s, and nothing run', () => {
    const { description, supported } = manifest.capabilities.untrustedWorkspaces;

    assert.equal(supported, 'limited');
    assert.match(description, /indexes a workspace file names are ignored/u);
    assert.match(description, /names indexes of its own is not looked up at all/u);
    assert.match(
      description,
      /Nothing is sent to the advisory database until the workspace is trusted/u,
    );
    assert.match(
      description,
      /runs nothing, not even uv or Poetry for a version, changes nothing and sends no credential/u,
    );
    assert.equal(manifest.capabilities.virtualWorkspaces.supported, false);
  });

  it('lets only the user’s own settings choose the programs that run, and names what each is run with', () => {
    const properties = manifest.contributes.configuration?.properties ?? {};

    const paths = [
      'topMarksPythonPackageManager.poetryPath',
      'topMarksPythonPackageManager.uvPath',
    ];

    for (const setting of paths.map((name) => properties[name])) {
      assert.ok(setting);
      assert.equal(setting.scope, 'machine');
      assert.equal(setting.default, '');
      assert.match(
        setting.markdownDescription,
        /creates no virtual environment, installs nothing/u,
      );
    }
  });

  it('keeps the settings that decide where a password goes to the user’s own settings, off by default', () => {
    const properties = manifest.contributes.configuration?.properties ?? {};

    assert.deepEqual(Object.keys(properties), [
      'topMarksPythonPackageManager.poetryPath',
      'topMarksPythonPackageManager.trustedIndexHosts',
      'topMarksPythonPackageManager.useKeyring',
      'topMarksPythonPackageManager.useNetrc',
      'topMarksPythonPackageManager.uvPath',
    ]);
    // The names the code reads are the names the manifest declares.
    assert.deepEqual(
      Object.values(CREDENTIAL_SETTINGS).sort(),
      Object.keys(properties).filter((name) => !name.endsWith('Path')),
    );

    for (const [name, off] of [
      [CREDENTIAL_SETTINGS.trustedHosts, []],
      [CREDENTIAL_SETTINGS.keyring, false],
      [CREDENTIAL_SETTINGS.netrc, false],
    ] as const) {
      const setting = properties[name];

      // `application`: user settings only. Not `machine`, which a remote machine's settings can
      // hold, and a repository's devcontainer.json writes those.
      assert.equal(setting?.scope, 'application', name);
      assert.deepEqual(setting.default, off, name);
      assert.match(
        setting.markdownDescription,
        /Only your own user settings are read: a workspace, a folder or a remote machine's settings cannot/u,
        name,
      );
    }

    assert.match(
      properties[CREDENTIAL_SETTINGS.trustedHosts]?.markdownDescription ?? '',
      /matched exactly: no address, no path and no wildcard/u,
    );
  });

  it('activates where there is a pyproject.toml or a requirements file', () => {
    assert.deepEqual(manifest.activationEvents, [
      'workspaceContains:**/pyproject.toml',
      'workspaceContains:**/requirements*.txt',
      'workspaceContains:**/*requirements.txt',
    ]);
  });

  it('ships the bundle and what it needs, and no source, test or fixture', () => {
    assert.deepEqual(manifest.files, [
      'CHANGELOG.md',
      'icon.png',
      'LICENSE',
      'media/codicons/**',
      'media/main.css',
      'media/main.js',
      'out/extension.js',
      'README.md',
      'view-icon.svg',
    ]);
  });
});
