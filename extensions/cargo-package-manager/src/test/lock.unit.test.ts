import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { lockedVersion, MAX_LOCK_CHARACTERS, parseLock } from '../extension/lock';
import type { CargoLock } from '../extension/lock';

/** Written by `cargo generate-lockfile` (Cargo 1.97.0) for the fixture workspace: real. */
const REAL = readFileSync(path.join(__dirname, 'fixtures', 'workspace', 'Cargo.lock'), 'utf8');

function read(text: string): CargoLock {
  const lock = parseLock(text);
  assert.equal(lock.kind, 'read', lock.kind === 'unread' ? lock.reason : '');
  return lock as CargoLock;
}

describe('parseLock', () => {
  it('reads the version 4 lockfile Cargo wrote, each package with its source and dependencies', () => {
    const lock = read(REAL);

    assert.equal(lock.version, 4);
    assert.deepEqual(
      lock.packages.map((entry) => `${entry.name} ${entry.version} ${entry.source}`),
      [
        'a 0.1.0 path',
        'b 0.1.0 path',
        'c 0.1.0 path',
        'log 0.3.9 crates-io',
        'log 0.4.34 crates-io',
        'proc-macro2 1.0.107 crates-io',
        'quote 1.0.47 crates-io',
        'serde 1.0.229 crates-io',
        'serde_core 1.0.229 crates-io',
        'serde_derive 1.0.229 crates-io',
        'syn 3.0.9 crates-io',
        'unicode-ident 1.0.27 crates-io',
      ],
    );
    assert.deepEqual(lock.packages[1]?.dependencies, [
      { name: 'log', version: '0.3.9' },
      { name: 'log', version: '0.4.34' },
    ]);
  });

  // Synthetic: the same file with the version line Cargo writes for a project whose rust-version is
  // older than 1.78. Version 4 changed only how a git source's address is encoded, which is not read.
  it('reads version 3 the same way', () => {
    assert.equal(read(REAL.replace('version = 4', 'version = 3')).version, 3);
  });

  it('refuses a version it does not know, and the formats before version 3, never guessing', () => {
    for (const [text, reason] of [
      [REAL.replace('version = 4', 'version = 5'), /version 5, newer than this view reads/u],
      [REAL.replace('version = 4\n', ''), /older than version 3/u],
      [REAL.replace('version = 4', 'version = "4"'), /older than version 3/u],
    ] as const) {
      const lock = parseLock(text);

      assert.equal(lock.kind, 'unread');
      assert.match(lock.kind === 'unread' ? lock.reason : '', reason);
    }
  });

  it('refuses text that is not TOML, or is over the limit, without quoting it', () => {
    const secret = 'sparse+https://user:s3cr3t-planted@registry.example.test/';
    const broken = parseLock(`version = 4\n[[package]]\nsource = "${secret}`);
    const large = parseLock(`version = 4\n# ${'x'.repeat(MAX_LOCK_CHARACTERS)}`);

    assert.equal(broken.kind, 'unread');
    assert.doesNotMatch(JSON.stringify(broken), /s3cr3t/u);
    assert.match(large.kind === 'unread' ? large.reason : '', /longer than \d+ characters/u);
  });

  it('keeps only the kind of a source, never its address', () => {
    const lock = read(
      [
        'version = 4',
        '[[package]]',
        'name = "a"',
        'version = "1.0.0"',
        'source = "sparse+https://user:s3cr3t-planted@registry.example.test/"',
        '[[package]]',
        'name = "b"',
        'version = "1.0.0"',
        'source = "git+https://user:s3cr3t-planted@example.test/b.git#abc"',
        '[[package]]',
        'name = "c"',
        'version = "1.0.0"',
        'source = "sparse+https://index.crates.io/"',
      ].join('\n'),
    );

    assert.deepEqual(
      lock.packages.map((entry) => entry.source),
      ['registry', 'git', 'crates-io'],
    );
    assert.doesNotMatch(JSON.stringify(lock), /s3cr3t/u);
  });

  it('skips an entry it cannot read and keeps a "__proto__" name as a name', () => {
    const lock = read(
      'version = 4\n[[package]]\nname = 1\n[[package]]\nname = "__proto__"\nversion = "1.0.0"\ndependencies = [7, "x 1.0.0 extra words here"]',
    );

    assert.deepEqual(lock.packages, [
      { dependencies: [], name: '__proto__', source: 'path', version: '1.0.0' },
    ]);
  });

  it('reads a large lockfile in time that grows with it', () => {
    const text = `version = 4\n${Array.from(
      { length: 20_000 },
      (_, index) =>
        `[[package]]\nname = "c${String(index)}"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\ndependencies = ["a", "b 1.0.0"]`,
    ).join('\n')}`;

    assertFast('many packages', () => read(text), 1000);
  });

  it('finds a version quickly in a lock that names one crate many times', () => {
    const text = `version = 4\n[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = ["x 1.0.0"]\n${Array.from(
      { length: 20_000 },
      (_, index) => `[[package]]\nname = "x"\nversion = "1.0.${String(index)}"`,
    ).join('\n')}`;
    const lock = read(text);

    assertFast('one name', () => {
      for (let index = 0; index < 1000; index += 1) {
        lockedVersion(lock, 'app', 'x', '1');
      }
    });
  });
});

describe('lockedVersion', () => {
  const lock = read(REAL);

  it('finds the version a member took, by the member and the crate, never by name alone', () => {
    assert.deepEqual(lockedVersion(lock, 'a', 'serde', '1'), { version: '1.0.229' });
    // A renamed dependency is locked under the real crate's name.
    assert.deepEqual(lockedVersion(lock, 'a', 'log', '0.4'), { version: '0.4.34' });
    assert.deepEqual(lockedVersion(lock, 'c', 'serde', '1.0.100'), { version: '1.0.229' });
  });

  it('tells two incompatible versions of one crate apart by the requirement', () => {
    assert.deepEqual(lockedVersion(lock, 'b', 'log', '0.3'), { version: '0.3.9' });
    assert.deepEqual(lockedVersion(lock, 'b', 'log', '0.4'), { version: '0.4.34' });
  });

  it('reads the requirement as Cargo does, not as a caret only', () => {
    assert.deepEqual(lockedVersion(lock, 'b', 'log', '~0.3'), { version: '0.3.9' });
    assert.deepEqual(lockedVersion(lock, 'b', 'log', '=0.4.34'), { version: '0.4.34' });
    assert.deepEqual(lockedVersion(lock, 'b', 'log', '>=0.4, <0.5'), { version: '0.4.34' });
  });

  it('says why when it cannot tell, and does not pick one', () => {
    const reasonOf = (found: ReturnType<typeof lockedVersion>): string =>
      'reason' in found ? found.reason : `picked ${found.version}`;

    assert.match(reasonOf(lockedVersion(lock, 'b', 'log', '>=0.3')), /two versions/u);
    assert.match(reasonOf(lockedVersion(lock, 'b', 'log', '1')), /two versions/u);
    assert.match(reasonOf(lockedVersion(lock, 'b', 'log', 'banana')), /two versions/u);
    assert.match(reasonOf(lockedVersion(lock, 'a', 'rand', '0.8')), /does not list rand/u);
    assert.match(reasonOf(lockedVersion(lock, 'nobody', 'serde', '1')), /does not list nobody/u);
  });
});
