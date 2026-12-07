import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import semver from 'semver';

import { lowestVscodeFloor } from '../../../scripts/vscode-floor.mjs';

const ROOT = path.join(__dirname, '..', '..', '..');
const EXTENSIONS = path.join(ROOT, 'extensions');

const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

const root = json(path.join(ROOT, 'package.json')) as {
  readonly devDependencies: Record<string, string>;
};
const lock = json(path.join(ROOT, 'package-lock.json')) as {
  readonly packages: Record<string, { readonly version: string }>;
};
const engines = readdirSync(EXTENSIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const manifest = json(path.join(EXTENSIONS, entry.name, 'package.json')) as {
      readonly engines: { readonly vscode: string };
    };

    return { name: entry.name, range: manifest.engines.vscode };
  });

/** The oldest VS Code any extension says it runs on, from the one place that works it out. */
function lowestFloor(): semver.SemVer {
  const floor = semver.parse(lowestVscodeFloor(EXTENSIONS));
  assert.ok(floor, 'lowestVscodeFloor');

  return floor;
}

// Types newer than the floor would let code call APIs that VS Code lacks, with no compile error.
describe('the @types/vscode version', () => {
  it('is read from every extension', () => {
    assert.ok(engines.length > 0);
  });

  it('allows no minor above the lowest engines.vscode floor', () => {
    const floor = lowestFloor();
    const range = root.devDependencies['@types/vscode'];
    assert.ok(range, '@types/vscode');

    assert.ok(
      !semver.intersects(range, `>=${floor.major}.${floor.minor + 1}.0`),
      `@types/vscode ${range} admits APIs newer than VS Code ${floor.major}.${floor.minor}`,
    );
  });

  it('resolves, in the lockfile, to no minor above the lowest engines.vscode floor', () => {
    const floor = lowestFloor();
    const locked = lock.packages['node_modules/@types/vscode']?.version;
    assert.ok(locked, 'node_modules/@types/vscode');

    assert.ok(
      semver.lt(locked, `${floor.major}.${floor.minor + 1}.0`),
      `@types/vscode ${locked} is newer than VS Code ${floor.major}.${floor.minor}`,
    );
  });

  it('is kept at the floor by Dependabot, which may raise only its patch', () => {
    const dependabot = readFileSync(path.join(ROOT, '.github', 'dependabot.yml'), 'utf8');

    assert.match(
      dependabot,
      /- dependency-name: '@types\/vscode'\n\s+update-types: \['version-update:semver-minor', 'version-update:semver-major'\]/u,
    );
  });
});
