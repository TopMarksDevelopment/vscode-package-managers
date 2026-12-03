import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { isValidVersion } from '../shared/names';
import {
  compareVersions,
  isPrerelease,
  normalizeVersion,
  parseVersion,
} from '../extension/versions';
import { VERSION_TEXTS } from './support/versionCases';

/** What `packaging` said of each text (see `support/captureVersions.ts`). */
const CAPTURED = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'python', 'versions.json'), 'utf8'),
) as {
  /** Normalised versions, lowest first; versions `packaging` calls equal share a group. */
  readonly order: readonly (readonly string[])[];
  readonly packaging: string;
  readonly versions: readonly {
    readonly invalid?: true;
    readonly normalized?: string;
    readonly prerelease?: boolean;
    readonly text: string;
  }[];
};

describe(`PEP 440 versions, against what packaging ${CAPTURED.packaging} said`, () => {
  it('holds an answer for every text the cases name', () => {
    assert.deepEqual(
      CAPTURED.versions.map((entry) => entry.text),
      VERSION_TEXTS,
    );
    assert.ok(CAPTURED.versions.filter((entry) => entry.invalid).length >= 20);
    assert.ok(CAPTURED.order.some((group) => group.length > 1));
  });

  it('normalises every version as packaging does, and refuses what it refuses', () => {
    const different = CAPTURED.versions
      .map((entry) => ({ entry, ours: normalizeVersion(entry.text) }))
      .filter(({ entry, ours }) => ours !== entry.normalized)
      .map(
        ({ entry, ours }) =>
          `${JSON.stringify(entry.text)}: packaging ${String(entry.normalized)} | here ${String(ours)}`,
      );

    assert.deepEqual(different, []);
  });

  it('says which are pre-releases as packaging does', () => {
    for (const entry of CAPTURED.versions) {
      if (entry.normalized !== undefined) {
        assert.equal(isPrerelease(entry.text), entry.prerelease, entry.text);
      }
    }
  });

  it('orders them as packaging does, with equal versions equal', () => {
    const flat = CAPTURED.order.flatMap((group, rank) =>
      group.map((version) => ({ rank, version })),
    );

    for (const left of flat) {
      for (const right of flat) {
        assert.equal(
          compareVersions(left.version, right.version),
          Math.sign(left.rank - right.rank),
          `${left.version} against ${right.version}`,
        );
      }
    }
  });

  it('accepts the normalised spelling of each as one a message or a command may carry', () => {
    for (const entry of CAPTURED.versions) {
      if (entry.normalized !== undefined) {
        assert.equal(isValidVersion(entry.normalized), true, entry.normalized);
      }
    }

    for (const text of ['v1.0', '1.0-rc1', '-1.0', '1.0 ', '--pre', '1.0\n', '1.0+A', '']) {
      assert.equal(isValidVersion(text), false, JSON.stringify(text));
    }
  });
});

describe('reading a hostile version', () => {
  it('puts what cannot be read first, and never throws', () => {
    assert.equal(compareVersions('nonsense', '0.0.1'), -1);
    assert.equal(compareVersions('0.0.1', 'nonsense'), 1);
    assert.equal(parseVersion('__proto__'), undefined);
    assert.equal(parseVersion('1.0+constructor')?.local?.[0], 'constructor');
  });

  it('refuses a number too long to compare, and a version too long to be one', () => {
    assert.equal(parseVersion(`1.${'9'.repeat(16)}`), undefined);
    assert.equal(parseVersion(`1${'.1'.repeat(16)}`), undefined);
    assert.equal(parseVersion(`1.0+${'a.'.repeat(8)}a`), undefined);
    assert.equal(parseVersion('1'.repeat(200)), undefined);
  });

  it('reads long, repetitive text in time that grows with its length', () => {
    const shapes = [
      `1${'.0'.repeat(60)}`,
      `1.0${'-'.repeat(120)}`,
      `1.0${'rc'.repeat(60)}`,
      `1.0+${'a.'.repeat(60)}`,
      `1.0.post${'.dev'.repeat(30)}`,
      '1'.repeat(100_000),
      `1.0+${'a'.repeat(100_000)}`,
    ];

    assertFast('reading a version', () => {
      for (let round = 0; round < 2000; round += 1) {
        for (const shape of shapes) {
          parseVersion(shape);
        }
      }
    });
  });
});
