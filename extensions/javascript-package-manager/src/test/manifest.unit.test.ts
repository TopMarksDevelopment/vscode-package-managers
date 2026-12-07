import assert from 'node:assert/strict';

import { chooseManager, parseManifest } from '../extension/manifest';

describe('parseManifest', () => {
  it('reads every dependency section and the package manager metadata', () => {
    const parsed = parseManifest(
      JSON.stringify({
        dependencies: { lodash: '^4.17.21' },
        devDependencies: { typescript: '~5.4.0' },
        name: 'app',
        optionalDependencies: { fsevents: '*' },
        packageManager: 'pnpm@9.1.0',
        peerDependencies: { react: '>=18' },
      }),
    );

    assert.equal(parsed.name, 'app');
    assert.equal(parsed.packageManager, 'pnpm@9.1.0');
    assert.deepEqual(parsed.dependencies, [
      { kind: 'runtime', name: 'lodash', range: '^4.17.21' },
      { kind: 'development', name: 'typescript', range: '~5.4.0' },
      { kind: 'optional', name: 'fsevents', range: '*' },
      { kind: 'peer', name: 'react', range: '>=18' },
    ]);
  });

  it('ignores sections and entries of the wrong type', () => {
    const parsed = parseManifest(
      JSON.stringify({ dependencies: { a: 1, b: '1.0.0' }, devDependencies: ['x'], name: 4 }),
    );

    assert.deepEqual(parsed.dependencies, [{ kind: 'runtime', name: 'b', range: '1.0.0' }]);
    assert.equal(parsed.name, undefined);
  });

  it('rejects text that is not a JSON object', () => {
    assert.throws(() => parseManifest('[]'), /not a JSON object/u);
    assert.throws(() => parseManifest('{'), SyntaxError);
  });
});

describe('parseManifest engines.vscode', () => {
  it('keeps engines.vscode as written', () => {
    assert.equal(parseManifest('{"engines":{"vscode":"^1.116.0"}}').vscodeEngine, '^1.116.0');
  });

  it('has no engine when engines or engines.vscode is missing', () => {
    for (const text of [
      '{}',
      '{"engines":{"node":">=20"}}',
      '{"engines":null}',
      '{"engines":[]}',
    ]) {
      assert.equal('vscodeEngine' in parseManifest(text), false, text);
    }
  });

  it('keeps an engines.vscode that is not a string as an empty one, so it reads as unusable', () => {
    for (const text of [
      '{"engines":{"vscode":1}}',
      '{"engines":{"vscode":null}}',
      '{"engines":{"vscode":["^1"]}}',
    ]) {
      assert.equal(parseManifest(text).vscodeEngine, '', text);
    }
  });
});

describe('chooseManager', () => {
  it('prefers the packageManager field over any lockfile', () => {
    const choice = chooseManager('yarn@4.1.0', [['package-lock.json']], 'npm');

    assert.deepEqual(choice, { manager: 'yarn', source: 'packageManager' });
  });

  it('uses the nearest directory that has a lockfile', () => {
    const choice = chooseManager(undefined, [[], ['pnpm-lock.yaml'], ['yarn.lock']], 'npm');

    assert.deepEqual(choice, { manager: 'pnpm', source: 'lockfile' });
  });

  it('blocks writes when one directory holds lockfiles for two managers', () => {
    const choice = chooseManager(undefined, [['package-lock.json', 'yarn.lock']], 'npm');

    assert.equal(choice.source, 'lockfile');
    assert.match(choice.blockedReason ?? '', /npm and yarn.*ambiguous/u);
  });

  it('treats npm-shrinkwrap.json and package-lock.json as the same manager', () => {
    const choice = chooseManager(undefined, [['package-lock.json', 'npm-shrinkwrap.json']], 'pnpm');

    assert.deepEqual(choice, { manager: 'npm', source: 'lockfile' });
  });

  // `defaultPackageManager` can be set by a workspace's own settings, and the name chosen is the
  // command run; only a manager this view knows is ever taken from it.
  it('takes npm for a default that is not a package manager it knows, whoever set it', () => {
    for (const fallback of ['calc', 'cmd', 'npx', 'NPM', '../npm', 'npm ', '', 'node']) {
      assert.deepEqual(
        chooseManager(undefined, [[], []], fallback),
        { manager: 'npm', source: 'default' },
        JSON.stringify(fallback),
      );
    }
  });

  it('falls back to the configured default when there is no evidence', () => {
    assert.deepEqual(chooseManager(undefined, [[], []], 'pnpm'), {
      manager: 'pnpm',
      source: 'default',
    });
  });

  it('ignores a packageManager field naming an unknown tool', () => {
    assert.deepEqual(chooseManager('deno@1.0.0', [['yarn.lock']], 'npm'), {
      manager: 'yarn',
      source: 'lockfile',
    });
  });

  it('chooses Bun from its metadata or either lockfile and allows writes', () => {
    assert.deepEqual(chooseManager('bun@1.1.0', [], 'npm'), {
      manager: 'bun',
      source: 'packageManager',
    });
    assert.deepEqual(chooseManager(undefined, [['bun.lockb']], 'npm'), {
      manager: 'bun',
      source: 'lockfile',
    });
    assert.deepEqual(chooseManager(undefined, [['bun.lock']], 'npm'), {
      manager: 'bun',
      source: 'lockfile',
    });
  });

  it('still blocks writes when Bun and another manager both have lockfiles', () => {
    assert.match(
      chooseManager(undefined, [['bun.lock', 'package-lock.json']], 'npm').blockedReason ?? '',
      /bun and npm/u,
    );
  });
});
