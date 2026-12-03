import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parseLock } from '../extension/lock';
import { isPlatformRequirement, parseManifest } from '../extension/manifest';

const FIXTURES = path.join(__dirname, 'fixtures');

describe('parseManifest', () => {
  it('reads require and require-dev, and sets platform requirements apart from packages', () => {
    const manifest = parseManifest(
      JSON.stringify({
        name: 'acme/app',
        require: { php: '^8.1', 'ext-mbstring': '*', 'Monolog/Monolog': '^3.0' },
        'require-dev': {
          'phpunit/phpunit': '^10.0',
          'lib-curl': '*',
          'composer-runtime-api': '^2',
        },
      }),
    );

    assert.equal(manifest.name, 'acme/app');
    assert.deepEqual(manifest.dependencies, [
      { constraint: '^3.0', kind: 'runtime', name: 'monolog/monolog' },
      { constraint: '^10.0', kind: 'development', name: 'phpunit/phpunit' },
    ]);
    assert.deepEqual(
      manifest.platform.map((entry) => entry.name),
      ['php', 'ext-mbstring', 'lib-curl', 'composer-runtime-api'],
    );
  });

  it('keeps a package declared in both sections as two dependencies', () => {
    const manifest = parseManifest(
      JSON.stringify({ require: { 'a/b': '^1.0' }, 'require-dev': { 'a/b': '^1.0' } }),
    );

    assert.deepEqual(
      manifest.dependencies.map((entry) => entry.kind),
      ['runtime', 'development'],
    );
  });

  it('ignores constraints that are not text and a byte order mark', () => {
    const manifest = parseManifest(
      `${String.fromCharCode(0xfeff)}${JSON.stringify({ require: { 'a/b': 1, 'c/d': '*' } })}`,
    );

    assert.deepEqual(
      manifest.dependencies.map((entry) => entry.name),
      ['c/d'],
    );
  });

  it('recognises platform names the way Composer does', () => {
    for (const name of [
      'php',
      'php-64bit',
      'php-zts',
      'hhvm',
      'ext-json',
      'lib-icu-uc',
      'composer',
      'composer-plugin-api',
    ]) {
      assert.equal(isPlatformRequirement(name), true, name);
    }

    for (const name of [
      'php-parser/php-parser',
      'ext/json',
      'phpunit/phpunit',
      'composer/composer',
    ]) {
      assert.equal(isPlatformRequirement(name), false, name);
    }
  });

  it('throws a readable error for text that is not a JSON object', () => {
    assert.throws(() => parseManifest('[]'), /top level is not an object/u);
    assert.throws(() => parseManifest('{'), SyntaxError);
  });

  describe('repositories', () => {
    const repositories = (value: unknown): ReturnType<typeof parseManifest> =>
      parseManifest(JSON.stringify({ repositories: value }));

    it('declares none when none are written', () => {
      assert.deepEqual(parseManifest('{}').repositories, []);
    });

    it('keeps what a repository declares, in order, in either of the shapes Composer accepts', () => {
      const entries = [
        { type: 'vcs', url: 'https://github.com/acme/a' },
        { type: 'composer', url: 'https://repo.acme.test' },
      ];
      const types = (manifest: ReturnType<typeof parseManifest>): unknown[] =>
        manifest.repositories.map((entry) => entry.kind === 'add' && entry.repository.type);

      assert.deepEqual(types(repositories(entries)), ['vcs', 'composer']);
      assert.deepEqual(types(repositories({ first: entries[0], second: entries[1] })), [
        'vcs',
        'composer',
      ]);
    });

    it('does not quote the manifest when it cannot be parsed, which could hold an address', () => {
      assert.throws(
        () => parseManifest('{"repositories": [{"url": "https://user:hunter2@x.test"} oops]}'),
        (error: Error) => !/hunter2|user:/u.test(error.message),
      );
    });
  });
});

describe('parseLock', () => {
  it('reads packages and packages-dev from a lockfile Composer wrote', () => {
    const lock = parseLock(readFileSync(path.join(FIXTURES, 'app', 'composer.lock'), 'utf8'));

    assert.deepEqual(
      [...(lock?.entries() ?? [])].map(([name, entry]) => [name, entry.version, entry.local]),
      [
        ['monolog/monolog', '3.12.1', false],
        ['psr/log', '3.0.2', false],
        ['psr/container', '2.0.2', false],
      ],
    );
    assert.ok(lock?.get('monolog/monolog')?.description);
  });

  it('records abandonment, aliases and local paths', () => {
    const lock = parseLock(
      JSON.stringify({
        aliases: [{ package: 'A/Aliased', version: 'dev-main', alias: '1.0.0' }],
        packages: [
          { name: 'a/old', version: '1.0.0', abandoned: 'a/new' },
          { name: 'a/dead', version: '1.0.0', abandoned: true },
          { name: 'a/aliased', version: 'dev-main' },
          { name: 'a/local', version: '1.0.0', dist: { type: 'path' } },
        ],
        'packages-dev': [],
      }),
    );

    assert.equal(lock?.get('a/old')?.abandoned, 'a/new');
    assert.equal(lock?.get('a/dead')?.abandoned, true);
    assert.equal(lock?.get('a/aliased')?.aliased, true);
    assert.equal(lock?.get('a/local')?.local, true);
    assert.equal(lock?.get('a/old')?.aliased, false);
  });

  it('refuses text that is not a lockfile, and skips entries without a name and version', () => {
    assert.equal(parseLock('{'), undefined);
    assert.equal(parseLock('[]'), undefined);
    assert.equal(parseLock('"x"'), undefined);
    assert.equal(
      parseLock(JSON.stringify({ packages: [{ name: 'a/b' }, 3, { version: '1.0.0' }] }))?.size,
      0,
    );
  });
});
