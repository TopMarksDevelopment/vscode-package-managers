import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { checkAdvisories, severityOf, toVulnerability } from '../extension/advisories';
import type { Advisory } from '../extension/advisories';
import { parseConstraint, satisfies } from '../extension/constraints';
import { parseVersion } from '../extension/versions';

const FIXTURES = path.join(__dirname, 'fixtures');

function advisory(
  id: string,
  affectedVersions: string,
  overrides: Partial<Advisory> = {},
): Advisory {
  return { affectedVersions, id, severity: 'high', title: `Advisory ${id}`, ...overrides };
}

const ids = (advisories: readonly Advisory[]): string[] => advisories.map((entry) => entry.id);

describe('severityOf', () => {
  it("maps Packagist's CVSS names, showing medium as moderate", () => {
    assert.equal(severityOf('critical'), 'critical');
    assert.equal(severityOf('high'), 'high');
    assert.equal(severityOf('medium'), 'moderate');
    assert.equal(severityOf('low'), 'low');
    assert.equal(severityOf('HIGH'), 'high');
  });

  it('calls a missing or unrecognised severity unknown rather than guessing one', () => {
    for (const value of [null, undefined, '', 'none', 'severe', 3, {}]) {
      assert.equal(severityOf(value), 'unknown', String(value));
    }
  });
});

describe('checkAdvisories', () => {
  // Trimmed from what Packagist returned for twig/twig, so the ranges are the ones it really serves.
  const { advisories } = JSON.parse(
    readFileSync(path.join(FIXTURES, 'packagist', 'advisories.json'), 'utf8'),
  ) as { advisories: Record<string, Record<string, unknown>[]> };
  const twig = (advisories['twig/twig'] ?? []).map((entry): Advisory => ({
    affectedVersions: entry.affectedVersions as string,
    id: entry.advisoryId as string,
    severity: severityOf(entry.severity),
    title: entry.title as string,
  }));

  it('keeps the advisories whose affected versions include the locked version', () => {
    assert.deepEqual(ids(checkAdvisories('3.18.0', twig).affecting).sort(), [
      'PKSA-3mcc-k66d-pydb',
      'PKSA-8zx5-v2nz-58pb',
      'PKSA-h8hf-ytnd-5t9q',
      'PKSA-v3kg-5xkr-pykw',
      'PKSA-yd6k-t2gh-1m43',
    ]);
  });

  it('treats the end of a range as exclusive, and <= as inclusive', () => {
    assert.deepEqual(ids(checkAdvisories('3.26.0', twig).affecting).sort(), [
      'PKSA-8zx5-v2nz-58pb',
      'PKSA-yd6k-t2gh-1m43',
    ]);
    assert.deepEqual(checkAdvisories('3.27.0', twig).affecting, []);
  });

  it('reads a union of ranges, so a version between them is not affected', () => {
    const old = checkAdvisories('1.37.0', twig);

    assert.ok(ids(old.affecting).includes('PKSA-6cvh-gt46-wq7q'));
    assert.equal(
      ids(checkAdvisories('1.38.0', twig).affecting).includes('PKSA-6cvh-gt46-wq7q'),
      false,
    );
    assert.equal(
      ids(checkAdvisories('2.7.0', twig).affecting).includes('PKSA-6cvh-gt46-wq7q'),
      false,
    );
  });

  it('matches a v-prefixed or four-part lock version the way Composer would', () => {
    assert.deepEqual(
      ids(checkAdvisories('v3.18.0', [advisory('A', '>=3.18.0,<3.19.0')]).affecting),
      ['A'],
    );
    assert.deepEqual(
      ids(checkAdvisories('3.18.0.1', [advisory('A', '>=3.18.0,<3.19.0')]).affecting),
      ['A'],
    );
    assert.deepEqual(
      checkAdvisories('3.19.0.0', [advisory('A', '>=3.18.0,<3.19.0')]).affecting,
      [],
    );
  });

  it('does not call an advisory safe when its affected versions cannot be read', () => {
    const check = checkAdvisories('1.0.0', [
      advisory('GOOD', '<2.0.0'),
      advisory('BRANCH', 'dev-main'),
      advisory('EMPTY', ''),
      advisory('FLAG', '>=1.0@dev'),
    ]);

    assert.deepEqual(ids(check.affecting), ['GOOD']);
    assert.deepEqual(ids(check.unreadable), ['BRANCH', 'EMPTY', 'FLAG']);
  });

  it('cannot clear a version it cannot read', () => {
    const check = checkAdvisories('dev-main', [advisory('A', '<2.0.0')]);

    assert.deepEqual(check.affecting, []);
    assert.deepEqual(ids(check.unreadable), ['A']);
  });

  it('finds nothing to report when there are no advisories', () => {
    assert.deepEqual(checkAdvisories('1.0.0', []), { affecting: [], unreadable: [] });
  });
});

describe('affectedVersions as Composer reads them', () => {
  // Every row was produced by Composer's own parser (see the file's `generatedBy`), for the
  // constraint shapes Packagist's live advisories use: OR with `|`, AND with `,`, `<=`, `=` and RCs.
  const { rows } = JSON.parse(
    readFileSync(path.join(FIXTURES, 'advisory-verdicts.json'), 'utf8'),
  ) as { rows: [constraint: string, accepted: string[], rejected: string[]][] };

  it('has rows to check', () => {
    assert.ok(rows.length >= 30);
  });

  for (const [constraint, accepted, rejected] of rows) {
    it(`agrees with Composer about ${constraint}`, () => {
      const range = parseConstraint(constraint);
      assert.ok(range, `${constraint} should be readable`);

      for (const version of accepted) {
        const parsed = parseVersion(version);
        assert.ok(parsed && satisfies(parsed, range), `${constraint} should accept ${version}`);
      }

      for (const version of rejected) {
        const parsed = parseVersion(version);
        assert.ok(parsed && !satisfies(parsed, range), `${constraint} should reject ${version}`);
      }
    });
  }
});

describe('toVulnerability', () => {
  it('keeps what the view shows and drops the affected range', () => {
    assert.deepEqual(
      toVulnerability(
        advisory('PKSA-1', '<2.0.0', {
          cve: 'CVE-2026-1',
          link: 'https://example.test/advisory',
          severity: 'critical',
          title: 'Code injection',
        }),
      ),
      {
        advisoryUrl: 'https://example.test/advisory',
        cve: 'CVE-2026-1',
        id: 'PKSA-1',
        severity: 'critical',
        title: 'Code injection',
      },
    );
    assert.deepEqual(toVulnerability(advisory('PKSA-2', '<2.0.0', { severity: 'unknown' })), {
      id: 'PKSA-2',
      severity: 'unknown',
      title: 'Advisory PKSA-2',
    });
  });
});
