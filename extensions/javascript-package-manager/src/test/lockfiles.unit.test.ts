import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { readLockfile, resolvedFromPackageLock } from '../extension/lockfiles';
import type { LockfileReader } from '../extension/lockfiles';
import { readIndentedYaml } from '../extension/lockfiles/indentedYaml';
import { plainVersion } from '../extension/lockfiles/pnpmLock';
import type { PackageManagerName } from '../shared/model';

const FIXTURES = path.join(__dirname, 'fixtures', 'lockfiles');

/**
 * Lockfiles written by the real tools for the two manifests in `fixtures/lockfiles`: a root that
 * asks for `ms@^2.1.3`, an alias, a dev dependency and an optional one, and a workspace `web` that
 * pins `ms@2.0.0` (so its copy differs from the root's) and asks for `debug@^4.3.4`.
 */
const REAL: readonly (readonly [string, PackageManagerName, string])[] = [
  ['package-lock.json', 'npm', 'npm/package-lock.json'],
  ['pnpm-lock.yaml (lockfile 9)', 'pnpm', 'pnpm/pnpm-lock.yaml'],
  ['yarn.lock (classic)', 'yarn', 'yarn-classic/yarn.lock'],
  ['yarn.lock (Berry)', 'yarn', 'yarn-berry/yarn.lock'],
  ['bun.lock', 'bun', 'bun/bun.lock'],
];

const open = (file: string, manager: PackageManagerName, eol = '\n'): LockfileReader => {
  const text = readFileSync(path.join(FIXTURES, file), 'utf8').replaceAll('\n', eol);
  const reader = readLockfile(manager, text);
  assert.ok(reader, `${file} could not be read`);
  return reader;
};

describe('the lockfile readers, on lockfiles written by the real tools', () => {
  for (const [label, manager, file] of REAL) {
    describe(label, () => {
      it('gives the version installed for each direct dependency of the root project', () => {
        const lock = open(file, manager);

        assert.equal(lock.resolve('', 'ms', '^2.1.3'), '2.1.3');
        assert.equal(lock.resolve('', 'is-odd', '^3.0.1'), '3.0.1');
        assert.equal(lock.resolve('', 'left-pad', '^1.3.0'), '1.3.0');
      });

      it('gives a workspace its own copy where it differs from the root, and a hoisted one where not', () => {
        const lock = open(file, manager);

        assert.equal(lock.resolve('packages/web', 'ms', '2.0.0'), '2.0.0');
        assert.equal(lock.resolve('packages/web', 'debug', '^4.3.4'), '4.4.3');
      });

      it('gives the version an alias resolved to', () => {
        assert.equal(open(file, manager).resolve('', 'ms-alias', 'npm:ms@^2.1.0'), '2.1.3');
      });

      it('says nothing of a package the project does not depend on', () => {
        assert.equal(open(file, manager).resolve('', 'react', '^18.0.0'), undefined);
      });

      it('reads the same lockfile with Windows line endings', () => {
        assert.equal(open(file, manager, '\r\n').resolve('', 'is-odd', '^3.0.1'), '3.0.1');
      });

      it('does not mistake an Object.prototype member for a package', () => {
        const lock = open(file, manager);

        for (const name of ['__proto__', 'constructor', 'hasOwnProperty', 'toString']) {
          assert.equal(lock.resolve('', name, '^1.0.0'), undefined, name);
          assert.equal(lock.resolve('packages/web', name, '^1.0.0'), undefined, name);
        }
      });
    });
  }

  it('leaves out what a lockfile made for another range says, for the formats keyed by one', () => {
    assert.equal(open('pnpm/pnpm-lock.yaml', 'pnpm').resolve('', 'ms', '^2.0.0'), undefined);
    assert.equal(open('yarn-classic/yarn.lock', 'yarn').resolve('', 'ms', '^2.0.0'), undefined);
    assert.equal(open('yarn-berry/yarn.lock', 'yarn').resolve('', 'ms', '^2.0.0'), undefined);
  });
});

