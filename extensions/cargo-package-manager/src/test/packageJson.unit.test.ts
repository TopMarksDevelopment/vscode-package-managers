import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface Manifest {
  readonly activationEvents: readonly string[];
  readonly capabilities: {
    readonly untrustedWorkspaces: { readonly description: string; readonly supported: string };
  };
  readonly contributes: {
    readonly configuration?: {
      readonly properties: Record<string, { readonly default?: unknown; readonly scope?: string }>;
    };
  };
}

const manifest = JSON.parse(
  readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'),
) as Manifest;

describe('the Cargo manager’s manifest', () => {
  it('says what an untrusted workspace gets: crates.io and the user’s configuration, no token, no OSV', () => {
    const { description, supported } = manifest.capabilities.untrustedWorkspaces;

    assert.equal(supported, 'limited');
    assert.match(
      description,
      /your own Cargo configuration \(\$CARGO_HOME\) declares, with no token/u,
    );
    assert.match(
      description,
      /\.cargo\/config\.toml in or above the workspace declares are ignored, and nothing is sent to the advisory database \(OSV\), until the workspace is trusted/u,
    );
    assert.match(description, /runs nothing, not even Cargo for a version, and changes nothing/u);
  });

  it('contributes one setting, the Cargo to run, and only the user can choose it', () => {
    const properties = manifest.contributes.configuration?.properties ?? {};

    assert.deepEqual(Object.keys(properties), ['topMarksCargoPackageManager.cargoPath']);
    assert.equal(properties['topMarksCargoPackageManager.cargoPath']?.scope, 'machine');
    assert.equal(properties['topMarksCargoPackageManager.cargoPath']?.default, '');
  });

  it('activates where there is a Cargo.toml', () => {
    assert.deepEqual(manifest.activationEvents, ['workspaceContains:**/Cargo.toml']);
  });
});
