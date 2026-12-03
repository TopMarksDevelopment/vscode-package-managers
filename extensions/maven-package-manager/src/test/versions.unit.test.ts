import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { compareVersions, flavourOf, isPrerelease } from '../extension/versions';

/**
 * Maven 3.9.11's own `ComparableVersion` answered every pair of these versions, once, and the
 * answers are kept in the fixture (see its README). The manager's order is held to all of them.
 */
interface Capture {
  readonly canonical: readonly string[];
  readonly matrix: readonly string[];
  readonly versions: readonly string[];
}

const capture = JSON.parse(
  readFileSync(
    path.join(__dirname, 'fixtures', 'maven', 'version-order', 'comparable-version.json'),
    'utf8',
  ),
) as Capture;

const SIGN: Readonly<Record<string, number>> = { '<': -1, '=': 0, '>': 1 };

describe('Maven version order', () => {
  it('has the whole capture', () => {
    assert.equal(capture.versions.length, capture.matrix.length);
    assert.ok(capture.versions.length > 250);
  });

  it('gives every answer Maven gave, for every pair of the capture', () => {
    const wrong: string[] = [];

    capture.versions.forEach((left, row) => {
      capture.versions.forEach((right, column) => {
        const expected = SIGN[capture.matrix[row]?.[column] ?? ''];
        const actual = Math.sign(compareVersions(left, right));

        if (actual !== expected) {
          wrong.push(`${left} vs ${right}: Maven ${String(expected)}, here ${String(actual)}`);
        }
      });
    });

    assert.deepEqual(wrong.slice(0, 20), []);
  });

  it('orders a range of qualifiers the way Maven does', () => {
    const ordered = [
      '1.0-alpha-1',
      '1.0-beta',
      '1.0-M1',
      '1.0-RC1',
      '1.0-cr2',
      '1.0-SNAPSHOT',
      '1.0',
      '1.0-sp1',
      '1.0-jre',
      '1.0.1',
    ];

    for (let index = 1; index < ordered.length; index++) {
      assert.ok(
        compareVersions(ordered[index - 1] ?? '', ordered[index] ?? '') < 0,
        `${ordered[index - 1] ?? ''} < ${ordered[index] ?? ''}`,
      );
    }

    assert.equal(compareVersions('1.0', '1-final'), 0);
    assert.equal(compareVersions('1-final', '1.0.0'), 0);
  });

  it('is a total preorder over the capture: antisymmetric and transitive', () => {
    const versions = capture.versions.slice(0, 120);

    for (const a of versions) {
      for (const b of versions) {
        assert.equal(Math.sign(compareVersions(a, b)) + Math.sign(compareVersions(b, a)), 0);
      }
    }

    const sorted = [...versions].sort(compareVersions);

    for (let index = 1; index < sorted.length; index++) {
      assert.ok(compareVersions(sorted[index - 1] ?? '', sorted[index] ?? '') <= 0);
    }
  });

  describe('hostile versions', () => {
    it('compares a version built to be slow in a short time', () => {
      const nested = '1' + '-1'.repeat(99);
      const alternating = 'a1'.repeat(100);
      const dots = '1.'.repeat(99) + '1';
      const digits = '9'.repeat(200);
      const started = Date.now();

      for (const left of [nested, alternating, dots, digits]) {
        for (const right of [nested, alternating, dots, digits, '1.0']) {
          compareVersions(left, right);
          compareVersions(right, left);
        }
      }

      assert.ok(Date.now() - started < 1000, 'compared in under a second');
    });

    it('compares numbers of any length as numbers', () => {
      assert.ok(compareVersions('1.99999999999999999999', '1.100000000000000000000') < 0);
      assert.ok(compareVersions('9'.repeat(200), '9'.repeat(199)) > 0);
    });

    it('does not throw for empty text or stray separators', () => {
      for (const text of ['', '.', '-', '..', '--', '.-.', '-.-']) {
        assert.doesNotThrow(() => compareVersions(text, '1'));
      }
    });
  });

  describe('pre-releases', () => {
    it('names the qualifiers Maven orders before the release', () => {
      for (const version of [
        '1.0-alpha-1',
        '1.0-a1',
        '2.0-beta9',
        '1.0-b2',
        '5.10.0-M1',
        '1.0-milestone',
        '2.0-RC2',
        '1.0-cr2',
        '1.0-SNAPSHOT',
        '1.0.0.Beta1',
        '1.0.0-rc.1',
        '1.0.0-alpha.beta',
      ]) {
        assert.equal(isPrerelease(version), true, version);
      }
    });

    it('does not name a release, a service pack or a flavour', () => {
      for (const version of [
        '1.0',
        '1.0.0.RELEASE',
        '1.0.0.Final',
        '1.0-ga',
        '1.0-sp1',
        '31.1-jre',
        '32.1.3-android',
        'Hoxton.SR1',
        '2020.0.0',
        '1.0.1',
      ]) {
        assert.equal(isPrerelease(version), false, version);
      }
    });
  });

  describe('flavour', () => {
    it('is the text that is none of Maven’s own qualifiers', () => {
      assert.equal(flavourOf('31.1-jre'), 'jre');
      assert.equal(flavourOf('32.1.3-android'), 'android');
      assert.equal(flavourOf('3.12.0'), '');
      assert.equal(flavourOf('1.0.0.RELEASE'), '');
      assert.equal(flavourOf('1.0-sp1'), '');
      assert.equal(flavourOf('1.0-beta-1'), '');
      assert.equal(flavourOf('Hoxton.SR1'), 'hoxton sr');
    });
  });
});
