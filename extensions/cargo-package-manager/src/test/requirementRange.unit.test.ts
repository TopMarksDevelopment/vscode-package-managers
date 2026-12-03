import assert from 'node:assert/strict';

import { parseRequirement, satisfies } from '../extension/requirements';
import {
  aboveRange,
  compareUpperBounds,
  inRange,
  rangeOf,
  sameRange,
} from '../extension/requirementRange';
import { parseVersion } from '../extension/versions';
import { isValidRequirement } from '../shared/names';

const REQUIREMENTS = [
  '1',
  '1.2',
  '1.2.3',
  '^1',
  '^1.2',
  '^1.2.3',
  '^0',
  '^0.0',
  '^0.2',
  '^0.2.3',
  '^0.0.3',
  '~1',
  '~1.2',
  '~1.2.3',
  '~0',
  '~0.2',
  '~0.0.3',
  '=1',
  '=1.2',
  '=1.2.3',
  '=0.0.3',
  '0',
  '0.0',
  '0.0.3',
  '0.2',
];

function versions(): string[] {
  const found: string[] = [];

  for (const major of [0, 1, 2]) {
    for (const minor of [0, 1, 2, 3]) {
      for (const patch of [0, 1, 2, 3, 4]) {
        found.push(`${String(major)}.${String(minor)}.${String(patch)}`);
      }
    }
  }

  return found;
}

describe('rangeOf', () => {
  it('agrees with the requirement reader, which agrees with Cargo, on every version of a grid', () => {
    let compared = 0;

    for (const text of REQUIREMENTS) {
      const range = rangeOf(text);
      const requirement = parseRequirement(text);

      assert.ok(range && requirement, text);

      for (const version of versions()) {
        const parsed = parseVersion(version);

        assert.ok(parsed);
        assert.equal(
          inRange(range, parsed),
          satisfies(requirement, parsed),
          `${text} ~ ${version}`,
        );
        compared += 1;
      }
    }

    assert.ok(compared > 1000);
  });

  it('reads nothing it cannot give one interval for', () => {
    for (const text of ['>=1.0', '^1, <1.5', '<2', '*', '', 'x', 'banana', '^1.2.3-rc.1, 2']) {
      assert.equal(rangeOf(text), undefined, text);
    }
  });

  it('says two requirements mean the same, however they are spelled', () => {
    const same = (left: string, right: string): boolean | undefined => {
      const a = rangeOf(left);
      const b = rangeOf(right);

      return a && b ? sameRange(a, b) : undefined;
    };

    assert.equal(same('1.2', '^1.2'), true);
    assert.equal(same('1', '^1.0'), true);
    assert.equal(same('^1', '^1.0.0'), true);
    assert.equal(same('~1.2', '~1.2.0'), true);
    assert.equal(same('=1.2.3', '=1.2.3'), true);
    assert.equal(same('1.2', '1.2.3'), false);
    assert.equal(same('~1.2', '^1.2'), false);
    assert.equal(same('^0.2', '^0.3'), false);
  });

  it('puts a version above a range only when the range allows nothing at or over it', () => {
    const range = rangeOf('~1.2');
    const exact = rangeOf('=1.2.3');

    assert.ok(range && exact);
    assert.equal(aboveRange(parseVersion('1.3.0') as never, range), true);
    assert.equal(aboveRange(parseVersion('1.2.9') as never, range), false);
    assert.equal(aboveRange(parseVersion('1.2.3') as never, exact), false);
    assert.equal(aboveRange(parseVersion('1.2.4') as never, exact), true);
    assert.ok(compareUpperBounds(exact.upper, range.upper) < 0);
  });

  it('is cheap for any text, however long', () => {
    const started = performance.now();

    assert.equal(rangeOf('^'.repeat(100_000)), undefined);
    assert.equal(rangeOf(`1${'.0'.repeat(50_000)}`), undefined);
    assert.ok(performance.now() - started < 500);
  });
});

describe('isValidRequirement', () => {
  it('accepts the plain forms Cargo writes verbatim: bare, caret, tilde and exact', () => {
    for (const text of [
      '1',
      '1.2',
      '1.2.3',
      '^1.2',
      '~1.2.3',
      '=1.2.3',
      '=1',
      '0.0.3',
      '1.0.0-rc.1',
      '^1.0.0-rc.1',
    ]) {
      assert.equal(isValidRequirement(text), true, text);
    }
  });

  it('refuses everything that could be a flag, a second argument or something it does not write', () => {
    for (const text of [
      '',
      '*',
      '1.*',
      '>=1',
      '<2',
      '^1, <2',
      '1 2',
      '-1',
      '--git=x',
      '1.2.3 --registry x',
      '1\n',
      '01.2',
      '1.2.3.4',
      '1.0-rc.1',
      '^^1',
      '1'.repeat(65),
      '١',
      'v1.2',
    ]) {
      assert.equal(isValidRequirement(text), false, JSON.stringify(text));
    }
  });
});
