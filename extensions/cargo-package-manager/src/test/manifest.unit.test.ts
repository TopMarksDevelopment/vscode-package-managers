import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { MAX_MANIFEST_CHARACTERS, parseManifest } from '../extension/manifest';
import { TomlReadError } from '../extension/toml';

const WORKSPACE = path.join(__dirname, 'fixtures', 'workspace');
const read = (relative: string): string => readFileSync(path.join(WORKSPACE, relative), 'utf8');

describe('parseManifest', () => {
  it('reads a virtual workspace root: members, exclude and workspace dependencies, no package', () => {
    const manifest = parseManifest(read('Cargo.toml'));

    assert.equal(manifest.package, undefined);
    assert.deepEqual(manifest.workspace?.members, ['crates/*', 'tools/c']);
    assert.deepEqual(manifest.workspace?.exclude, ['crates/skip']);
    assert.deepEqual([...(manifest.workspace?.dependencies.keys() ?? [])], ['serde']);
    assert.equal(manifest.workspace?.dependencies.get('serde')?.requirement, '1');
    assert.deepEqual(manifest.dependencies, []);
  });

  it('reads each form a member writes: inherited, renamed, path, and under a target', () => {
    const manifest = parseManifest(read('crates/a/Cargo.toml'));

    assert.deepEqual(manifest.package, { name: 'a', version: '0.1.0' });
    assert.deepEqual(
      manifest.dependencies.map((entry) => ({
        inherited: entry.inherited,
        key: entry.key,
        kind: entry.kind,
        name: entry.name,
        requirement: entry.requirement,
        source: entry.source,
        target: entry.target,
      })),
      [
        {
          inherited: true,
          key: 'serde',
          kind: 'runtime',
          name: 'serde',
          requirement: undefined,
          source: 'registry',
          target: undefined,
        },
        {
          inherited: false,
          key: 'logger',
          kind: 'runtime',
          name: 'log',
          requirement: '0.4',
          source: 'registry',
          target: undefined,
        },
        {
          inherited: false,
          key: 'c',
          kind: 'runtime',
          name: 'c',
          requirement: undefined,
          source: 'path',
          target: undefined,
        },
        {
          inherited: true,
          key: 'serde',
          kind: 'runtime',
          name: 'serde',
          requirement: undefined,
          source: 'registry',
          target: 'cfg(windows)',
        },
      ],
    );
    assert.equal(manifest.dependencies[2]?.path, '../../tools/c');
  });

  it('marks an optional dependency only when a feature names it exactly as dep:key', () => {
    const manifest = parseManifest(
      [
        '[package]',
        'name = "p"',
        '[features]',
        'a = ["dep:serde", "lg?/std"]',
        'b = "dep:rand"',
        '__proto__ = ["dep:__proto__"]',
        '[dependencies]',
        'serde = { version = "1", optional = true }',
        'lg = { package = "log", version = "0.4", optional = true }',
        'rand = { version = "0.8", optional = true }',
        '__proto__ = { version = "1", optional = true }',
        'plain = "1"',
        "[target.'cfg(unix)'.dependencies]",
        'serde = { version = "1", optional = true }',
      ].join('\n'),
    );

    assert.deepEqual(
      manifest.dependencies.map((entry) => [entry.key, entry.target, entry.featureNamed]),
      [
        ['serde', undefined, true],
        ['lg', undefined, undefined],
        ['rand', undefined, undefined],
        ['__proto__', undefined, true],
        ['plain', undefined, undefined],
        ['serde', 'cfg(unix)', true],
      ],
    );
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
  });

  it('refuses, as Cargo does, a table it reads that has another shape, naming the table and not its text', () => {
    // Each was refused by Cargo 1.97.0 ("missing field `workspace`", "invalid type: …").
    const cases: readonly (readonly [string, RegExp])[] = [
      ['[workspace]\nmembers = []\n[[package]]\nname = "test"\n', /\[package\] is not a table/u],
      ['package = "p"\n', /\[package\] is not a table/u],
      ['workspace = 1\n', /\[workspace\] is not a table/u],
      ['[workspace]\ndependencies = 1\n', /\[workspace\.dependencies\] is not a table/u],
      ['[workspace]\n[[workspace.package]]\na = 1\n', /\[workspace\.package\] is not a table/u],
      ['[package]\nname = "p"\n[[dependencies]]\nx = "1"\n', /\[dependencies\] is not a table/u],
      ['dev-dependencies = []\n[package]\nname = "p"\n', /\[dev-dependencies\] is not a table/u],
      [
        'build_dependencies = "x"\n[package]\nname = "p"\n',
        /\[build_dependencies\] is not a table/u,
      ],
      ['features = 1\n[package]\nname = "p"\n', /\[features\] is not a table/u],
      ['target = 1\n[package]\nname = "p"\n', /\[target\] is not a table/u],
      [
        '[package]\nname = "p"\n[target]\n"cfg(PLANTED)" = 1\n',
        /a \[target\.…\] entry is not a table/u,
      ],
      [
        '[package]\nname = "p"\n[target."cfg(unix)"]\ndependencies = 1\n',
        /\[target\.…\.dependencies\] is not a table/u,
      ],
    ];

    for (const [text, reason] of cases) {
      assert.throws(
        () => parseManifest(text),
        (error: unknown) =>
          error instanceof TomlReadError &&
          reason.test(error.message) &&
          !error.message.includes('PLANTED'),
        text,
      );
    }
  });

  it('still reads a manifest where those tables are absent, empty or written as inline tables', () => {
    for (const text of [
      '[workspace]\n',
      '[package]\nname = "p"\ndependencies = {}\ntarget = { "cfg(unix)" = { dependencies = { x = "1" } } }\n',
      'package = { name = "p" }\nworkspace = { dependencies = { log = "0.4" } }\nfeatures = {}\n',
    ]) {
      assert.doesNotThrow(() => parseManifest(text), text);
    }
  });

  it('reads the same crate as a dependency and a dev-dependency, and a build dependency', () => {
    assert.deepEqual(
      parseManifest(read('crates/b/Cargo.toml')).dependencies.map((entry) => [
        entry.kind,
        entry.requirement,
      ]),
      [
        ['runtime', '0.3'],
        ['development', '0.4'],
      ],
    );
    assert.deepEqual(
      parseManifest(read('tools/c/Cargo.toml')).dependencies.map((entry) => entry.kind),
      ['build'],
    );
  });

  it('reads the old underscore section names, a named registry, optional and git dependencies', () => {
    const manifest = parseManifest(
      [
        '[package]',
        'name = "app"',
        'rust-version = "1.70"',
        '[dev_dependencies]',
        'a = "1"',
        '[build_dependencies]',
        'b = "2"',
        '[dependencies]',
        'c = { version = "3", registry = "private", optional = true }',
        'd = { git = "https://example.test/d.git", branch = "main" }',
        'e = { version = "4", registry-index = "https://example.test/index" }',
        'f = 5',
      ].join('\n'),
    );

    assert.deepEqual(manifest.package, { name: 'app', rustVersion: '1.70' });
    assert.deepEqual(
      manifest.dependencies.map((entry) => [
        entry.key,
        entry.kind,
        entry.source,
        entry.registry,
        entry.registryIndex,
        entry.optional,
      ]),
      [
        ['c', 'runtime', 'registry', 'private', false, true],
        ['d', 'runtime', 'git', undefined, false, false],
        ['e', 'runtime', 'registry', undefined, true, false],
        ['a', 'development', 'registry', undefined, false, false],
        ['b', 'build', 'registry', undefined, false, false],
      ],
    );
  });

  it('keeps nothing of a git or index address, where a password can be', () => {
    const secret = 's3cr3t-planted';
    const manifest = parseManifest(
      [
        '[package]',
        'name = "app"',
        '[dependencies]',
        `d = { git = "https://user:${secret}@example.test/d.git" }`,
        `e = { version = "1", registry-index = "sparse+https://user:${secret}@example.test/" }`,
        '[workspace.dependencies]',
        `f = { git = "ssh://git:${secret}@example.test/f.git" }`,
      ].join('\n'),
    );

    assert.doesNotMatch(
      JSON.stringify({
        ...manifest,
        workspace: [...(manifest.workspace?.dependencies.values() ?? [])],
      }),
      new RegExp(secret, 'u'),
    );
  });

  it('keeps a "__proto__" dependency as an ordinary key and pollutes nothing', () => {
    const manifest = parseManifest(
      '[package]\nname = "app"\n[dependencies]\n__proto__ = "1"\nconstructor = "2"',
    );

    assert.deepEqual(
      manifest.dependencies.map((entry) => entry.key),
      ['__proto__', 'constructor'],
    );
    assert.equal(({} as Record<string, unknown>).version, undefined);
  });

  it('skips an entry that is neither text nor a table, inside tables of the right shape', () => {
    const manifest = parseManifest(
      '[package]\nname = 7\n[dependencies]\na = 1\nb = ["x"]\n[target."cfg(unix)".dependencies]\nc = 2',
    );

    assert.equal(manifest.package, undefined);
    assert.deepEqual(manifest.dependencies, []);
  });

  it('reads a package’s rust-version, and whether it is inherited from the workspace', () => {
    assert.equal(
      parseManifest('[package]\nname = "a"\nrust-version = "1.85"').package?.rustVersion,
      '1.85',
    );

    const inherited = parseManifest('[package]\nname = "a"\nrust-version.workspace = true');

    assert.equal(inherited.package?.rustVersion, undefined);
    assert.equal(inherited.package?.rustVersionInherited, true);
    assert.equal(
      parseManifest('[workspace]\n[workspace.package]\nrust-version = "1.80"').workspace
        ?.rustVersion,
      '1.80',
    );
  });

  it('refuses a manifest over the limit, and says so without quoting it', () => {
    assert.throws(
      () => parseManifest(`# ${'x'.repeat(MAX_MANIFEST_CHARACTERS)}`),
      /longer than \d+ characters/u,
    );
  });

  it('reads a large manifest in time that grows with it', () => {
    const text = `[package]\nname = "app"\n[dependencies]\n${Array.from({ length: 20_000 }, (_, index) => `c${String(index)} = { version = "1", features = ["a", "b"] }`).join('\n')}`;

    assertFast('many dependencies', () => parseManifest(text), 1000);
  });
});
