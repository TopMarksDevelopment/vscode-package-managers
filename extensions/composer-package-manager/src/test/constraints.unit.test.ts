import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import {
  aboveRange,
  compareLowerBounds,
  compareUpperBounds,
  lowerBound,
  parseConstraint,
  sameRange,
  upperBound,
} from '../extension/constraints';
import type { Bound } from '../extension/constraints';
import type { ParsedVersion } from '../extension/versions';
import { parseVersion } from '../extension/versions';

interface Reference {
  readonly bounds: [string, string | null, boolean, string | null, boolean][];
  readonly rejected: string[];
  readonly same: [string, string, boolean][];
}

/** What Composer's own parser said about each constraint; see `generatedBy` in the fixture. */
const COMPOSER = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'constraint-bounds.json'), 'utf8'),
) as Reference;

const range = (text: string) => {
  const parsed = parseConstraint(text);
  assert.ok(parsed, `${text} should be readable`);
  return parsed;
};

/** A bound's version spelled as Composer normalizes it, so it can be compared with Composer's own. */
function spelled(version: ParsedVersion): string {
  const suffix =
    version.stability === 'stable' ? '' : `-${version.stability}${version.modifier.join('.')}`;
  return `${version.numbers.join('.')}${suffix}`;
}

const spelledBound = (bound: Bound | undefined): [string | null, boolean] =>
  bound ? [spelled(bound.version), bound.inclusive] : [null, true];

const version = (text: string): ParsedVersion => {
  const parsed = parseVersion(text);
  assert.ok(parsed, `${text} should parse`);
  return parsed;
};

describe('lowerBound and upperBound', () => {
  it("follow Composer's documented expansions: a lower bound includes the dev release, an upper one excludes it", () => {
    assert.deepEqual(spelledBound(lowerBound(range('^1.2'))), ['1.2.0.0-dev', true]);
    assert.deepEqual(spelledBound(upperBound(range('^1.2'))), ['2.0.0.0-dev', false]);
    assert.deepEqual(spelledBound(lowerBound(range('~1.2.3'))), ['1.2.3.0-dev', true]);
    assert.deepEqual(spelledBound(upperBound(range('~1.2.3'))), ['1.3.0.0-dev', false]);
    assert.deepEqual(spelledBound(upperBound(range('^0.3'))), ['0.4.0.0-dev', false]);
    assert.deepEqual(spelledBound(upperBound(range('1.2.*'))), ['1.3.0.0-dev', false]);
    assert.deepEqual(spelledBound(lowerBound(range('>1.2'))), ['1.2.0.0', false]);
    assert.deepEqual(spelledBound(upperBound(range('<=1.2'))), ['1.2.0.0', true]);
    assert.deepEqual(spelledBound(lowerBound(range('1.2.3'))), ['1.2.3.0', true]);
  });

  it('say a constraint with no floor or no ceiling has none, rather than inventing one', () => {
    for (const text of ['*', '<2.0', '^0', '>=0', '!=1.2']) {
      assert.equal(lowerBound(range(text)), undefined, text);
    }

    for (const text of ['*', '>=1.0', '!=1.2', '>=1.0 <1.5 || >=2.0']) {
      assert.equal(upperBound(range(text)), undefined, text);
    }
  });

  it('take the lowest floor and the highest ceiling of alternatives, and the tightest of an AND', () => {
    assert.deepEqual(spelledBound(lowerBound(range('^1.0 || ^2.0'))), ['1.0.0.0-dev', true]);
    assert.deepEqual(spelledBound(upperBound(range('^1.0 || ^2.0'))), ['3.0.0.0-dev', false]);
    assert.deepEqual(spelledBound(lowerBound(range('<2.0 >=1.5'))), ['1.5.0.0-dev', true]);
    assert.deepEqual(spelledBound(upperBound(range('^1.2 <1.5'))), ['1.5.0.0-dev', false]);
  });

  it('agree with the lower and upper bounds of Composer itself, for every shape the fixture lists', () => {
    assert.ok(COMPOSER.bounds.length > 40);

    for (const [text, lower, lowerInclusive, upper, upperInclusive] of COMPOSER.bounds) {
      const parsed = range(text);

      // Composer gives an unbounded side an inclusive flag of its own; it means nothing.
      assert.deepEqual(
        spelledBound(lowerBound(parsed)),
        [lower, lower === null || lowerInclusive],
        `${text} lower`,
      );
      assert.deepEqual(
        spelledBound(upperBound(parsed)),
        [upper, upper === null || upperInclusive],
        `${text} upper`,
      );
    }
  });
});

describe('compareLowerBounds', () => {
  const lower = (text: string): Bound | undefined => lowerBound(range(text));

  it('puts no floor first, then orders by version', () => {
    assert.ok(compareLowerBounds(lower('*'), lower('^1.0')) < 0);
    assert.ok(compareLowerBounds(lower('^1.0'), lower('*')) > 0);
    assert.equal(compareLowerBounds(lower('*'), lower('<2.0')), 0);
    assert.ok(compareLowerBounds(lower('^1.6'), lower('^1.2')) > 0);
    assert.ok(compareLowerBounds(lower('^1.6'), lower('^2.0')) < 0);
  });

  it('reads ^1.6 and ~1.6 as the same floor, and ~1.6.0 as no higher', () => {
    assert.equal(compareLowerBounds(lower('^1.6'), lower('~1.6')), 0);
    assert.equal(compareLowerBounds(lower('~1.6'), lower('~1.6.0')), 0);
    assert.ok(compareLowerBounds(lower('~1.6.1'), lower('~1.6')) > 0);
  });

  it('puts an exclusive floor above an inclusive one at the same version', () => {
    assert.ok(compareLowerBounds(lower('>1.2.0'), lower('>=1.2.0')) > 0);
    assert.ok(compareLowerBounds(lower('>=1.2.0'), lower('>1.2.0')) < 0);
  });
});

