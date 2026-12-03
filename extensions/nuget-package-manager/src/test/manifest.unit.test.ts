import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface ViewContribution {
  readonly contextualTitle?: string;
  readonly id: string;
  readonly name: string;
}

interface Manifest {
  readonly contributes: { readonly views: Record<string, readonly ViewContribution[]> };
}

const manifest = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'),
) as Manifest;

describe('extension manifest', () => {
  it('titles the package view identically wherever it is moved', () => {
    const view = Object.values(manifest.contributes.views)
      .flat()
      .find((candidate) => candidate.id === 'topMarksNuGetPackageManager.packages');

    assert.ok(view);
    assert.equal(view.name, 'NuGet Package Manager');
    // VS Code omits the "contextualTitle: " prefix on a moved view only when the two match.
    assert.equal(view.contextualTitle, view.name);
  });
});
