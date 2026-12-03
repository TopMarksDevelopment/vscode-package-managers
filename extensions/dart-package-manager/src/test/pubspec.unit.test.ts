import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseLock } from '../extension/lock';
import { parsePubspec, parsePubspecOverrides } from '../extension/pubspec';
import { YamlReadError } from '../extension/yaml';

describe('parsePubspec', () => {
  it('reads each kind of declaration from what it says', () => {
    const pubspec = parsePubspec(
      [
        'name: app',
        'environment:',
        '  sdk: ^3.6.0',
        '  flutter: ">=3.27.0"',
        'dependencies:',
        '  plain: ^1.2.0',
        '  bare:',
        '  versioned: {version: ">=1.0.0 <2.0.0"}',
        '  private:',
        '    hosted: https://corp.example/pub',
        '    version: ^2.0.0',
        '  renamed:',
        '    hosted: {name: other_name, url: "https://corp.example/pub/"}',
        '    version: 1.0.0',
        '  from_git:',
        '    git: {url: "https://user:secret@git.example/x.git", ref: main}',
        '  local: {path: ../local}',
        '  flutter: {sdk: flutter}',
        'dev_dependencies:',
        '  test: any',
        'ignored_advisories: [GHSA-xxxx-yyyy-zzzz]',
      ].join('\n'),
    );

    assert.equal(pubspec.name, 'app');
    assert.deepEqual(pubspec.environment, { flutter: '>=3.27.0', sdk: '^3.6.0' });
    assert.deepEqual(pubspec.dependencies, [
      { constraint: '^1.2.0', kind: 'hosted', name: 'plain' },
      { constraint: 'any', kind: 'hosted', name: 'bare' },
      { constraint: '>=1.0.0 <2.0.0', kind: 'hosted', name: 'versioned' },
      {
        constraint: '^2.0.0',
        hostedUrl: 'https://corp.example/pub',
        kind: 'hosted',
        name: 'private',
      },
      {
        kind: 'invalid',
        name: 'renamed',
        reason: 'Its hosted source names another package than its key, which pub cannot resolve.',
      },
      { kind: 'git', name: 'from_git' },
      { kind: 'path', name: 'local' },
      { kind: 'sdk', name: 'flutter', sdk: 'flutter' },
    ]);
    assert.deepEqual(pubspec.devDependencies, [
      { constraint: 'any', kind: 'hosted', name: 'test' },
    ]);
    assert.deepEqual(pubspec.ignoredAdvisories, ['GHSA-xxxx-yyyy-zzzz']);
    // A git URL and a path are never kept, so no user name, password or folder travels on.
    assert.ok(!JSON.stringify(pubspec).includes('secret'));
    assert.ok(!JSON.stringify(pubspec).includes('../local'));
  });

  it('names a declaration pub would refuse instead of guessing at it', () => {
    const { dependencies } = parsePubspec(
      [
        'name: app',
        'dependencies:',
        '  number: 1.0',
        '  list: [a]',
        '  two: {git: x, path: y}',
        '  unknown: {svn: x}',
        '  bad_version: {version: 1}',
        '  bad_hosted: {hosted: [x]}',
        '  bad_name: {hosted: {name: "not-valid"}}',
      ].join('\n'),
    );

    assert.deepEqual(
      dependencies.map((entry) => entry.kind),
      ['invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid'],
    );
  });

  it('skips and counts a name that is not a package name, __proto__ included', () => {
    const pubspec = parsePubspec(
      'name: app\ndependencies:\n  __proto__: ^1.0.0\n  "has-dash": any\n  "1abc": any\n  ok_name: any\n',
    );

    assert.deepEqual(
      pubspec.dependencies.map((entry) => entry.name),
      ['__proto__', 'ok_name'],
    );
    assert.match(pubspec.problems.join(' '), /2 names that are not a valid package name/u);
  });

  it('reads workspace entries, resolution and overrides', () => {
    const pubspec = parsePubspec(
      'name: _\nworkspace: [pkgs/a, "pkgs/*"]\ndependency_overrides:\n  http: 1.0.0\n',
    );

    assert.deepEqual(pubspec.workspace, ['pkgs/a', 'pkgs/*']);
    assert.deepEqual(pubspec.overrides, [{ constraint: '1.0.0', kind: 'hosted', name: 'http' }]);
    assert.equal(parsePubspec('name: a\nresolution: workspace\n').resolution, 'workspace');
  });

  it('reads at most 5,000 dependencies and 1,000 workspace entries, and says so', () => {
    const many = Array.from({ length: 6000 }, (_, index) => `  p${String(index)}: any`);
    const entries = Array.from({ length: 1200 }, (_, index) => `  - m${String(index)}`);
    const pubspec = parsePubspec(
      `name: a\ndependencies:\n${many.join('\n')}\nworkspace:\n${entries.join('\n')}\n`,
    );

    assert.equal(pubspec.dependencies.length, 5000);
    assert.equal(pubspec.workspace?.length, 1000);
    assert.match(pubspec.problems.join(' '), /more than 5000 entries/u);
    assert.match(pubspec.problems.join(' '), /more than 1000 entries/u);
  });

  it('reads a file that is not a mapping as one that declares nothing', () => {
    assert.deepEqual(parsePubspec('- a\n').dependencies, []);
    assert.equal(parsePubspec('').name, undefined);
  });

  it('throws a read error for text that is not YAML, and for a file over 1 MB', () => {
    assert.throws(() => parsePubspec('name: [a\n'), YamlReadError);
    assert.throws(() => parsePubspec(`name: ${'a'.repeat(1024 * 1024)}`), YamlReadError);
  });
});

