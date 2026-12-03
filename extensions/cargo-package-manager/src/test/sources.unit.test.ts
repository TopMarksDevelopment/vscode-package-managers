import assert from 'node:assert/strict';

import type { ConfigRegistry, ConfigSource, ConfigSources } from '../extension/config';
import { buildSources } from '../extension/sources';
import type { DependencyReference, ProjectSummary } from '../shared/model';

const SECRET = 'PLANTED-tok-S3CR3T-7c1e-xyzzy';

const registry = (extra: Partial<ConfigRegistry> & { name: string }): ConfigRegistry => ({
  kind: 'sparse',
  location: '/work/.cargo/config.toml',
  origin: '.cargo/config.toml',
  place: 'registry.example.test',
  providerSet: false,
  tokenSet: false,
  user: false,
  ...extra,
});
/** A registry whose address does not parse, so it has no place to show. */
function unplaced(name: string): ConfigRegistry {
  const { place: _place, ...rest } = registry({ kind: 'unknown', name });

  return rest;
}
const source = (extra: Partial<ConfigSource> & { name: string }): ConfigSource => ({
  kind: 'sparse',
  location: '/work/.cargo/config.toml',
  origin: '.cargo/config.toml',
  user: false,
  ...extra,
});
const dependency = (extra: Partial<DependencyReference>): DependencyReference => ({
  inherited: false,
  key: 'x',
  kind: 'runtime',
  name: 'x',
  optional: false,
  source: 'registry',
  ...extra,
});
const project = (name: string, ...packages: DependencyReference[]): ProjectSummary => ({
  lock: { kind: 'none' },
  name,
  notes: [],
  packages,
  relativePath: `${name}/Cargo.toml`,
  uri: `file:///work/${name}/Cargo.toml`,
});
const facts = (extra: Partial<ConfigSources> = {}): ConfigSources => ({
  registries: [],
  sources: [],
  ...extra,
});
const toUri = (location: string): string => `file://${location}`;

describe('buildSources, tokens', () => {
  const mine = registry({
    name: 'mine',
    origin: 'your own Cargo configuration',
    tokenSet: false,
    user: true,
  });
  const rowOf = (entry: ConfigRegistry, environment: NodeJS.ProcessEnv = {}) =>
    buildSources(facts({ registries: [entry] }), [], toUri, { environment })[1];

  it('says a token is set for a registry of the user’s own, from the environment or the file', () => {
    assert.equal(rowOf(mine)?.tokenSet, false);
    assert.match(rowOf(mine)?.reason ?? '', /CARGO_REGISTRIES_MINE_TOKEN/u);
    assert.equal(rowOf(mine, { CARGO_REGISTRIES_MINE_TOKEN: 'x' })?.tokenSet, true);
    assert.equal(rowOf({ ...mine, tokenSet: true })?.tokenSet, true);
    assert.match(
      rowOf({ ...mine, tokenSet: true })?.reason ?? '',
      /sent only to this registry’s index files, and only if its index says it needs one/u,
    );
  });

  it('sends none to a registry the workspace declares, whatever is set, and says so', () => {
    const row = rowOf(registry({ name: 'mine', tokenSet: true }), {
      CARGO_REGISTRIES_MINE_TOKEN: 'x',
    });

    assert.equal(row?.tokenSet, false);
    assert.match(row?.reason ?? '', /declared by the workspace, so no token is sent to it/iu);
  });

  it('never carries the token itself into a row', () => {
    const rows = buildSources(facts({ registries: [{ ...mine, tokenSet: true }] }), [], toUri, {
      environment: { CARGO_REGISTRIES_MINE_TOKEN: SECRET },
    });

    assert.doesNotMatch(JSON.stringify(rows), new RegExp(SECRET, 'u'));
  });
});

