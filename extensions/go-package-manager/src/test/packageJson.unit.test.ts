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

describe('the Go manager’s manifest', () => {
  it('says what an untrusted workspace gets: the user’s own proxies, and nothing run or changed', () => {
    const { description, supported } = manifest.capabilities.untrustedWorkspaces;

    assert.equal(supported, 'limited');
    assert.match(description, /your own Go configuration names/u);
    assert.match(description, /nothing in the workspace can change those/u);
    assert.match(description, /runs nothing, changes nothing and sends no credential/u);
  });

  it('contributes one setting, goPath, machine-scoped and empty, so a workspace cannot choose the program', () => {
    assert.deepEqual(Object.keys(manifest.contributes.configuration?.properties ?? {}), [
      'topMarksGoPackageManager.goPath',
    ]);

    const setting =
      manifest.contributes.configuration?.properties['topMarksGoPackageManager.goPath'];

    assert.equal(setting?.scope, 'machine');
    assert.equal(setting?.default, '');
  });

  it('activates where there is a go.mod', () => {
    assert.deepEqual(manifest.activationEvents, ['workspaceContains:**/go.mod']);
  });
});
