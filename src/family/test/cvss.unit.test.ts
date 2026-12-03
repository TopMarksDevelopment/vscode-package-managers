import assert from 'node:assert/strict';

import { baseScoreOfVector, severityOfScore } from '../extension/cvss';
import { assertFast } from './support/timing';

describe('baseScoreOfVector', () => {
  // The scores of CVSS v3.1's own examples and of the vectors in the captured OSV records.
  it('computes the base score of a v3.1 vector as the specification does', () => {
    for (const [vector, score] of [
      ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H', 9.8],
      ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H', 10],
      ['CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:H', 7.8],
      ['CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N', 6.1],
      ['CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N', 0],
    ] as const) {
      assert.equal(baseScoreOfVector(vector), score, vector);
    }
  });

  it('reads a v3.0 vector the same way, and ignores temporal and environmental metrics', () => {
    assert.equal(baseScoreOfVector('CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'), 9.8);
    assert.equal(
      baseScoreOfVector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H/E:P/RL:O/RC:C'),
      9.8,
    );
  });

  it('reads nothing it cannot be sure of: another version, a missing or repeated metric, a bad value', () => {
    for (const vector of [
      '',
      'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N',
      'AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
      'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H',
      'CVSS:3.1/AV:N/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
      'CVSS:3.1/AV:X/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
      `CVSS:3.1/${'AV:N/'.repeat(50_000)}`,
    ]) {
      assert.equal(baseScoreOfVector(vector), undefined, vector.slice(0, 40));
    }
  });

  it('reads past a metric it does not know, a "__proto__" one included, as it does a temporal one', () => {
    assert.equal(
      baseScoreOfVector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H/__proto__:H/constructor:X'),
      9.8,
    );
    assert.equal(({} as Record<string, unknown>).H, undefined);
  });

  it('reads a vector in time that grows with its length', () => {
    assertFast('vector', () => {
      for (let index = 0; index < 20_000; index += 1) {
        baseScoreOfVector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H');
      }
    });
  });
});

describe('severityOfScore', () => {
  it('names the bands CVSS gives, with moderate for medium and none as unknown', () => {
    assert.equal(severityOfScore(0), 'unknown');
    assert.equal(severityOfScore(0.1), 'low');
    assert.equal(severityOfScore(3.9), 'low');
    assert.equal(severityOfScore(4), 'moderate');
    assert.equal(severityOfScore(6.9), 'moderate');
    assert.equal(severityOfScore(7), 'high');
    assert.equal(severityOfScore(8.9), 'high');
    assert.equal(severityOfScore(9), 'critical');
    assert.equal(severityOfScore(10), 'critical');
  });
});