describe('compareUpperBounds', () => {
  const upper = (text: string): Bound | undefined => upperBound(range(text));

  it('puts no ceiling last, then orders by version', () => {
    assert.ok(compareUpperBounds(upper('>=1.0'), upper('^1.0')) > 0);
    assert.ok(compareUpperBounds(upper('^1.0'), upper('>=1.0')) < 0);
    assert.equal(compareUpperBounds(upper('>=1.0'), upper('*')), 0);
    assert.ok(compareUpperBounds(upper('^1.6'), upper('~1.6.0')) > 0);
  });

  it('puts an inclusive ceiling above an exclusive one at the same version', () => {
    assert.ok(compareUpperBounds(upper('<=1.2.0'), upper('<1.2.0')) > 0);
  });
});

describe('sameRange', () => {
  it('says ^1.6 and ~1.6 are one range, and ~1.6.0 is another', () => {
    assert.equal(sameRange(range('^1.6'), range('~1.6')), true);
    assert.equal(sameRange(range('~1.6'), range('~1.6.0')), false);
  });

  it('joins alternatives that touch or overlap, and keeps apart ones that leave a gap', () => {
    assert.equal(sameRange(range('^1.0 || ^1.5'), range('^1.0')), true);
    assert.equal(sameRange(range('^1.0 || ^2.0'), range('>=1.0 <3.0')), true);
    assert.equal(sameRange(range('^1.0 || ^3.0'), range('>=1.0 <4.0')), false);
    assert.equal(sameRange(range('^2.0 || ^1.0'), range('^1.0 || ^2.0')), true);
  });

  it('is not fooled by how a range is spelled', () => {
    assert.equal(sameRange(range('1.*'), range('^1.0')), true);
    assert.equal(sameRange(range('>=1.0,<2.0'), range('>=1.0 <2.0')), true);
    assert.equal(sameRange(range('v1.2.3'), range('=1.2.3')), true);
  });

  it('agrees with Composer about which constraints mean the same, for every pair in the fixture', () => {
    assert.ok(COMPOSER.same.some(([, , equal]) => equal));
    assert.ok(COMPOSER.same.some(([, , equal]) => !equal));

    for (const [a, b, equal] of COMPOSER.same) {
      assert.equal(sameRange(range(a), range(b)), equal, `${a} against ${b}`);
      assert.equal(sameRange(range(b), range(a)), equal, `${b} against ${a}`);
    }
  });
});

describe('aboveRange', () => {
  it('is true only for a version beyond everything the range allows', () => {
    assert.equal(aboveRange(version('1.9.0'), range('~1.8.0')), true);
    assert.equal(aboveRange(version('1.8.5'), range('~1.8.0')), false);
    assert.equal(aboveRange(version('1.2.0'), range('^1.6')), false);
    assert.equal(aboveRange(version('2.0.0'), range('^1.6 || ^2.0')), false);
    assert.equal(aboveRange(version('3.0.0'), range('^1.6 || ^2.0')), true);
    assert.equal(aboveRange(version('9.0.0'), range('>=1.0')), false);
    assert.equal(aboveRange(version('1.2.0'), range('<=1.2.0')), false);
    assert.equal(aboveRange(version('1.2.1'), range('<=1.2.0')), true);
  });
});

describe('the constraint reader', () => {
  it('refuses what Composer itself refuses, so nothing is guessed from it', () => {
    assert.ok(COMPOSER.rejected.length > 10);

    for (const text of COMPOSER.rejected) {
      assert.equal(parseConstraint(text), undefined, JSON.stringify(text));
    }
  });
});

describe('parseConstraint on hostile text', () => {
  it('reads a constraint in time that does not grow with the white space in it', () => {
    // The constraint is whatever the composer.json being listed says it is.
    const spaces = ' '.repeat(40_000);

    assertFast('white space before a name', () => parseConstraint(`1.0${spaces}x`));
    assertFast('white space round a hyphen', () => parseConstraint(`1${spaces}-${spaces}2`));
    assertFast('white space round an operator', () => parseConstraint(`>=${spaces}1 <${spaces}2`));
    assertFast('white space round an or', () => parseConstraint(`1.0${spaces}||${spaces}2.0`));
  });

  it('splits alternatives on one or two bars, and refuses an empty one', () => {
    const upperOf = (text: string): number | undefined => parseConstraint(text)?.length;

    assert.equal(upperOf('^1.0 || ^2.0'), 2);
    assert.equal(upperOf('^1.0|^2.0'), 2);
    assert.equal(upperOf('^1.0 |  ^2.0 || ^3.0'), 3);
    assert.equal(upperOf('^1.0 ||| ^2.0'), undefined);
    assert.equal(upperOf('|| ^1.0'), undefined);
    assert.equal(upperOf('^1.0 ||'), undefined);
  });
});
