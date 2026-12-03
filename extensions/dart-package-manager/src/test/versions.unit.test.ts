import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import type { VersionConstraint } from '../extension/versions';
import { CANDIDATES, CONSTRAINTS, VERSION_TEXTS } from './support/versionCases';
import {
  allows,
  compareVersions,
  compareVersionText,
  ConstraintError,
  isPrerelease,
  parseConstraint,
  parseVersion,
} from '../extension/versions';

function version(text: string): NonNullable<ReturnType<typeof parseVersion>> {
  const parsed = parseVersion(text);
  assert.ok(parsed, `${text} should be a version`);
  return parsed;
}

function allowed(constraint: VersionConstraint, candidates: readonly string[]): string[] {
  return candidates.filter((candidate) => allows(constraint, version(candidate)));
}

describe('pub versions, by the rules of pub_semver’s source', () => {
  it('reads MAJOR.MINOR.PATCH with an optional pre-release and build, and nothing else', () => {
    for (const text of ['1.2.3', '1.2.3-dev.1', '1.2.3+1', '1.2.3-a-b+c.d', '01.2.3']) {
      assert.ok(parseVersion(text), text);
    }

    for (const text of ['1.2', 'v1.2.3', '1.2.3.4', '1.2.3-', '1.2.3-a..b', ' 1.2.3', '']) {
      assert.equal(parseVersion(text), undefined, JSON.stringify(text));
    }
  });

  it('refuses a number Dart’s 64-bit int cannot hold', () => {
    assert.ok(parseVersion('9223372036854775807.0.0'));
    assert.equal(parseVersion('9223372036854775808.0.0'), undefined);
  });

  it('orders a pre-release before its release, and a build after it', () => {
    const order = ['1.2.3-dev', '1.2.3', '1.2.3+1', '1.2.3+2', '1.2.3+10', '1.2.3+build'];

    for (let index = 1; index < order.length; index += 1) {
      assert.ok(
        compareVersions(version(order[index - 1] ?? ''), version(order[index] ?? '')) < 0,
        `${order[index - 1] ?? ''} < ${order[index] ?? ''}`,
      );
    }
  });

  it('compares identifiers as numbers only when they are all digits', () => {
    assert.ok(compareVersionText('1.2.3-dev.2', '1.2.3-dev.10') < 0);
    assert.ok(compareVersionText('1.2.3-1', '1.2.3-a') < 0);
    // 2.2.1: `0x1` and `-1` are text, so they sort after every number.
    assert.ok(compareVersionText('1.2.3-2', '1.2.3-0x1') < 0);
    assert.ok(compareVersionText('1.2.3-2', '1.2.3--1') < 0);
    assert.equal(compareVersionText('1.2.3-01', '1.2.3-1'), 0);
    assert.equal(compareVersionText('01.2.3', '1.2.3'), 0);
  });

  it('orders the builds pub.dev really has, as OSV lists them', () => {
    assert.ok(compareVersionText('0.11.3+1', '0.11.3+17') < 0);
    assert.ok(compareVersionText('0.11.3', '0.11.3+1') < 0);
  });

  it('says which are pre-releases: a build alone is not one', () => {
    assert.equal(isPrerelease(version('1.2.3-dev')), true);
    assert.equal(isPrerelease(version('1.2.3+1')), false);
  });

  it('reads a long run of text quickly', () => {
    assertFast('long version', () => parseVersion(`1.2.3-${'a.'.repeat(100)}a`));
    assertFast('long constraint', () => {
      assert.throws(() => parseConstraint('>=1.2.3 '.repeat(200)), ConstraintError);
    });
  });
});

