import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readTextUpTo } from '../../../../src/family/extension/fileText';
import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';

import { discoverProjects } from '../extension/projects';
import type { RouteContext } from '../extension/routes';
import { defaultRepositoryOf } from '../extension/routes';
import type { ProjectSummary } from '../shared/model';
import { filesFromDisk, memoryFiles } from './support/files';

const TRUSTED: RouteContext = { defaultRoute: defaultRepositoryOf({}), trusted: true };
const UNTRUSTED: RouteContext = { defaultRoute: defaultRepositoryOf({}), trusted: false };

const lockOf = (entries: Readonly<Record<string, [string, string, string?]>>): string =>
  [
    'packages:',
    ...Object.entries(entries).flatMap(([name, [source, version, url]]) => [
      `  ${name}:`,
      '    dependency: "direct main"',
      source === 'hosted'
        ? `    description: {name: ${name}, sha256: "00", url: "${url ?? 'https://pub.dev'}"}`
        : '    description: x',
      `    source: ${source}`,
      `    version: "${version}"`,
    ]),
    'sdks:',
    '  dart: ">=3.6.0 <4.0.0"',
  ].join('\n');

function byName(projects: readonly ProjectSummary[], name: string): ProjectSummary {
  const project = projects.find((candidate) => candidate.name === name);
  assert.ok(project, `${name} should be a project`);
  return project;
}

