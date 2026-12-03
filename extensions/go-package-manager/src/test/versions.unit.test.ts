import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { isValidVersion } from '../shared/names';
import {
  compareVersions,
  isIncompatible,
  isPrerelease,
  isPseudoVersion,
  parseVersion,
  pseudoVersionTime,
} from '../extension/versions';

describe('versions', () => {
  it('orders versions as Go sorted them (go list -m -versions)', () => {
    const sorted = [
      'v0.0.1',
      'v0.1.0',
      'v1.0.0-1',
      'v1.0.0-a-b',
      'v1.0.0-alpha',
      'v1.0.0-alpha.1',
      'v1.0.0-alpha.beta',
      'v1.0.0-beta',
      'v1.0.0-beta.2',
      'v1.0.0-beta.11',
      'v1.0.0-rc.1',
      'v1.0.0',
      'v1.0.1',
      'v1.2.0',
      'v1.9.9',
      'v1.10.0',
      'v2.0.0+incompatible',
    ];

    for (let index = 0; index + 1 < sorted.length; index++) {
      const lower = sorted[index] ?? '';
      const higher = sorted[index + 1] ?? '';
      assert.equal(compareVersions(lower, higher), -1, `${lower} < ${higher}`);
      assert.equal(compareVersions(higher, lower), 1, `${higher} > ${lower}`);
      assert.equal(compareVersions(lower, lower), 0, lower);
    }
  });

  it('ignores build metadata, +incompatible included, as semantic versioning says', () => {
    assert.equal(compareVersions('v1.0.0', 'v1.0.0+build.5'), 0);
    assert.equal(compareVersions('v2.0.0+incompatible', 'v2.0.0'), 0);
    assert.equal(compareVersions('v1.0.0+a', 'v1.0.0+b'), 0);
  });

  it('compares numbers as numbers, however long, without losing precision', () => {
    assert.equal(compareVersions('v1.9.0', 'v1.10.0'), -1);
    assert.equal(compareVersions('v1.0.0-9', 'v1.0.0-10'), -1);
    assert.equal(compareVersions('v1.0.0-99999999999999999999', 'v1.0.0-99999999999999999998'), 1);
  });

  it('says what a version is', () => {
    assert.equal(isPrerelease('v1.0.0-rc.1'), true);
    assert.equal(isPrerelease('v1.0.0'), false);
    assert.equal(isPrerelease('v1.0.0+build'), false);
    assert.equal(isIncompatible('v2.0.0+incompatible'), true);
    assert.equal(isIncompatible('v2.0.0'), false);
  });

  it('knows a pseudo-version in each of the three forms Go writes', () => {
    assert.equal(isPseudoVersion('v0.0.0-20240102030405-abcdef123456'), true);
    assert.equal(isPseudoVersion('v1.0.1-0.20240102030405-abcdef123456'), true);
    assert.equal(isPseudoVersion('v1.2.4-pre.0.20240102030405-abcdef123456'), true);
    assert.equal(isPseudoVersion('v1.0.0-20240102030405-abcdef123456'), true);
    assert.equal(isPseudoVersion('v1.2.3-20240102030405-abcdef123456'), false);
    assert.equal(isPseudoVersion('v0.0.0-2024010203040-abcdef123456'), false);
    assert.equal(isPseudoVersion('v1.0.0-rc.1'), false);
    assert.equal(isPseudoVersion('v1.0.0'), false);
    assert.equal(isPseudoVersion('not a version'), false);
  });

  it('reads the commit time a pseudo-version names, in UTC, in each of its forms', () => {
    const at = Date.UTC(2024, 0, 2, 3, 4, 5);

    assert.equal(pseudoVersionTime('v0.0.0-20240102030405-abcdef123456'), at);
    assert.equal(pseudoVersionTime('v1.0.1-0.20240102030405-abcdef123456'), at);
    assert.equal(pseudoVersionTime('v1.2.4-pre.0.20240102030405-abcdef123456'), at);
    assert.equal(pseudoVersionTime('v2.0.0-20240102030405-abcdef123456+incompatible'), at);
  });

  it('has no commit time for what is not a pseudo-version, or names a time that never was', () => {
    assert.equal(pseudoVersionTime('v1.0.0'), undefined);
    assert.equal(pseudoVersionTime('v1.0.0-rc.1'), undefined);
    assert.equal(pseudoVersionTime('not a version'), undefined);
    // Month 13, February 30th and the 25th hour are not times, whatever the digits.
    assert.equal(pseudoVersionTime('v0.0.0-20241302030405-abcdef123456'), undefined);
    assert.equal(pseudoVersionTime('v0.0.0-20240230030405-abcdef123456'), undefined);
    assert.equal(pseudoVersionTime('v0.0.0-20240102250405-abcdef123456'), undefined);
  });

  it('parses only what is a version', () => {
    assert.deepEqual(parseVersion('v1.2.3-rc.1+x'), {
      build: 'x',
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['rc', '1'],
    });
    assert.equal(parseVersion('v1.2'), undefined);
    assert.equal(parseVersion(''), undefined);
  });

  it('compares a long hostile version without taking longer than its length allows', () => {
    const hostile = `v1.0.0-${'1.'.repeat(60)}1`;
    const started = Date.now();

    for (let index = 0; index < 2000; index++) {
      compareVersions(hostile, hostile);
    }

    assert.ok(Date.now() - started < 2000);
  });

  it('agrees with the order and the choice of tags that Go itself made', () => {
    // fixtures/go/versions.json is `go list -m -versions` over 29 tags, shuffled (see
    // support/captureFixtures.ts). Go dropped the pseudo-versions and the tags that are not
    // versions, and kept two shorthands (`v1`, `v1.2`) that no command can take.
    const { input, sorted } = JSON.parse(
      readFileSync(path.join(__dirname, 'fixtures', 'go', 'versions.json'), 'utf8'),
    ) as { input: string[]; sorted: string[] };
    const listed = input.filter((tag) => isValidVersion(tag) && !isPseudoVersion(tag));
    const goes = sorted.filter((tag) => isValidVersion(tag));

    assert.deepEqual(
      [...listed].sort((left, right) => compareVersions(left, right)).map(strip),
      goes.map(strip),
    );
    assert.equal(
      sorted.filter((tag) => !isValidVersion(tag)).join(' '),
      'v1 v1.2',
      'Go kept only the two shorthands that are not versions',
    );
  });
});

/** `v1.0.0` and `v1.0.0+build.5` are equal, and a stable sort keeps either first. */
function strip(version: string): string {
  return version.replace(/\+.*$/u, '');
}
