import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parsePoetryConstraint, satisfiesPoetryText } from '../extension/poetryConstraints';
import { CANDIDATES, POETRY_CONSTRAINTS } from './support/versionCases';

/** What `poetry-core` said (see `support/captureVersions.ts`). */
const CAPTURED = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'python', 'poetryConstraints.json'), 'utf8'),
) as {
  readonly candidates: readonly string[];
  readonly constraints: readonly {
    readonly constraint: string;
    readonly invalid?: true;
    readonly matches?: readonly string[];
  }[];
  readonly poetryCore: string;
};

describe(`Poetry's constraints, against what poetry-core ${CAPTURED.poetryCore} said`, () => {
  it('holds an answer for every constraint the cases name, and the versions asked', () => {
    assert.deepEqual(CAPTURED.candidates, CANDIDATES);
    assert.deepEqual(
      CAPTURED.constraints.map((entry) => entry.constraint),
      POETRY_CONSTRAINTS,
    );
    assert.ok(CAPTURED.constraints.filter((entry) => entry.invalid).length >= 5);
  });

  it('matches the same versions as poetry-core for every constraint it reads', () => {
    const different: string[] = [];

    for (const entry of CAPTURED.constraints) {
      if (entry.matches) {
        const ours = CAPTURED.candidates.filter(
          (version) => satisfiesPoetryText(entry.constraint, version) === true,
        );

        if (JSON.stringify(ours) !== JSON.stringify(entry.matches)) {
          different.push(
            `${JSON.stringify(entry.constraint)}: poetry-core ${entry.matches.join(' ')} | here ${ours.join(' ')}`,
          );
        }
      }
    }

    assert.deepEqual(different, []);
  });

  it('refuses every constraint poetry-core refuses', () => {
    assert.deepEqual(
      CAPTURED.constraints
        .filter((entry) => entry.invalid && parsePoetryConstraint(entry.constraint) !== undefined)
        .map((entry) => entry.constraint),
      [],
    );
  });
});

describe('reading a hostile Poetry constraint', () => {
  it('says it cannot tell, never no, for what it cannot read', () => {
    assert.equal(satisfiesPoetryText('nonsense', '1.0'), undefined);
    assert.equal(satisfiesPoetryText('^1.0', 'nonsense'), undefined);
  });

  it('reads long, repetitive text in time that grows with its length', () => {
    const shapes = [
      `${'|'.repeat(1000)}`,
      `^1${' ^1'.repeat(300)}`,
      `${' '.repeat(1000)}`,
      `>=${','.repeat(900)}`,
      `^${'1.'.repeat(500)}`,
    ];

    assertFast('reading a Poetry constraint', () => {
      for (let round = 0; round < 1000; round += 1) {
        for (const shape of shapes) {
          parsePoetryConstraint(shape);
        }
      }
    });
  });
});