describe('buildSources', () => {
  it('always lists crates.io first, built in, and asked unless a project replaces it', () => {
    const [first, ...rest] = buildSources(facts(), [project('app')], toUri);

    assert.equal(first?.name, 'crates.io');
    assert.equal(first?.kind, 'crates.io');
    assert.equal(first?.place, 'index.crates.io');
    assert.equal(first?.origin, 'Built in');
    assert.equal(first?.queried, true);
    assert.deepEqual(rest, []);
  });

  it('lists each registry with its kind, host and file, and the projects whose dependencies name it', () => {
    const rows = buildSources(
      facts({
        registries: [
          registry({ name: 'private', providerSet: true }),
          registry({ kind: 'git', name: 'legacy', place: 'git.example.test' }),
          unplaced('odd'),
          registry({
            location: '/home/u/.cargo/config.toml',
            name: 'mine',
            origin: 'your own Cargo configuration',
            user: true,
          }),
        ],
      }),
      [
        project('app', dependency({ registry: 'private' })),
        project('lib', dependency({ registry: 'private' }), dependency({ registry: 'legacy' })),
      ],
      toUri,
    ).slice(1);

    assert.deepEqual(
      rows.map((row) => [row.name, row.kind, row.place, row.usedBy, row.origin]),
      [
        ['private', 'sparse', 'registry.example.test', ['app', 'lib'], '.cargo/config.toml'],
        ['legacy', 'git', 'git.example.test', ['lib'], '.cargo/config.toml'],
        ['odd', 'unknown', undefined, [], '.cargo/config.toml'],
        ['mine', 'sparse', 'registry.example.test', [], 'your own Cargo configuration'],
      ],
    );
    assert.equal(rows[0]?.providerSet, true);
    assert.equal(rows[0]?.file?.uri, 'file:///work/.cargo/config.toml');
    assert.equal(rows[3]?.file, undefined, 'the user’s own file is opened by a message of its own');
    assert.equal(rows[3]?.userFile, true);
  });

  it('says a registry that cannot be asked is not, with the reason, never that its crates are missing', () => {
    const rows = buildSources(
      facts({
        registries: [
          registry({
            askReason: 'Its index is a Git repository, which this version does not clone.',
            kind: 'git',
            name: 'legacy',
          }),
          {
            ...unplaced('odd'),
            askReason: 'Its address cannot be read, so its crates are not looked up.',
          },
        ],
      }),
      [],
      toUri,
    ).slice(1);

    assert.ok(rows.every((row) => !row.queried));
    assert.match(rows[0]?.reason ?? '', /Git repository/u);
    assert.match(rows[1]?.reason ?? '', /address cannot be read/u);
  });

  it('says a sparse registry is asked, without a token', () => {
    const [, row] = buildSources(facts({ registries: [registry({ name: 'private' })] }), [], toUri);

    assert.equal(row?.queried, true);
    assert.match(row?.reason ?? '', /Asked without a token/u);
  });

  it('shows crates.io replaced by a source, and lists the sources that are not registries', () => {
    const rows = buildSources(
      facts({
        sources: [
          source({ kind: 'builtin', name: 'crates-io', replaceWith: 'mirror' }),
          source({ name: 'mirror', place: 'mirror.example.test' }),
          source({ kind: 'directory', name: 'vendored', place: 'vendor' }),
        ],
      }),
      [project('app')],
      toUri,
    );

    assert.equal(rows[0]?.replacedBy, 'mirror');
    assert.equal(rows[0]?.queried, true, 'a sparse mirror is asked in its place');
    assert.match(
      rows[0]?.reason ?? '',
      /replaced by the sparse source `mirror`.*never crates\.io/u,
    );
    assert.deepEqual(
      rows.slice(1).map((row) => [row.name, row.kind, row.place, row.role]),
      [
        ['mirror', 'sparse', 'mirror.example.test', 'source'],
        ['vendored', 'directory', 'vendor', 'source'],
      ],
    );
  });

  it('shows crates.io not asked when its replacement is a folder', () => {
    const [row] = buildSources(
      facts({
        sources: [
          source({ kind: 'builtin', name: 'crates-io', replaceWith: 'vendored' }),
          source({ kind: 'directory', name: 'vendored', place: 'vendor' }),
        ],
      }),
      [],
      toUri,
    );

    assert.equal(row?.queried, false);
    assert.match(row?.reason ?? '', /cannot follow to a sparse index/u);
  });

  it('gives each row a key of its own, even when two files declare one name', () => {
    const rows = buildSources(
      facts({
        registries: [
          registry({ name: 'private' }),
          registry({
            location: '/work/app/.cargo/config.toml',
            name: 'private',
            origin: 'app/.cargo/config.toml',
          }),
        ],
      }),
      [],
      toUri,
    );

    assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
  });

  it('never carries an address, a path of the user’s or a token into a row', () => {
    const rows = buildSources(
      facts({
        registries: [
          registry({
            location: '/home/someone/.cargo/config.toml',
            name: 'mine',
            origin: 'your own Cargo configuration',
            user: true,
          }),
        ],
        sources: [source({ kind: 'git', name: 'forked', place: 'git.example.test' })],
      }),
      [project('app')],
      toUri,
    );

    assert.doesNotMatch(JSON.stringify(rows), new RegExp(`${SECRET}|someone|deploy`, 'u'));
  });
});
