import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import {
  lowerBound,
  parseSpecifierSet,
  pinnedVersion,
  satisfiesText,
} from '../extension/specifiers';
import { formatVersion } from '../extension/versions';
import { CANDIDATES, SPECIFIERS } from './support/versionCases';

/** What `packaging` said (see `support/captureVersions.ts`), with pre-releases admitted. */
const CAPTURED = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'python', 'specifiers.json'), 'utf8'),
) as {
  readonly candidates: readonly string[];
  readonly packaging: string;
  readonly specifiers: readonly {
    readonly invalid?: true;
    readonly matches?: readonly string[];
    readonly specifier: string;
  }[];
};

describe(`specifier sets, against what packaging ${CAPTURED.packaging} said`, () => {
  it('holds an answer for every set the cases name, and the versions asked', () => {
    assert.deepEqual(CAPTURED.candidates, CANDIDATES);
    assert.deepEqual(
      CAPTURED.specifiers.map((entry) => entry.specifier),
      SPECIFIERS,
    );
    assert.ok(CAPTURED.specifiers.filter((entry) => entry.invalid).length >= 15);
  });

  it('matches the same versions as packaging for every set packaging reads', () => {
    const different: string[] = [];

    for (const entry of CAPTURED.specifiers) {
      if (entry.matches) {
        const ours = CAPTURED.candidates.filter(
          (version) => satisfiesText(entry.specifier, version) === true,
        );

        if (JSON.stringify(ours) !== JSON.stringify(entry.matches)) {
          different.push(
            `${JSON.stringify(entry.specifier)}: packaging ${entry.matches.join(' ')} | here ${ours.join(' ')}`,
          );
        }
      }
    }

    assert.deepEqual(different, []);
  });

  it('refuses every set packaging refuses', () => {
    assert.deepEqual(
      CAPTURED.specifiers
        .filter((entry) => entry.invalid && parseSpecifierSet(entry.specifier) !== undefined)
        .map((entry) => entry.specifier),
      [],
    );
  });
});

describe('what a specifier set says besides which versions match', () => {
  const pin = (text: string): string | undefined => {
    const set = parseSpecifierSet(text);
    return set ? pinnedVersion(set) : undefined;
  };
  const floor = (text: string): string | undefined => {
    const bound = lowerBound(parseSpecifierSet(text) ?? []);
    return bound ? formatVersion(bound) : undefined;
  };

  it('knows an exact pin, and nothing else, as one', () => {
    assert.equal(pin('==1.2.3'), '1.2.3');
    assert.equal(pin('== 1.2.3'), '1.2.3');
    assert.equal(pin('===1.2.3'), '1.2.3');
    assert.equal(pin('==1.2.*'), undefined);
    assert.equal(pin('>=1.2.3'), undefined);
    assert.equal(pin('==1.2.3,!=1.2.4'), undefined);
    assert.equal(pin(''), undefined);
    assert.equal(pin('nonsense'), undefined);
  });

  it('finds the floor a requires-python sets, and none where there is none', () => {
    assert.equal(floor('>=3.9'), '3.9');
    assert.equal(floor('>=3.9,<4'), '3.9');
    assert.equal(floor('>=3.8,>=3.10'), '3.10');
    assert.equal(floor('~=3.11'), '3.11');
    assert.equal(floor('==3.12.*'), '3.12');
    assert.equal(floor('>3.7'), '3.7');
    assert.equal(floor('<4'), undefined);
    assert.equal(floor('!=3.0.*'), undefined);
    assert.equal(floor(''), undefined);
  });
});

describe('reading a hostile specifier set', () => {
  it('says it cannot tell, never no, for what it cannot read', () => {
    assert.equal(satisfiesText('nonsense', '1.0'), undefined);
    assert.equal(satisfiesText('>=1.0', 'nonsense'), undefined);
    assert.equal(satisfiesText('__proto__', '1.0'), undefined);
  });

  it('refuses a set too long or of too many clauses', () => {
    assert.equal(parseSpecifierSet(`>=1${',>=1'.repeat(32)}`), undefined);
    assert.equal(parseSpecifierSet(`>=${'1'.repeat(2000)}`), undefined);
  });

  it('reads long, repetitive text in time that grows with its length', () => {
    const shapes = [
      `>=1${',>=1'.repeat(31)}`,
      `${'='.repeat(1000)}`,
      `>=${' '.repeat(1000)}1`,
      `==1${'.*'.repeat(400)}`,
      `${','.repeat(1000)}`,
      `~=${'1.'.repeat(500)}`,
    ];

    assertFast('reading a specifier set', () => {
      for (let round = 0; round < 1000; round += 1) {
        for (const shape of shapes) {
          parseSpecifierSet(shape);
        }
      }
    });
  });
});
