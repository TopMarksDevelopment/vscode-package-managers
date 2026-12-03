import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface Manifest {
  readonly activationEvents: readonly string[];
  readonly capabilities: {
    readonly untrustedWorkspaces: { readonly description: string; readonly supported: string };
    readonly virtualWorkspaces: { readonly supported: boolean };
  };
  readonly contributes: {
    readonly configuration?: {
      readonly properties: Record<string, { readonly default?: unknown; readonly scope?: string }>;
    };
  };
  readonly files: readonly string[];
}

const manifest = JSON.parse(
  readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'),
) as Manifest;

describe('the Dart manager’s manifest', () => {
  it('says what an untrusted workspace gets: the default repository only, and nothing run', () => {
    const { description, supported } = manifest.capabilities.untrustedWorkspaces;

    assert.equal(supported, 'limited');
    assert.match(description, /in the default repository only/u);
    assert.match(description, /not looked up until the workspace is trusted/u);
    assert.match(
      description,
      /requires workspace trust; until then nothing is run and nothing is changed, your pub-tokens.json is not read and no token is sent/u,
    );
    assert.equal(manifest.capabilities.virtualWorkspaces.supported, false);
  });

  it('contributes the two program settings, machine-scoped, and nothing else', () => {
    const properties = manifest.contributes.configuration?.properties ?? {};

    assert.deepEqual(Object.keys(properties), [
      'topMarksDartPackageManager.dartPath',
      'topMarksDartPackageManager.flutterSdkPath',
    ]);

    for (const setting of Object.values(properties)) {
      assert.equal(setting.scope, 'machine');
      assert.equal(setting.default, '');
    }
  });

  it('activates where there is a pubspec.yaml', () => {
    assert.deepEqual(manifest.activationEvents, ['workspaceContains:**/pubspec.yaml']);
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
