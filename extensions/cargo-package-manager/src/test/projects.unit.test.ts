import assert from 'node:assert/strict';
import path from 'node:path';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { assertFast } from '../../../../src/family/test/support/timing';
import { CargoConfiguration } from '../extension/config';
import { discoverProjects, memberPatternMatches } from '../extension/projects';
import { isWorkspaceRoot } from '../shared/roots';
import type { DependencyReference, ProjectSummary } from '../shared/model';
import { filesFromDisk, memoryFiles } from './support/files';
import type { MemoryFiles } from './support/files';

const FIXTURE = path.join(__dirname, 'fixtures', 'workspace');

function configuration(
  files: MemoryFiles,
  options: { readonly trusted?: boolean } = {},
): CargoConfiguration {
  return new CargoConfiguration({
    cargoHome: undefined,
    files: { readText: (location) => files.readText(location) },
    relative: (location) => files.displayPath(location),
    trusted: options.trusted ?? true,
  });
}

async function discover(files: MemoryFiles, options: { readonly trusted?: boolean } = {}) {
  return discoverProjects(files, configuration(files, options));
}

function project(projects: readonly ProjectSummary[], name: string): ProjectSummary {
  const found = projects.find((entry) => entry.name === name);
  assert.ok(found, `${name} is not among ${projects.map((entry) => entry.name).join(', ')}`);
  return found;
}

const row = (entry: DependencyReference): string =>
  [
    entry.kind,
    entry.key === entry.name ? entry.name : `${entry.key}=${entry.name}`,
    entry.requirement ?? '-',
    entry.baseline ?? '-',
    entry.source,
    ...(entry.target ? [entry.target] : []),
    ...(entry.inherited ? ['inherited'] : []),
  ].join(' ');