describe('pub constraints, by the rules of pub_semver’s source', () => {
  const candidates = [
    '0.2.3',
    '0.2.9',
    '0.3.0-dev',
    '0.3.0',
    '1.2.2',
    '1.2.3',
    '1.9.9',
    '2.0.0-dev.1',
    '2.0.0',
  ];

  it('reads ^ as >=version <nextBreaking-0', () => {
    assert.deepEqual(allowed(parseConstraint('^1.2.3'), candidates), ['1.2.3', '1.9.9']);
    assert.deepEqual(allowed(parseConstraint('^0.2.3'), candidates), ['0.2.3', '0.2.9']);
  });

  it('does not let <2.0.0 allow 2.0.0-dev.1, unless the minimum is a pre-release of 2.0.0', () => {
    assert.deepEqual(allowed(parseConstraint('>=1.2.3 <2.0.0'), candidates), ['1.2.3', '1.9.9']);
    assert.deepEqual(allowed(parseConstraint('>=2.0.0-dev.0 <2.0.0'), ['2.0.0-dev.1', '2.0.0']), [
      '2.0.0-dev.1',
    ]);
  });

  it('intersects any number of comparisons, with or without spaces', () => {
    for (const text of ['>=1.2.3 <2.0.0', '>=1.2.3<2.0.0', '>= 1.2.3 < 2.0.0']) {
      assert.deepEqual(allowed(parseConstraint(text), candidates), ['1.2.3', '1.9.9'], text);
    }

    assert.deepEqual(allowed(parseConstraint('>=1.0.0 >=1.2.3 <3.0.0 <2.0.0'), candidates), [
      '1.2.3',
      '1.9.9',
    ]);
  });

  it('reads a bare version as exactly that version', () => {
    assert.deepEqual(allowed(parseConstraint('1.2.3'), [...candidates, '1.2.3+1']), ['1.2.3']);
  });

  it('reads any, and an empty range as allowing nothing rather than as an error', () => {
    assert.deepEqual(parseConstraint(' any '), { kind: 'any' });
    assert.deepEqual(parseConstraint('>=2.0.0 <1.0.0'), { kind: 'empty' });
    assert.deepEqual(parseConstraint('>1.2.3 <=1.2.3'), { kind: 'empty' });
  });

  it('refuses what pub refuses, without quoting it', () => {
    for (const text of [
      '',
      '   ',
      '^',
      '>=',
      '^1.2.3 <2.0.0',
      '~1.2.3',
      '1.2',
      '>=1.2.3 || <1.0.0',
      '>=1.2.3, <2.0.0',
      '=1.2.3',
      '1.2.3foo',
    ]) {
      assert.throws(
        () => parseConstraint(text),
        (error: unknown) =>
          error instanceof ConstraintError &&
          (text.trim().length < 4 || !error.message.includes(text)),
        JSON.stringify(text),
      );
    }
  });
});

/** What pub_semver itself said of the cases (see `support/captureVersions.ts`). */
const CAPTURED = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'dart', 'versions.json'), 'utf8'),
) as {
  readonly candidates: readonly string[];
  readonly constraints: readonly {
    readonly allows?: readonly string[];
    readonly constraint: string;
    readonly invalid?: true;
  }[];
  readonly dart: string;
  /** Versions lowest first; versions pub_semver calls equal share a group. */
  readonly order: readonly (readonly string[])[];
  readonly pubSemver: string;
  readonly versions: readonly {
    readonly invalid?: true;
    readonly prerelease?: boolean;
    readonly text: string;
  }[];
};

describe(`pub versions and constraints, against what pub_semver ${CAPTURED.pubSemver} said`, () => {
  it('holds an answer for every case', () => {
    assert.deepEqual(
      CAPTURED.versions.map((entry) => entry.text),
      VERSION_TEXTS,
    );
    assert.deepEqual(
      CAPTURED.constraints.map((entry) => entry.constraint),
      CONSTRAINTS,
    );
    assert.deepEqual(CAPTURED.candidates, CANDIDATES);
  });

  it('reads and refuses each version as pub_semver does, and says which are pre-releases', () => {
    const different = CAPTURED.versions.filter((entry) => {
      const ours = parseVersion(entry.text);

      return entry.invalid
        ? ours !== undefined
        : ours === undefined || isPrerelease(ours) !== entry.prerelease;
    });

    assert.deepEqual(
      different.map((entry) => entry.text),
      [],
    );
  });

  it('orders them as pub_semver does, with equal versions equal', () => {
    const flat = CAPTURED.order.flatMap((group, rank) => group.map((text) => ({ rank, text })));

    for (const left of flat) {
      for (const right of flat) {
        assert.equal(
          Math.sign(compareVersionText(left.text, right.text)),
          Math.sign(left.rank - right.rank),
          `${left.text} against ${right.text}`,
        );
      }
    }
  });

  it('reads, refuses and applies each constraint as pub_semver does', () => {
    const different = CAPTURED.constraints.flatMap((entry) => {
      let ours: string[] | undefined;

      try {
        ours = allowed(parseConstraint(entry.constraint), CAPTURED.candidates);
      } catch (error) {
        assert.ok(error instanceof ConstraintError, String(error));
      }

      return JSON.stringify(ours) === JSON.stringify(entry.allows)
        ? []
        : [
            `${JSON.stringify(entry.constraint)}: pub_semver ${JSON.stringify(entry.allows ?? 'invalid')} | here ${JSON.stringify(ours ?? 'invalid')}`,
          ];
    });

    assert.deepEqual(different, []);
  });
});
