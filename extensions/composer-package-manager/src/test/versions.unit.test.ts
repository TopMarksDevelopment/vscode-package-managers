import assert from 'node:assert/strict';

import { parseConstraint, satisfies } from '../extension/constraints';
import {
  compareVersionTextsDescending,
  compareVersions,
  isPrerelease,
  parseVersion,
} from '../extension/versions';

function order(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  assert.ok(a && b, `${left} and ${right} should both parse`);
  return compareVersions(a, b);
}

function matches(constraint: string, version: string): boolean | undefined {
  const range = parseConstraint(constraint);
  const parsed = parseVersion(version);
  assert.ok(parsed, `${version} should parse`);
  return range && satisfies(parsed, range);
}

describe('parseVersion', () => {
  it('reads releases with a v prefix, up to four parts and calendar versions', () => {
    assert.deepEqual(parseVersion('v1.2.3')?.numbers, [1, 2, 3, 0]);
    assert.deepEqual(parseVersion('1.2.3.4')?.numbers, [1, 2, 3, 4]);
    assert.deepEqual(parseVersion('1.2')?.numbers, [1, 2, 0, 0]);
    assert.equal(parseVersion('1.2')?.specified, 2);
    assert.deepEqual(parseVersion('2024.01.15')?.numbers, [2024, 1, 15, 0]);
    assert.deepEqual(parseVersion('20240115')?.numbers, [20240115, 0, 0, 0]);
  });

  it('reads stability names and their short forms', () => {
    const stabilities = [
      '1.0.0-RC1',
      '1.0.0-rc.1',
      '1.0.0-beta2',
      '1.0.0-b2',
      '1.0.0-alpha',
      '1.0.0-a3',
    ];

    assert.deepEqual(
      stabilities.map((text) => parseVersion(text)?.stability),
      ['RC', 'RC', 'beta', 'beta', 'alpha', 'alpha'],
    );
    assert.equal(parseVersion('1.0.0-p1')?.stability, 'patch');
    assert.equal(parseVersion('1.0.0-pl2')?.stability, 'patch');
    assert.equal(parseVersion('1.0.0-stable')?.stability, 'stable');
    assert.deepEqual(parseVersion('1.0.0-RC2')?.modifier, [2]);
  });

  it('refuses branches, dev suffixes and text that is not a version', () => {
    for (const text of [
      'dev-main',
      '1.x-dev',
      '1.0.0-dev',
      'master',
      '',
      '^1.0',
      '1.0.0 as 2.0',
      'v',
    ]) {
      assert.equal(parseVersion(text), undefined, text);
    }
  });
});

describe('compareVersions', () => {
  it('orders by numbers, ignoring the v prefix and trailing zeros', () => {
    assert.equal(order('1.10.0', '1.9.0'), 1);
    assert.equal(order('v1.2.3', '1.2.3'), 0);
    assert.equal(order('1.2', '1.2.0.0'), 0);
    assert.equal(order('1.2.3.1', '1.2.3'), 1);
    assert.equal(order('2024.01.15', '2023.12.31'), 1);
  });

  it('ranks alpha < beta < RC < stable < patch, then by their number', () => {
    const ascending = [
      '1.0.0-alpha1',
      '1.0.0-beta1',
      '1.0.0-beta2',
      '1.0.0-RC1',
      '1.0.0',
      '1.0.0-p1',
      '1.0.1',
    ];

    for (let index = 1; index < ascending.length; index += 1) {
      assert.equal(
        order(ascending[index - 1] as string, ascending[index] as string),
        -1,
        ascending[index],
      );
    }
  });

  it('sorts releases newest first and puts text that is not a release last', () => {
    assert.deepEqual(
      ['1.2.0', 'dev-main', '2.0.0-beta1', '1.10.0', '2.0.0'].sort(compareVersionTextsDescending),
      ['2.0.0', '2.0.0-beta1', '1.10.0', '1.2.0', 'dev-main'],
    );
  });

  it('treats alpha, beta and RC as pre-releases, and patch releases as stable', () => {
    assert.equal(isPrerelease(parseVersion('1.0.0-RC1') as never), true);
    assert.equal(isPrerelease(parseVersion('1.0.0-p1') as never), false);
    assert.equal(isPrerelease(parseVersion('1.0.0') as never), false);
  });
});