describe('discoverProjects', () => {
  it('finds the members of the workspace Cargo wrote a lock for, and the locked version of each', async () => {
    const { projects, warnings } = await discover(filesFromDisk(FIXTURE));

    assert.deepEqual(warnings, []);
    assert.deepEqual(
      projects.map((entry) => `${entry.name} ${entry.relativePath}`),
      [
        'ws (workspace) Cargo.toml',
        'a crates/a/Cargo.toml',
        'b crates/b/Cargo.toml',
        'skip crates/skip/Cargo.toml',
        'c tools/c/Cargo.toml',
      ],
    );
    assert.deepEqual(project(projects, 'a').packages.map(row), [
      'runtime serde 1 1.0.229 registry inherited',
      'runtime logger=log 0.4 0.4.34 registry',
      'runtime c - - path',
      'runtime serde 1 1.0.229 registry cfg(windows) inherited',
    ]);
    assert.deepEqual(project(projects, 'b').packages.map(row), [
      'runtime log 0.3 0.3.9 registry',
      'development log 0.4 0.4.34 registry',
    ]);
    assert.deepEqual(project(projects, 'c').packages.map(row), [
      'build serde 1.0.100 1.0.229 registry',
    ]);
  });

  it('shares the root’s lock with every member and says which workspace each is in', async () => {
    const { projects } = await discover(filesFromDisk(FIXTURE));

    for (const name of ['a', 'b', 'c']) {
      assert.deepEqual(project(projects, name).lock, {
        kind: 'read',
        relativePath: 'Cargo.lock',
        version: 4,
      });
      assert.equal(project(projects, name).workspace?.uri, '/ws/Cargo.toml');
    }
  });

  it('lists a virtual root’s workspace dependencies, with the members that inherit each', async () => {
    const root = project((await discover(filesFromDisk(FIXTURE))).projects, 'ws (workspace)');

    assert.deepEqual(root.packages.map(row), ['workspace serde 1 - registry']);
    assert.match(root.packages[0]?.note ?? '', /Inherited by a\./u);
    assert.match(root.notes.join(' '), /virtual workspace root/u);
  });

  it('treats an excluded crate as a package of its own, with its own lockfile', async () => {
    const skip = project((await discover(filesFromDisk(FIXTURE))).projects, 'skip');

    assert.equal(skip.workspace, undefined);
    assert.deepEqual(skip.lock, { kind: 'none' });
  });

  it('shows requirements and no versions for a project without Cargo.lock, and says why', async () => {
    const { projects } = await discover(
      memoryFiles({ 'lib/Cargo.toml': '[package]\nname = "lib"\n[dependencies]\nserde = "1"' }),
    );
    const lib = project(projects, 'lib');

    assert.deepEqual(lib.packages.map(row), ['runtime serde 1 - registry']);
    assert.deepEqual(lib.lock, { kind: 'none' });
    assert.match(lib.notes.join(' '), /No Cargo\.lock/u);
  });

  it('reads no version from a lockfile it does not read, and says why', async () => {
    const { projects } = await discover(
      memoryFiles({
        'app/Cargo.toml': '[package]\nname = "app"\n[dependencies]\nserde = "1"',
        'app/Cargo.lock': 'version = 5\n',
      }),
    );
    const app = project(projects, 'app');

    assert.equal(app.packages[0]?.baseline, undefined);
    assert.equal(app.lock.kind, 'unread');
    assert.match(app.notes.join(' '), /app\/Cargo\.lock is not read: It is version 5/u);
  });

  it('makes a path dependency inside the workspace a member, as Cargo does', async () => {
    const { projects } = await discover(
      memoryFiles({
        'Cargo.toml': '[workspace]\nmembers = ["app"]',
        'app/Cargo.toml':
          '[package]\nname = "app"\n[dependencies]\nhelper = { path = "../helper" }',
        'helper/Cargo.toml':
          '[package]\nname = "helper"\n[dependencies]\ninner = { path = "inner" }',
        'helper/inner/Cargo.toml': '[package]\nname = "inner"',
      }),
    );

    for (const name of ['app', 'helper', 'inner']) {
      assert.equal(project(projects, name).workspace?.uri, '/ws/Cargo.toml', name);
    }
  });

  it('includes a root that has a package of its own, and reads ** in members', async () => {
    const { projects } = await discover(
      memoryFiles({
        'Cargo.toml': '[package]\nname = "root"\n[workspace]\nmembers = ["libs/**"]',
        'libs/x/y/Cargo.toml': '[package]\nname = "deep"',
      }),
    );

    assert.equal(project(projects, 'root').workspace?.uri, '/ws/Cargo.toml');
    assert.equal(project(projects, 'deep').workspace?.uri, '/ws/Cargo.toml');
  });

  it('counts as a workspace root a virtual root, a root with a package and a lone package, never a member', async () => {
    const { projects } = await discover(
      memoryFiles({
        'Cargo.toml': '[package]\nname = "root"\n[workspace]\nmembers = ["member"]',
        'member/Cargo.toml': '[package]\nname = "member"',
        'virtual/Cargo.toml': '[workspace]\nmembers = ["inner"]',
        'virtual/inner/Cargo.toml': '[package]\nname = "inner"',
        'lone/Cargo.toml': '[package]\nname = "lone"\n[workspace]',
      }),
    );

    assert.deepEqual(
      projects
        .filter(isWorkspaceRoot)
        .map((entry) => entry.relativePath)
        .sort(),
      ['Cargo.toml', 'lone/Cargo.toml', 'virtual/Cargo.toml'],
    );
  });

  it('lists no project for a manifest Cargo refuses for its shape, and says why', async () => {
    const { projects, warnings } = await discover(
      memoryFiles({
        'Cargo.toml':
          '[workspace]\nmembers = ["app"]\n[workspace.dependencies]\nlog = "0.4"\n[[package]]\nname = "test"\nversion = "0.0.1"\n',
        'app/Cargo.toml': '[package]\nname = "app"\n[dependencies]\nlog.workspace = true\n',
      }),
    );

    assert.equal(
      projects.find((entry) => entry.relativePath === 'Cargo.toml'),
      undefined,
    );
    assert.match(
      warnings.join(' '),
      /Cargo\.toml is not a valid Cargo\.toml: \[package\] is not a table/u,
    );
  });

  it('notes a package inside a workspace that does not include it, which Cargo refuses', async () => {
    const { projects } = await discover(
      memoryFiles({
        'Cargo.toml': '[workspace]\nmembers = ["a"]',
        'a/Cargo.toml': '[package]\nname = "a"',
        'stray/Cargo.toml': '[package]\nname = "stray"',
      }),
    );

    assert.equal(project(projects, 'stray').workspace, undefined);
    assert.match(project(projects, 'stray').notes.join(' '), /not a member of the workspace/u);
  });

  it('says why a crate is not looked up: an undeclared registry, an address, a name crates.io refuses', async () => {
    const { projects } = await discover(
      memoryFiles({
        'app/Cargo.toml': [
          '[package]',
          'name = "app"',
          '[dependencies]',
          'a = { version = "1", registry = "private" }',
          'b = { version = "1", registry-index = "https://example.test/index" }',
          '__proto__ = "1"',
          'c = { version = "1", registry = "crates-io" }',
          '[dependencies.d]',
          'workspace = true',
        ].join('\n'),
      }),
    );

    assert.deepEqual(
      project(projects, 'app').packages.map((entry) => [entry.key, entry.skippedReason ?? 'asked']),
      [
        ['a', 'The registry `private` is not declared in a Cargo configuration this view reads.'],
        ['b', 'Its registry is named by address, which this version does not ask.'],
        ['__proto__', '__proto__ is not a name crates.io accepts, so it is not looked up.'],
        ['c', 'asked'],
        ['d', 'Inherits from [workspace.dependencies], which no workspace declares for it.'],
      ],
    );
  });

  it('asks the registry a dependency names, by an id and not an address, when its index can be used', async () => {
    const { projects } = await discover(
      memoryFiles({
        '.cargo/config.toml': [
          '[registries.private]',
          'index = "sparse+https://registry.example.test/index/"',
          '[registries.legacy]',
          'index = "https://git.example.test/org/index"',
        ].join('\n'),
        'app/Cargo.toml': [
          '[package]',
          'name = "app"',
          '[dependencies]',
          'a = { version = "1", registry = "private" }',
          'b = { version = "1", registry = "legacy" }',
          'c = "1"',
          'd = { version = "1", registry = "crates-io" }',
        ].join('\n'),
      }),
    );
    const [a, b, c, d] = project(projects, 'app').packages;

    assert.match(a?.registryId ?? '', /^[0-9a-f]{16}$/u);
    assert.equal(a?.skippedReason, undefined);
    assert.equal(b?.registryId, undefined);
    assert.match(b?.skippedReason ?? '', /Git repository/u);
    assert.equal(c?.registryId, undefined);
    assert.equal(d?.registryId, undefined);
    assert.doesNotMatch(JSON.stringify(projects), /registry\.example|sparse\+/u);
  });

  it('looks nothing up for a project whose crates.io is replaced, and ignores the workspace’s replacement until trusted', async () => {
    const files = {
      'app/Cargo.toml': '[package]\nname = "app"\n[dependencies]\nserde = "1"',
      'app/.cargo/config.toml': '[source.crates-io]\nreplace-with = "mirror"',
    };
    const trusted = await discover(memoryFiles(files));
    const untrusted = await discover(memoryFiles(files), { trusted: false });

    assert.match(
      project(trusted.projects, 'app').packages[0]?.skippedReason ?? '',
      /replaced by the source `mirror`/u,
    );
    assert.equal(project(untrusted.projects, 'app').packages[0]?.skippedReason, undefined);
    assert.match(untrusted.warnings.join(' '), /ignored until the workspace is trusted/u);
  });

  it('gives a project the rust-version it declares, or the one it inherits from its workspace', async () => {
    const { projects } = await discover(
      memoryFiles({
        'Cargo.toml':
          '[workspace]\nmembers = ["own", "shared", "none"]\n[workspace.package]\nrust-version = "1.80"',
        'own/Cargo.toml': '[package]\nname = "own"\nrust-version = "1.70"',
        'shared/Cargo.toml': '[package]\nname = "shared"\nrust-version.workspace = true',
        'none/Cargo.toml': '[package]\nname = "none"',
      }),
    );

    assert.deepEqual(
      ['own', 'shared', 'none'].map((name) => project(projects, name).rustVersion),
      ['1.70', '1.80', undefined],
    );
  });

  it('warns about a manifest it cannot read, without quoting it', async () => {
    const { projects, warnings } = await discover(
      memoryFiles({
        'bad/Cargo.toml':
          '[package]\nname = "bad"\n[dependencies]\nx = { git = "https://u:s3cr3t-planted@example.test/x',
      }),
    );

    assert.deepEqual(projects, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /^bad\/Cargo\.toml is not a valid Cargo\.toml: line 4/u);
    assert.doesNotMatch(warnings[0] ?? '', /s3cr3t/u);
  });
});

