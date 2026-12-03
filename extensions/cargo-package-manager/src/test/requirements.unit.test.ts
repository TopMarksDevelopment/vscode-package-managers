import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseRequirement, satisfiesText } from '../extension/requirements';
import { compareVersions } from '../extension/versions';
import { READABLE, VERSIONS } from './support/requirementCases';
import { cargoVersion, matchesAccordingToCargo } from './support/realCargo';

interface Case {
  readonly invalid?: true;
  readonly matches?: readonly string[];
  readonly requirement: string;
}

/** Real Cargo's answers (see `support/captureRequirements.ts`): which versions each requirement matches. */
const CAPTURED = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'cargo', 'requirements.json'), 'utf8'),
) as {
  readonly cargo: string;
  readonly cases: readonly Case[];
  readonly versions: readonly string[];
};

/** Highest first, the order Cargo's answers are in. */
const matching = (requirement: string, versions: readonly string[]): string[] =>
  versions
    .filter((version) => satisfiesText(requirement, version) === true)
    .sort((left, right) => compareVersions(right, left));

describe(`requirements, against what ${CAPTURED.cargo} said`, () => {
  it('holds an answer for every requirement the cases name, and the versions asked', () => {
    assert.deepEqual(CAPTURED.versions, VERSIONS);
    assert.ok(CAPTURED.cases.length >= 140, String(CAPTURED.cases.length));
    assert.ok(CAPTURED.cases.some((entry) => entry.invalid));
    assert.ok(CAPTURED.cases.some((entry) => entry.matches?.some((v) => v.includes('-'))));
  });

  it('matches the same versions as Cargo for every requirement Cargo reads', () => {
    const different: string[] = [];

    for (const entry of CAPTURED.cases) {
      if (entry.matches) {
        const ours = matching(entry.requirement, CAPTURED.versions);

        if (JSON.stringify(ours) !== JSON.stringify(entry.matches)) {
          different.push(
            `${JSON.stringify(entry.requirement)}: Cargo ${entry.matches.join(' ')} | here ${ours.join(' ')}`,
          );
        }
      }
    }

    assert.deepEqual(different, []);
  });

  it('refuses every requirement Cargo refuses', () => {
    const accepted = CAPTURED.cases
      .filter((entry) => entry.invalid && parseRequirement(entry.requirement) !== undefined)
      .map((entry) => JSON.stringify(entry.requirement));

    assert.deepEqual(accepted, []);
  });

  it('reads every requirement the cases name as readable', () => {
    const unread = READABLE.filter((requirement) => parseRequirement(requirement) === undefined);

    assert.deepEqual(unread, []);
  });
});

describe('requirements, with hostile input', () => {
  it('reads nothing of text that is too long, and a very long list of comparators', () => {
    assert.equal(parseRequirement(`>=${'1'.repeat(300)}`), undefined);
    assert.equal(parseRequirement(Array.from({ length: 40 }, () => '>=1').join(',')), undefined);
    assert.equal(parseRequirement('>=99999999999999999999'), undefined);
  });

  it('reads in time that grows with the text', () => {
    for (const text of [
      `${' '.repeat(250)}1`,
      `1${' '.repeat(250)}`,
      Array.from({ length: 30 }, () => '>=1.2.3-a.b.c.d.e.f.g.h').join(','),
      `>=1.2.3-${'a.'.repeat(120)}a`,
    ]) {
      assertFast('requirement', () => {
        for (let index = 0; index < 2000; index += 1) {
          parseRequirement(text);
        }
      });
    }
  });

  it('keeps "__proto__" and the like as text that is not a requirement', () => {
    for (const text of ['__proto__', 'constructor', 'toString', '^__proto__']) {
      assert.equal(parseRequirement(text), undefined);
    }
  });
});

describe('requirements, against a real Cargo on this machine', function () {
  this.timeout(120_000);
  const sample = [
    '1',
    '^0.2',
    '~1.2',
    '>=1.0, <2',
    '1.*',
    '=1.0.0-rc.1',
    '>1.0.0-alpha.1',
    '<=1.2.3',
  ];

  it('still says what the captured answers say', async function () {
    const cargo = await cargoVersion();

    if (!cargo) {
      this.skip();
    }

    for (const requirement of sample) {
      const answer = await matchesAccordingToCargo(requirement, VERSIONS);

      assert.ok('matches' in answer, requirement);
      assert.deepEqual(
        matching(requirement, VERSIONS),
        [...answer.matches],
        `${requirement} (${cargo ?? ''})`,
      );
    }
  });
});