describe('readLockfile', () => {
  it('reads nothing from text that is not that lockfile', () => {
    const cases: readonly (readonly [PackageManagerName, string])[] = [
      ['npm', '{not json'],
      ['pnpm', 'this is not a lockfile\n\tat all'],
      ['pnpm', ''],
      ['yarn', ''],
      ['yarn', 'nonsense'],
      ['bun', '{not json'],
      ['bun', '{"workspaces": 5, "packages": []}'],
    ];

    for (const [manager, text] of cases) {
      assert.equal(readLockfile(manager, text), undefined, `${manager}: ${text}`);
    }
  });

  it('does not read a lockfile too big to be worth the time', () => {
    assert.equal(readLockfile('npm', ' '.repeat(50_000_001)), undefined);
  });
});

describe('the pnpm lockfile shapes older than the one the real tool wrote above', () => {
  it('reads lockfile 5, which keeps what a project asked for apart from what it got', () => {
    const lock = readLockfile(
      'pnpm',
      [
        'lockfileVersion: 5.4',
        '',
        'importers:',
        '',
        '  .:',
        '    specifiers:',
        '      lodash: ^4.17.0',
        '      react-dom: ^18.0.0',
        '    dependencies:',
        '      lodash: 4.17.21',
        '      react-dom: 18.2.0_react@18.2.0',
        '',
        'packages:',
        '',
        '  /lodash/4.17.21:',
        '    resolution: {integrity: sha512-x}',
      ].join('\n'),
    );

    assert.equal(lock?.resolve('', 'lodash', '^4.17.0'), '4.17.21');
    assert.equal(lock?.resolve('', 'react-dom', '^18.0.0'), '18.2.0');
    assert.equal(lock?.resolve('', 'lodash', '^3.0.0'), undefined);
  });

  it('reads a workspace of one project, which has no importers', () => {
    const lock = readLockfile(
      'pnpm',
      [
        "lockfileVersion: '6.0'",
        '',
        'dependencies:',
        '  lodash:',
        '    specifier: ^4.17.0',
        '    version: 4.17.21',
        '',
        'devDependencies:',
        "  '@types/node':",
        '    specifier: ^20.0.0',
        '    version: 20.1.0(typescript@5.0.0)',
      ].join('\n'),
    );

    assert.equal(lock?.resolve('', 'lodash', '^4.17.0'), '4.17.21');
    assert.equal(lock?.resolve('', '@types/node', '^20.0.0'), '20.1.0');
  });

  it('strips the peers a copy was resolved with, and an alias to the name it points at', () => {
    assert.equal(plainVersion('18.2.0(react@18.2.0)(x@1.0.0)'), '18.2.0');
    assert.equal(plainVersion('18.2.0_react@18.2.0'), '18.2.0');
    assert.equal(plainVersion('ms@2.1.3'), '2.1.3');
    assert.equal(plainVersion('/ms@2.1.3'), '2.1.3');
    assert.equal(plainVersion('@scope/real@1.2.3(peer@2.0.0)'), '1.2.3');
    assert.equal(plainVersion('link:../local'), 'link:../local');
  });
});

describe('the bun lockfile', () => {
  it('keeps a comma inside a string, and reads the lockfile around it', () => {
    const lock = readLockfile(
      'bun',
      '{"workspaces":{"":{"name":"root",},},"packages":{"x,]":["x@1.0.0",],},}',
    );

    assert.equal(lock?.resolve('', 'x,]', '^1.0.0'), '1.0.0');
  });
});

describe('resolvedFromPackageLock', () => {
  const lock = {
    packages: {
      'node_modules/lodash': { version: '4.17.20' },
      'packages/web/node_modules/lodash': { version: '4.17.21' },
      'node_modules/react': { version: '18.2.0' },
    },
  };

  it('prefers the nearest node_modules over a hoisted copy', () => {
    assert.equal(resolvedFromPackageLock(lock, 'packages/web', 'lodash'), '4.17.21');
  });

  it('falls back to the hoisted copy at the lockfile root', () => {
    assert.equal(resolvedFromPackageLock(lock, 'packages/web', 'react'), '18.2.0');
    assert.equal(resolvedFromPackageLock(lock, '', 'lodash'), '4.17.20');
  });

  it('returns nothing for a missing package or a malformed lockfile', () => {
    assert.equal(resolvedFromPackageLock(lock, '', 'missing'), undefined);
    assert.equal(resolvedFromPackageLock(null, '', 'lodash'), undefined);
    assert.equal(resolvedFromPackageLock({ packages: 5 }, '', 'lodash'), undefined);
  });
});