describe('discoverProjects, with a hostile workspace', () => {
  it('takes time that grows with the number of manifests, roots and dependencies', async function () {
    // Reading the 420 manifests (about 4 MB of TOML) is most of it; what is measured is that nothing multiplies.
    this.timeout(10_000);
    const files: Record<string, string> = {};
    const shared = Array.from({ length: 1000 }, (_, index) => `w${String(index)} = "1"`).join('\n');
    const inherited = Array.from(
      { length: 1000 },
      (_, index) => `w${String(index)}.workspace = true`,
    ).join('\n');

    for (let root = 0; root < 20; root += 1) {
      files[`r${String(root)}/Cargo.toml`] =
        `[workspace]\nmembers = ["m/*"]\n[workspace.dependencies]\n${shared}`;

      for (let member = 0; member < 20; member += 1) {
        files[`r${String(root)}/m/p${String(member)}/Cargo.toml`] =
          `[package]\nname = "p${String(root)}x${String(member)}"\n[dependencies]\n${inherited}`;
      }
    }

    const start = performance.now();
    const { projects } = await discover(memoryFiles(files));
    const elapsed = performance.now() - start;

    assert.equal(projects.length, 420);
    assert.ok(elapsed < 5000, `discovery took ${String(Math.round(elapsed))} ms`);
  });
});

