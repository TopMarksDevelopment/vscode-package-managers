import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface Manifest {
  readonly activationEvents: readonly string[];
  readonly capabilities: {
    readonly untrustedWorkspaces: { readonly description: string; readonly supported: string };
    readonly virtualWorkspaces: { readonly supported: boolean };
  };
  readonly contributes: { readonly configuration?: unknown };
  readonly files: readonly string[];
}

const manifest = JSON.parse(
  readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'),
) as Manifest;

describe('the Maven manager’s manifest', () => {
  it('says what an untrusted workspace gets: POMs read, Central asked as data, nothing run', () => {
    const { description, supported } = manifest.capabilities.untrustedWorkspaces;

    assert.equal(supported, 'limited');
    // Every host asked before trust is named, as VS Code shows these words in its trust dialog:
    // the user's own mirror and settings repositories, and the search.
    assert.match(
      description,
      /fetched as data from the mirror and repositories your own Maven settings name, and from Maven Central unless they replace it/u,
    );
    assert.match(description, /search\.maven\.org/u);
    assert.match(description, /withheld until the workspace is trusted/u);
    assert.match(description, /repositories a POM declares are never asked/u);
    assert.match(description, /Nothing is sent to the advisory database until it is trusted/u);
    assert.match(description, /only file under \.mvn that is read is maven\.config/u);
    assert.match(description, /runs nothing, not even Maven/u);
    assert.match(description, /no pom\.xml is changed until the workspace is trusted/u);
    assert.equal(manifest.capabilities.virtualWorkspaces.supported, false);
  });

  it('contributes no setting in this version: it runs no program to choose', () => {
    assert.equal(manifest.contributes.configuration, undefined);
  });

  it('activates where there is a pom.xml', () => {
    assert.deepEqual(manifest.activationEvents, ['workspaceContains:**/pom.xml']);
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