describe('parseConstraint', () => {
  const cases: readonly (readonly [constraint: string, accepted: string[], rejected: string[]])[] =
    [
      ['^1.2.3', ['1.2.3', '1.9.9', 'v1.5.0'], ['1.2.2', '2.0.0', '2.0.0-beta1', '0.9.0']],
      ['^1.2', ['1.2.0', '1.99.0'], ['1.1.9', '2.0.0']],
      ['^0.3', ['0.3.0', '0.3.9'], ['0.4.0', '0.2.9']],
      ['^0.0.3', ['0.0.3'], ['0.0.4', '0.0.2']],
      ['^0.0', ['0.0.9'], ['0.1.0']],
      ['^0', ['0.9.9'], ['1.0.0']],
      ['~1.2', ['1.2.0', '1.9.0'], ['2.0.0', '1.1.0']],
      ['~1.2.3', ['1.2.3', '1.2.9'], ['1.3.0', '1.2.2']],
      ['~1', ['1.0.0', '1.9.0'], ['2.0.0']],
      ['~1.2.3.4', ['1.2.3.4', '1.2.3.9'], ['1.2.4.0']],
      ['1.*', ['1.0.0', '1.9.9'], ['2.0.0', '0.9.9']],
      ['1.2.x', ['1.2.0', '1.2.9'], ['1.3.0']],
      ['*', ['0.0.1', '99.0.0'], []],
      ['>=1.0 <2.0', ['1.0.0', '1.5.0'], ['2.0.0', '0.9.0']],
      ['>=1.0,<2.0', ['1.0.0', '1.5.0'], ['2.0.0']],
      ['>= 1.0 , < 2.0', ['1.5.0'], ['2.0.0']],
      ['>1.0', ['1.0.1'], ['1.0.0']],
      ['<=1.5', ['1.5.0', '1.0.0'], ['1.5.1']],
      ['1.0 - 2.0', ['1.0.0', '2.0.9'], ['2.1.0', '0.9.0']],
      ['1.0.0 - 2.0.0', ['2.0.0'], ['2.0.1']],
      ['^1.0 || ^2.0', ['1.5.0', '2.5.0'], ['3.0.0', '0.9.0']],
      ['^1.0 | ^2.0', ['2.5.0'], ['3.0.0']],
      ['!=1.5', ['1.4.9', '1.5.1'], ['1.5.0']],
      ['>=1.0 !=1.5', ['1.4.0', '1.6.0'], ['1.5.0', '0.9.0']],
      ['1.2.3', ['1.2.3', 'v1.2.3', '1.2.3.0'], ['1.2.4', '1.2.2']],
      ['>=1.0.0-beta1', ['1.0.0-beta1', '1.0.0'], ['1.0.0-alpha1']],
    ];

  for (const [constraint, accepted, rejected] of cases) {
    it(`reads ${constraint}`, () => {
      for (const version of accepted) {
        assert.equal(matches(constraint, version), true, `${constraint} should accept ${version}`);
      }

      for (const version of rejected) {
        assert.equal(matches(constraint, version), false, `${constraint} should reject ${version}`);
      }
    });
  }

  it('treats ^ and ~ spellings of one range as the same intervals', () => {
    assert.deepEqual(parseConstraint('^1.6'), parseConstraint('~1.6'));
    assert.notDeepEqual(parseConstraint('^1.6'), parseConstraint('~1.6.0'));
  });

  it('refuses what is not a range of releases rather than guessing', () => {
    for (const text of [
      '',
      'dev-main',
      '1.x-dev',
      '^1.0@beta',
      '1.0@dev',
      '^1.0 as 2.0',
      'dev-main#abc',
      '^1.0 ||',
      'foo',
    ]) {
      assert.equal(parseConstraint(text), undefined, text);
    }
  });
});
