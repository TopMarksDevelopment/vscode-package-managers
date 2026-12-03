import assert from 'node:assert/strict';

import {
  compareVulnerabilities,
  distinctVulnerabilities,
  highestSeverity,
  SEVERITY_ORDER,
} from '../severity';

const advisory = (id: string, severity: (typeof SEVERITY_ORDER)[number]) => ({ id, severity });

describe('severity', () => {
  it('orders the most severe first, and an unknown one last', () => {
    assert.deepEqual(SEVERITY_ORDER, ['critical', 'high', 'moderate', 'low', 'unknown']);
  });

  it('sorts by severity, then by id', () => {
    const sorted = [
      advisory('B', 'low'),
      advisory('Z', 'critical'),
      advisory('A', 'low'),
      advisory('C', 'unknown'),
    ].sort(compareVulnerabilities);

    assert.deepEqual(
      sorted.map((entry) => entry.id),
      ['Z', 'A', 'B', 'C'],
    );
  });

  it('finds the most severe, or nothing for none', () => {
    assert.equal(highestSeverity([advisory('a', 'low'), advisory('b', 'high')]), 'high');
    assert.equal(highestSeverity([advisory('a', 'unknown')]), 'unknown');
    assert.equal(highestSeverity([]), undefined);
  });

  it('keeps one entry for an advisory that affects a package in several projects', () => {
    const distinct = distinctVulnerabilities([
      { ...advisory('GHSA-1', 'high'), title: 'first' },
      { ...advisory('GHSA-1', 'high'), title: 'second' },
      { ...advisory('GHSA-0', 'critical'), title: 'other' },
    ]);

    assert.deepEqual(
      distinct.map((entry) => entry.id),
      ['GHSA-0', 'GHSA-1'],
    );
    assert.equal(distinct[1]?.title, 'second', 'the later one stands for the advisory');
  });
});