describe('parsePubspecOverrides', () => {
  it('reads dependency_overrides, workspace and resolution, and names any other key', () => {
    const overrides = parsePubspecOverrides(
      'dependency_overrides:\n  http: {path: ../http}\nresolution: workspace\ndependencies:\n  x: any\n',
    );

    assert.deepEqual(overrides.overrides, [{ kind: 'path', name: 'http' }]);
    assert.equal(overrides.resolution, 'workspace');
    assert.match(overrides.problems.join(' '), /pub refuses the file/u);
  });

  it('reads an empty file as changing nothing', () => {
    assert.deepEqual(parsePubspecOverrides(''), { problems: [] });
  });
});

describe('parseLock', () => {
  it('reads each package’s version, source, repository and kind of dependency', () => {
    const lock = parseLock(
      [
        '# Generated by pub',
        'packages:',
        '  http:',
        '    dependency: "direct main"',
        '    description:',
        '      name: http',
        '      sha256: "0000"',
        '      url: "https://pub.dev"',
        '    source: hosted',
        '    version: "1.6.0"',
        '  local:',
        '    dependency: "direct main"',
        '    description: {path: "../local", relative: true}',
        '    source: path',
        '    version: "0.0.1"',
        '  flutter:',
        '    dependency: "direct main"',
        '    description: flutter',
        '    source: sdk',
        '    version: "0.0.0"',
        'sdks:',
        '  dart: ">=3.6.0 <4.0.0"',
        '  flutter: ">=3.27.0"',
      ].join('\n'),
    );

    assert.deepEqual(lock.packages.get('http'), {
      dependency: 'direct main',
      hostedUrl: 'https://pub.dev',
      source: 'hosted',
      version: '1.6.0',
    });
    assert.deepEqual(lock.packages.get('local'), {
      dependency: 'direct main',
      source: 'path',
      version: '0.0.1',
    });
    assert.equal(lock.packages.get('flutter')?.source, 'sdk');
    assert.deepEqual(lock.sdks, { dart: '>=3.6.0 <4.0.0', flutter: '>=3.27.0' });
    assert.deepEqual(lock.problems, []);
  });

  it('skips and counts an entry it cannot read, rather than guessing', () => {
    const lock = parseLock(
      [
        'packages:',
        '  no_version: {source: hosted}',
        '  bad_version: {source: hosted, version: "1.2"}',
        '  bad_source: {source: svn, version: "1.0.0"}',
        '  "bad-name": {source: hosted, version: "1.0.0"}',
        '  __proto__: {source: hosted, version: "1.0.0"}',
      ].join('\n'),
    );

    assert.deepEqual([...lock.packages.keys()], ['__proto__']);
    assert.match(lock.problems.join(' '), /4 entries this view cannot read/u);
  });

  it('reads a lock of 10,000 entries quickly, and no more', () => {
    const entry = (index: number): string =>
      `  p${String(index)}:\n    dependency: transitive\n    description:\n      name: p${String(index)}\n      sha256: "${'0'.repeat(64)}"\n      url: "https://pub.dev"\n    source: hosted\n    version: "1.0.${String(index)}"`;
    const text = `packages:\n${Array.from({ length: 10_001 }, (_, index) => entry(index)).join('\n')}\n`;

    assertFast(
      'large lock',
      () => {
        const lock = parseLock(text);

        assert.equal(lock.packages.size, 10_000);
        assert.match(lock.problems.join(' '), /more than 10000 packages/u);
      },
      3000,
    );
  });
});