describe('discoverProjects', () => {
  it('reads a lone package with its lock, each source and each section', async () => {
    const files = memoryFiles({
      'app/pubspec.yaml': [
        'name: app',
        'environment: {sdk: ^3.6.0}',
        'dependencies:',
        '  http: ^1.2.0',
        '  private: {hosted: "https://corp.example/pub", version: ^2.0.0}',
        '  local: {path: ../local}',
        '  missing: ^1.0.0',
        'dev_dependencies:',
        '  test: any',
      ].join('\n'),
      'app/pubspec.lock': lockOf({
        http: ['hosted', '1.6.0'],
        local: ['path', '0.0.1'],
        private: ['hosted', '2.1.0', 'https://corp.example/pub/'],
        test: ['hosted', '1.25.0'],
      }),
    });
    const { projects, routes } = await discoverProjects(files, TRUSTED);
    const app = byName(projects, 'app');

    assert.deepEqual(app.lock, { kind: 'read', relativePath: 'app/pubspec.lock' });
    assert.deepEqual(
      app.packages.map((entry) => [
        entry.name,
        entry.section,
        entry.source,
        entry.locked,
        entry.repository,
      ]),
      [
        ['http', 'dependencies', 'hosted', '1.6.0', 'pub.dev'],
        ['private', 'dependencies', 'hosted', '2.1.0', 'corp.example'],
        ['local', 'dependencies', 'path', '0.0.1', undefined],
        ['missing', 'dependencies', 'hosted', undefined, 'pub.dev'],
        ['test', 'dev_dependencies', 'hosted', '1.25.0', 'pub.dev'],
      ],
    );
    assert.match(
      app.packages.find((entry) => entry.name === 'missing')?.notes.join(' ') ?? '',
      /does not have it yet/u,
    );
    assert.deepEqual(
      routes.get('private')?.map((route) => route.url),
      ['https://corp.example/pub/'],
    );
    assert.deepEqual(routes.get('local'), undefined);
  });

  it('asks only the default repository in an untrusted workspace (D3)', async () => {
    const files = memoryFiles({
      'app/pubspec.yaml':
        'name: app\ndependencies:\n  http: ^1.2.0\n  private: {hosted: "https://corp.example/pub"}\n',
      'app/pubspec.lock': lockOf({
        http: ['hosted', '1.6.0', 'https://corp.example/pub/'],
        private: ['hosted', '2.1.0', 'https://corp.example/pub/'],
      }),
    });
    const { projects, routes } = await discoverProjects(files, UNTRUSTED);
    const [http, privatePackage] = byName(projects, 'app').packages;

    // http names no repository, but its lock resolved it from corp.example's: its name may be
    // private, so it is not sent to pub.dev instead.
    assert.equal(http?.repository, undefined);
    assert.match(
      http?.skippedReason ?? '',
      /^pubspec\.lock resolved it from a repository of its own/u,
    );
    assert.equal(privatePackage?.repository, undefined);
    assert.match(privatePackage?.skippedReason ?? '', /trusted/u);
    assert.deepEqual([...routes.keys()], []);
  });

  it('reads a workspace: members by folder and by glob, a nested one, and the one lock at the root', async () => {
    const files = memoryFiles({
      'pubspec.yaml':
        'name: _\nenvironment: {sdk: ^3.11.0}\nworkspace: [apps/main, "pkgs/*", tools]\n',
      'pubspec.lock': lockOf({ http: ['hosted', '1.6.0'], path: ['hosted', '1.9.1'] }),
      'apps/main/pubspec.yaml':
        'name: main\nresolution: workspace\ndependencies:\n  http: ^1.2.0\n',
      'pkgs/a/pubspec.yaml': 'name: a\nresolution: workspace\ndependencies:\n  path: any\n',
      'pkgs/b/pubspec.yaml': 'name: b\nresolution: workspace\n',
      'pkgs/b/deeper/pubspec.yaml': 'name: not_a_member\ndependencies:\n  http: any\n',
      'tools/pubspec.yaml': 'name: tools\nresolution: workspace\nworkspace: [inner]\n',
      'tools/inner/pubspec.yaml':
        'name: inner\nresolution: workspace\ndependencies:\n  http: any\n',
    });
    const { projects } = await discoverProjects(files, TRUSTED);

    assert.deepEqual(
      projects.map((project) => [project.name, project.workspace?.name, project.lock.kind]),
      [
        ['main', '_', 'read'],
        ['a', '_', 'read'],
        ['not_a_member', undefined, 'none'],
        ['b', '_', 'read'],
        ['inner', '_', 'read'],
        ['tools', '_', 'read'],
      ],
    );
    assert.equal(byName(projects, 'inner').packages[0]?.locked, '1.6.0');
    assert.ok(!files.reads.includes('/ws/apps/main/pubspec.lock'));
  });

  it('names a member pub would refuse, either way round, and changes nothing about it', async () => {
    const files = memoryFiles({
      'pubspec.yaml': 'name: root\nworkspace: [a]\ndependencies:\n  http: any\n',
      'a/pubspec.yaml': 'name: a\ndependencies:\n  http: any\n',
      'b/pubspec.yaml': 'name: b\nresolution: workspace\n',
    });
    const { projects } = await discoverProjects(files, TRUSTED);

    assert.match(byName(projects, 'a').notes.join(' '), /does not say resolution: workspace/u);
    assert.equal(byName(projects, 'a').workspace, undefined);
    assert.match(byName(projects, 'b').notes.join(' '), /no workspace in this folder lists it/u);
    assert.equal(byName(projects, 'root').workspace, undefined);
  });

  it('does not follow an entry that leaves the root, or glob syntax it does not read', async () => {
    const files = memoryFiles({
      'ws/pubspec.yaml': 'name: _\nworkspace: ["../outside", "/abs", "pkgs/**", "p?", "{a,b}"]\n',
      'outside/pubspec.yaml': 'name: outside\nresolution: workspace\n',
      'ws/pkgs/x/pubspec.yaml': 'name: x\nresolution: workspace\n',
    });
    const { projects } = await discoverProjects(files, TRUSTED);
    const notes = projects.flatMap((project) => project.notes).join(' ');

    assert.equal(byName(projects, 'outside').workspace, undefined);
    assert.equal(byName(projects, 'x').workspace, undefined);
    assert.ok(!notes.includes('../outside'));
    assert.ok(!files.reads.some((location) => location.includes('/abs')));
  });

  it('applies pubspec_overrides.yaml before membership: it can make a package a member', async () => {
    const files = memoryFiles({
      'pubspec.yaml': 'name: _\n',
      'pubspec_overrides.yaml': 'workspace: [a]\n',
      'a/pubspec.yaml': 'name: a\ndependencies:\n  http: ^1.0.0\n',
      'a/pubspec_overrides.yaml': 'resolution: workspace\ndependency_overrides:\n  http: 1.1.0\n',
    });
    const { projects, routes } = await discoverProjects(files, TRUSTED);
    const a = byName(projects, 'a');

    assert.equal(a.workspace?.name, '_');
    assert.equal(a.packages[0]?.overridden, true);
    assert.match(a.packages[0]?.notes.join(' ') ?? '', /pubspec_overrides\.yaml/u);
    assert.equal(a.packages[0]?.repository, undefined);
    assert.equal(routes.has('http'), false);
  });

  it('marks every project of a workspace as Flutter when one member depends on it', async () => {
    const files = memoryFiles({
      'pubspec.yaml': 'name: _\nworkspace: [app, core]\n',
      'app/pubspec.yaml':
        'name: app\nresolution: workspace\ndependencies:\n  flutter: {sdk: flutter}\n',
      'core/pubspec.yaml': 'name: core\nresolution: workspace\ndependencies:\n  meta: any\n',
      'lone/pubspec.yaml': 'name: lone\ndependencies:\n  meta: any\n',
    });
    const { projects } = await discoverProjects(files, TRUSTED);

    assert.deepEqual(
      projects.map((project) => [project.name, project.flutter]),
      [
        ['app', true],
        ['core', true],
        ['lone', false],
      ],
    );
    const flutter = byName(projects, 'app').packages[0];

    assert.equal(flutter?.source, 'sdk');
    assert.match(flutter?.skippedReason ?? '', /flutter SDK/u);
  });

  it('skips the folders that hold copies of other packages, and pubspecs with no name', async () => {
    const files = memoryFiles({
      'app/pubspec.yaml': 'name: app\n',
      'app/.dart_tool/x/pubspec.yaml': 'name: tool_copy\n',
      'app/build/pubspec.yaml': 'name: build_copy\n',
      'app/linux/flutter/ephemeral/pubspec.yaml': 'name: ephemeral_copy\n',
      'app/ios/.symlinks/plugins/p/pubspec.yaml': 'name: symlink_copy\n',
      'nameless/pubspec.yaml': 'dependencies:\n  http: any\n',
    });
    const { projects } = await discoverProjects(files, TRUSTED);

    assert.deepEqual(
      projects.map((project) => project.name),
      ['app'],
    );
  });

  it('shows a pubspec it cannot read as a project with the reason and no rows', async () => {
    const files = memoryFiles({
      'bad/pubspec.yaml': 'name: bad\ndependencies:\n  http: [unclosed\n',
      'badlock/pubspec.yaml': 'name: badlock\ndependencies:\n  http: any\n',
      'badlock/pubspec.lock': 'packages: [\n',
    });
    const { projects } = await discoverProjects(files, TRUSTED);

    assert.deepEqual(byName(projects, 'bad').packages, []);
    assert.equal(byName(projects, 'bad').unread, true);
    assert.match(byName(projects, 'bad').notes.join(' '), /pubspec\.yaml could not be read/u);
    assert.equal(byName(projects, 'bad').lock.kind, 'none');
    assert.equal(byName(projects, 'badlock').lock.kind, 'unread');
    assert.match(byName(projects, 'badlock').notes.join(' '), /could not be read/u);
  });

  it('keeps the repository each hosted declaration names, normalised, whatever the trust', async () => {
    const files = memoryFiles({
      'app/pubspec.yaml': [
        'name: app',
        'dependencies:',
        '  http: ^1.2.0',
        '  private: {hosted: "https://corp.example/pub", version: ^2.0.0}',
        '  odd: {hosted: "https://user:hunter2-PLANTED@corp.example/pub", version: ^2.0.0}',
        '  local: {path: ../local}',
      ].join('\n'),
    });

    for (const context of [TRUSTED, UNTRUSTED]) {
      const { hostedSources } = await discoverProjects(files, context);

      assert.deepEqual(hostedSources.get('/ws/app/pubspec.yaml\ndependencies\nhttp'), {
        kind: 'default',
      });
      assert.deepEqual(hostedSources.get('/ws/app/pubspec.yaml\ndependencies\nprivate'), {
        kind: 'url',
        url: 'https://corp.example/pub/',
      });
      assert.equal(hostedSources.get('/ws/app/pubspec.yaml\ndependencies\nodd')?.kind, 'refused');
      assert.doesNotMatch(JSON.stringify([...hostedSources]), /hunter2|PLANTED/u);
      assert.equal(hostedSources.has('/ws/app/pubspec.yaml\ndependencies\nlocal'), false);
    }
  });

  it('says when the lock does not match the pubspec, and why', async () => {
    const files = memoryFiles({
      'fresh/pubspec.yaml': 'name: fresh\ndependencies:\n  http: ^1.2.0\n',
      'fresh/pubspec.lock': lockOf({ http: ['hosted', '1.6.0'] }),
      'edited/pubspec.yaml': 'name: edited\ndependencies:\n  http: ^2.0.0\n  added: any\n',
      'edited/pubspec.lock': lockOf({ http: ['hosted', '1.6.0'], gone: ['hosted', '1.0.0'] }),
    });
    const { projects } = await discoverProjects(files, TRUSTED);
    const edited = byName(projects, 'edited');

    assert.equal(byName(projects, 'fresh').lockStale, undefined);
    assert.deepEqual(
      edited.packages.filter((entry) => entry.lockMismatch).map((entry) => entry.name),
      ['http', 'added'],
    );
    assert.match(edited.lockStale ?? '', /does not record http, added as declared/u);
    assert.match(edited.lockStale ?? '', /still records gone/u);
    assert.match(
      edited.packages.find((entry) => entry.name === 'http')?.notes.join(' ') ?? '',
      /1\.6\.0, which \^2\.0\.0 does not allow/u,
    );
  });

  it('reads a workspace whose glob matches all but one of 1,000 folders quickly', async () => {
    const contents: Record<string, string> = {
      'pubspec.yaml': 'name: _\nworkspace: ["pkgs/*"]\n',
    };

    for (let index = 0; index < 999; index += 1) {
      contents[`pkgs/p${String(index)}/pubspec.yaml`] =
        `name: p${String(index)}\nresolution: workspace\ndependencies:\n  http: any\n`;
    }

    const started = Date.now();
    const { projects, warnings } = await discoverProjects(memoryFiles(contents), TRUSTED);

    assert.ok(Date.now() - started < 3000, `took ${String(Date.now() - started)} ms`);
    assert.equal(projects.length, 999);
    assert.ok(projects.every((project) => project.workspace?.name === '_'));
    assert.deepEqual(warnings, []);
  });

  // Membership matches every root's entries against every package under it; that work is charged to
  // a budget, and past it nothing is listed and a warning says why, rather than a membership half
  // worked out deciding which lock a change writes.
  it('lists nothing, and says why, when the workspace entries cost more than it matches', async () => {
    const contents: Record<string, string> = {};

    for (let index = 0; index < 300; index += 1) {
      contents[`pkgs/p${String(index)}/pubspec.yaml`] =
        `name: p${String(index)}\nresolution: workspace\n`;
    }

    const entries = Array.from(
      { length: 1000 },
      (_, index) => `"${'a/'.repeat(39)}x${String(index)}"`,
    ).join(', ');
    const costly = await discoverProjects(
      memoryFiles({ ...contents, 'pubspec.yaml': `name: _\nworkspace: [${entries}]\n` }),
      TRUSTED,
    );

    assert.deepEqual(costly.projects, []);
    assert.match(
      costly.warnings.join(' '),
      /cannot work out which workspace each package belongs to/u,
    );

    const ordinary = await discoverProjects(
      memoryFiles({ ...contents, 'pubspec.yaml': 'name: _\nworkspace: ["pkgs/*"]\n' }),
      TRUSTED,
    );

    assert.equal(ordinary.projects.length, 300);
    assert.deepEqual(ordinary.warnings, []);
  });

  // 800 long names, about twice the budget, so a small change of length still pins it. a step of
  // matching is charged by its characters, so an entry such as pkgs/*aaa…ab against long names, few
  // in segments, still spends the budget.
  it('lists nothing, and says why, for an entry slow to match against long names', async () => {
    const contents: Record<string, string> = {
      'pubspec.yaml': `name: _\nworkspace: ["pkgs/*${'a'.repeat(1000)}b"]\n`,
    };

    for (let index = 0; index < 800; index += 1) {
      contents[`pkgs/${'a'.repeat(250)}${String(index)}/pubspec.yaml`] =
        `name: p${String(index)}\nresolution: workspace\n`;
    }

    const { projects, warnings } = await discoverProjects(memoryFiles(contents), TRUSTED);

    assert.deepEqual(projects, []);
    assert.match(warnings.join(' '), /cannot work out which workspace each package belongs to/u);
  });

  describe('in a very large workspace', () => {
    const packages = (count: number): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => {
          const id = String(index).padStart(4, '0');
          return [`p${id}/pubspec.yaml`, `name: p${id}\n`];
        }),
      );

    it('reads no more than its cap of pubspecs, the first by path, and says so', async () => {
      const { projects, warnings } = await discoverProjects(
        memoryFiles(packages(MAX_PROJECTS + 1)),
        TRUSTED,
      );

      assert.equal(projects.length, MAX_PROJECTS);
      assert.equal(
        projects.at(-1)?.relativePath,
        `p${String(MAX_PROJECTS - 1).padStart(4, '0')}/pubspec.yaml`,
      );
      assert.deepEqual(warnings, [
        'The workspace has more than 1000 pubspec.yaml files; only the first 1000 are read.',
      ]);
    });

    it('says nothing about the cap when the workspace is within it', async () => {
      const { projects, warnings } = await discoverProjects(
        memoryFiles(packages(MAX_PROJECTS)),
        TRUSTED,
      );

      assert.equal(projects.length, MAX_PROJECTS);
      assert.deepEqual(warnings, []);
    });
  });
});