// Which workspace each package belongs to is worked out by matching every root's patterns against
// every package under it, and a repository chooses how many manifests, patterns and parts there
// are. Past a bound, no project is listed and a warning says why, rather than a membership half
// worked out deciding which Cargo.lock a change writes.
describe('discoverProjects, past what it reads', () => {
  const members = (count: number): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `m/p${String(index).padStart(2, '0')}/Cargo.toml`,
        `[package]\nname = "p${String(index)}"\n`,
      ]),
    );
  const long = (prefix: string): string =>
    Array.from({ length: 150 }, (_, index) =>
      JSON.stringify(`${prefix}/${'a/'.repeat(498)}${String(index)}`),
    ).join(', ');

  it('lists nothing, and says why, when the workspace patterns cost more than it matches', async () => {
    const { projects, warnings } = await discover(
      memoryFiles({
        ...members(50),
        'Cargo.toml': `[workspace]\nmembers = [${long('q')}]\nexclude = [${long('r')}]\n`,
      }),
    );

    assert.deepEqual(projects, []);
    assert.ok(
      warnings.some((warning) =>
        /cannot work out which workspace each project belongs to/u.test(warning),
      ),
      warnings.join('\n'),
    );
  });

  // 800 long names, about twice the budget, so a small change of length still pins it. a step of
  // matching is charged by its characters, so a part such as *aaa…ab against long names, few in
  // parts, still spends the budget.
  it('lists nothing, and says why, for a members pattern slow to match against long names', async () => {
    const files: Record<string, string> = {
      'Cargo.toml': `[workspace]\nmembers = ["m/*${'a'.repeat(1000)}b"]\n`,
    };

    for (let index = 0; index < 800; index += 1) {
      files[`m/${'a'.repeat(250)}${String(index)}/Cargo.toml`] =
        `[package]\nname = "p${String(index)}"\n`;
    }

    const { projects, warnings } = await discover(memoryFiles(files));

    assert.deepEqual(projects, []);
    assert.ok(
      warnings.some((warning) =>
        /cannot work out which workspace each project belongs to/u.test(warning),
      ),
    );
  });

  it('lists an ordinary workspace over the same packages', async () => {
    const { projects, warnings } = await discover(
      memoryFiles({ ...members(50), 'Cargo.toml': '[workspace]\nmembers = ["m/*"]\n' }),
    );

    assert.equal(projects.length, 51);
    assert.deepEqual(warnings, []);
  });

  it('lists every package, and says nothing about the cap, at its cap of manifests', async () => {
    const { projects, warnings } = await discover(memoryFiles(members(MAX_PROJECTS)));

    assert.equal(projects.length, MAX_PROJECTS);
    assert.deepEqual(warnings, []);
  });

  it('lists nothing, and says why, one manifest past its cap', async () => {
    const { projects, warnings } = await discover(memoryFiles(members(MAX_PROJECTS + 1)));

    assert.deepEqual(projects, []);
    assert.deepEqual(warnings, [
      'The workspace has more than 1000 Cargo.toml files, so none is listed: this view cannot tell which workspace each package belongs to without them all. Open a smaller folder.',
    ]);
  });

  it('lists nothing, and says why, for a root with more than 200 members or exclude entries', async () => {
    const many = Array.from({ length: 201 }, (_, index) => `"m/p${String(index)}"`).join(', ');

    for (const table of [`members = [${many}]`, `members = ["m/*"]\nexclude = [${many}]`]) {
      const { projects, warnings } = await discover(
        memoryFiles({ ...members(3), 'Cargo.toml': `[workspace]\n${table}\n` }),
      );

      assert.deepEqual(projects, [], table.slice(0, 20));
      assert.ok(
        warnings.some((warning) =>
          /cannot work out which workspace each project belongs to/u.test(warning),
        ),
      );
    }
  });
});

describe('memberPatternMatches', () => {
  it('matches each segment, with * inside one and ** across any number', () => {
    assert.equal(memberPatternMatches('crates/*', 'crates/a'), true);
    assert.equal(memberPatternMatches('crates/*', 'crates/a/b'), false);
    assert.equal(memberPatternMatches('crates/**', 'crates/a/b'), true);
    assert.equal(memberPatternMatches('./crates/a/', 'crates/a'), true);
    assert.equal(memberPatternMatches('**/x', 'a/b/x'), true);
    assert.equal(memberPatternMatches('c?', 'cx'), false);
  });

  it('takes time that grows with the pattern and the path, however many stars and **', () => {
    const pattern = Array.from({ length: 200 }, () => '**/a*a*a*').join('/');
    const folder = Array.from({ length: 200 }, () => 'a'.repeat(50)).join('/');

    assertFast('members pattern', () => memberPatternMatches(`${pattern}/b`, folder));
  });
});