describe('readIndentedYaml', () => {
  const read = (lines: string[], options = { depth: 4 }) =>
    readIndentedYaml(lines.join('\n'), options);

  it('reads nested mappings with plain and quoted keys and values', () => {
    const tree = read([
      'a:',
      "  'it''s: here': 'x # y'",
      '  "q\\"uoted": "v"',
      '  plain: value # a comment',
      '  flow: {a: 1}',
    ]);
    const a = tree.children.get('a')?.children;

    assert.equal(a?.get("it's: here")?.value, 'x # y');
    assert.equal(a?.get('q"uoted')?.value, 'v');
    assert.equal(a?.get('plain')?.value, 'value');
    assert.equal(a?.get('flow')?.value, '{a: 1}');
  });

  it('keeps no deeper than asked, and only the top-level keys asked for', () => {
    const tree = read(['keep:', '  one:', '    two:', '      three: x', 'drop:', '  one: y'], {
      depth: 2,
    });

    assert.deepEqual([...tree.children.keys()], ['keep', 'drop']);
    assert.equal(tree.children.get('keep')?.children.get('one')?.children.size, 0);

    const only = readIndentedYaml('keep:\n  one: x\ndrop:\n  one: y', {
      depth: 2,
      topLevel: new Set(['keep']),
    });

    assert.deepEqual([...only.children.keys()], ['keep']);
  });

  it('skips comments, list items, tab-indented lines and lines that are not entries', () => {
    const tree = read([
      '# comment',
      'a:',
      '  - item: 1',
      '  -',
      '\tb: tab',
      '  not an entry',
      '  c: d',
    ]);

    assert.deepEqual([...(tree.children.get('a')?.children.keys() ?? [])], ['c']);
  });

  it('does not follow an anchor, an alias or a tag, which it reads as text', () => {
    const tree = read(['a: &anchor', '  b: 1', 'c: *anchor', 'd: !!binary x']);

    assert.equal(tree.children.get('c')?.value, '*anchor');
    assert.equal(tree.children.get('d')?.value, '!!binary x');
  });

  it('reads a value that stops before a comment, and one that only holds a hash', () => {
    const tree = read([
      'a:',
      '  one: 1.0.0 # note',
      '  two: 1.0.0   \t # note',
      '  three: 1.0.0#not-a-comment',
      '  five: a   b',
    ]);
    const a = tree.children.get('a')?.children;

    assert.equal(a?.get('one')?.value, '1.0.0');
    assert.equal(a?.get('two')?.value, '1.0.0');
    assert.equal(a?.get('three')?.value, '1.0.0#not-a-comment');
    assert.equal(a?.get('five')?.value, 'a   b');
  });

  it('reads a line in time that does not grow with the white space in it', () => {
    // A lockfile is the repository’s, and a long run of white space is all it takes.
    const spaces = ' '.repeat(40_000);

    assertFast('a value', () => read(['a:', `  b: x${spaces}y`]));
    assertFast('a value with a quote', () => read(['a:', `  b: 'x${spaces}y`, '  c: d']));
    assertFast('a key', () => read([`a${spaces}b: c`, `  d${spaces}e:`]));
    assertFast('a descriptor list', () =>
      readLockfile('yarn', `a@1,${spaces}b@2:\n  version "1"\n`),
    );
  });

  it('is one pass: a very large lockfile of nothing is read at once', () => {
    const started = Date.now();
    readIndentedYaml('a:\n  b: c\n'.repeat(200_000), { depth: 2 });

    assert.ok(Date.now() - started < 5000);
  });
});