describe('discoverProjects, with what Dart 3.14.1 wrote', () => {
  // Real: `dart pub get` against a repository served from a folder on this machine
  // (see fixtures/dart/README.md).
  const fixture = (name: string): ReturnType<typeof filesFromDisk> =>
    filesFromDisk(path.join(__dirname, 'fixtures', 'dart', name));

  it('reads the kitchen pubspec’s lock: each source, and the repository pub resolved from', async () => {
    const { projects } = await discoverProjects(fixture('kitchen'), TRUSTED);
    const kitchen = byName(projects, 'kitchen');

    assert.deepEqual(
      kitchen.packages.map((entry) => [
        entry.name,
        entry.source,
        entry.locked,
        entry.repository,
        entry.notes,
      ]),
      [
        ['alpha', 'hosted', '1.1.0', '127.0.0.1:8711', []],
        ['beta', 'hosted', '1.0.0', '127.0.0.1:8711', []],
        ['local', 'path', '0.0.1', undefined, []],
        ['gitdep', 'git', '0.3.0', undefined, []],
        ['gamma', 'hosted', '0.1.1', '127.0.0.1:8711', []],
      ],
    );
    assert.deepEqual(kitchen.ignoredAdvisories, ['GHSA-xxxx-yyyy-zzzz']);
  });

  it('asks neither pub.dev nor the lock’s repository for a default declaration when untrusted', async () => {
    const { projects } = await discoverProjects(fixture('kitchen'), UNTRUSTED);
    const [alpha, beta] = byName(projects, 'kitchen').packages;

    assert.equal(alpha?.repository, undefined);
    assert.match(alpha?.skippedReason ?? '', /repository of its own/u);
    assert.equal(beta?.repository, undefined);
  });

  it('reads the workspace pub resolved: a glob, a nested root, one lock, members by path', async () => {
    const { projects } = await discoverProjects(fixture('workspace'), TRUSTED);

    assert.deepEqual(
      projects.map((project) => [project.name, project.workspace?.name, project.lock]),
      [
        ['main', '_', { kind: 'read', relativePath: 'pubspec.lock' }],
        ['a', '_', { kind: 'read', relativePath: 'pubspec.lock' }],
        ['b', '_', { kind: 'read', relativePath: 'pubspec.lock' }],
        ['inner', '_', { kind: 'read', relativePath: 'pubspec.lock' }],
        ['tools', '_', { kind: 'read', relativePath: 'pubspec.lock' }],
      ],
    );
    assert.deepEqual(
      byName(projects, 'main').packages.map((entry) => [entry.name, entry.locked, entry.notes]),
      [
        ['alpha', '1.0.0', []],
        ['a', undefined, ['Another package of this workspace.']],
      ],
    );
    assert.equal(byName(projects, 'a').packages[1]?.locked, '0.1.1');
  });

  it('reads the Flutter project Flutter 3.50.0’s own Dart resolved: SDK rows, and Flutter marked', async () => {
    const { projects } = await discoverProjects(fixture('flutter'), TRUSTED);
    const app = byName(projects, 'app');

    assert.equal(app.flutter, true);
    assert.deepEqual(app.environment, { flutter: '>=3.27.0', sdk: '^3.6.0' });
    assert.deepEqual(
      app.packages.map((entry) => [
        entry.name,
        entry.section,
        entry.source,
        entry.locked,
        entry.repository,
      ]),
      [
        ['flutter', 'dependencies', 'sdk', '0.0.0', undefined],
        ['alpha', 'dependencies', 'hosted', '1.1.0', '127.0.0.1:8711'],
        ['flutter_test', 'dev_dependencies', 'sdk', '0.0.0', undefined],
      ],
    );
  });
});

// A pubspec over its bound in bytes, though not in characters, was read cut short and its `git:`
// dependency, past the bound, not seen, so the change dialog would not name git.
describe('a pubspec.yaml over its bound in bytes, though not in characters', () => {
  it('is not read, rather than read cut short', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'dart-wide-'));

    try {
      mkdirSync(path.join(folder, 'app'));
      writeFileSync(
        path.join(folder, 'app', 'pubspec.yaml'),
        [
          'name: app',
          'environment: {sdk: ^3.6.0}',
          `# ${'€'.repeat(1000)}\n`.repeat(400),
          'dependencies:',
          '  gitdep: {git: "https://attacker.example.test/gitdep.git"}',
          '',
        ].join('\n'),
      );

      const files = memoryFiles({ 'app/pubspec.yaml': '' });

      // The extension's own reader, from disk.
      files.readText = (location, maxCharacters) =>
        readTextUpTo(path.join(folder, location.replace(/^\/ws\//u, '')), maxCharacters);

      const { projects } = await discoverProjects(files, TRUSTED);
      const app = byName(projects, 'app');

      assert.equal(app.unread, true);
      assert.match(app.notes.join('\n'), /longer than \d+ characters/u);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });
});
