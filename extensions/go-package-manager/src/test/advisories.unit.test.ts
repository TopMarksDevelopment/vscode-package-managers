import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { affects, assess, isAdvisoryId, parseAdvisory, withV } from '../extension/advisories';
import type { Advisory } from '../extension/advisories';

/**
 * Records written to OSV's schema for Go, not captured: a Go vulnerability database record (no
 * severity of its own) and the GitHub record that is its alias (a word and a CVSS vector). The
 * captured ones are read at the end of this file (`fixtures/osv`).
 */
const TEXT_GO = {
  aliases: ['CVE-2021-38561', 'GHSA-ppp9-7jff-5vj2'],
  affected: [
    {
      package: { ecosystem: 'Go', name: 'golang.org/x/text' },
      ranges: [{ events: [{ introduced: '0' }, { fixed: '0.3.7' }], type: 'SEMVER' }],
    },
  ],
  id: 'GO-2021-0113',
  references: [
    { type: 'WEB', url: 'javascript:alert(1)' },
    { type: 'ADVISORY', url: 'https://pkg.go.dev/vuln/GO-2021-0113' },
  ],
  summary: 'Out-of-bounds read in golang.org/x/text/language',
};
const TEXT_GHSA = {
  aliases: ['CVE-2021-38561', 'GO-2021-0113'],
  affected: [
    {
      package: { ecosystem: 'Go', name: 'golang.org/x/text' },
      ranges: [{ events: [{ introduced: '0' }, { fixed: '0.3.7' }], type: 'ECOSYSTEM' }],
    },
  ],
  database_specific: { severity: 'HIGH' },
  id: 'GHSA-ppp9-7jff-5vj2',
  summary: 'Panic in golang.org/x/text/language',
};

const read = (value: unknown, id: string) => {
  const advisory = parseAdvisory(value, id);
  assert.ok(advisory, id);
  return advisory;
};

describe('parseAdvisory and affects', () => {
  it('reads a record of the Go vulnerability database, and keeps only an http(s) link', () => {
    const advisory = read(TEXT_GO, 'GO-2021-0113');

    assert.equal(advisory.id, 'GO-2021-0113');
    assert.equal(advisory.url, 'https://pkg.go.dev/vuln/GO-2021-0113');
    assert.equal(advisory.cve, 'CVE-2021-38561');
    assert.equal(advisory.severity, 'unknown');
    assert.deepEqual(advisory.aliases, ['CVE-2021-38561', 'GHSA-ppp9-7jff-5vj2']);
  });

  it('checks a version against the ranges, with OSV’s versions written without the v', () => {
    const advisory = read(TEXT_GO, 'GO-2021-0113');

    for (const [version, verdict] of [
      ['v0.0.0-0', 'yes'],
      ['v0.1.0', 'yes'],
      ['v0.3.6', 'yes'],
      ['v0.3.7', 'no'],
      ['v0.3.8', 'no'],
      ['v1.0.0', 'no'],
      ['v0.3.7-rc.1', 'yes'],
    ] as const) {
      assert.equal(affects(advisory, 'golang.org/x/text', version), verdict, version);
    }
  });

  it('reads a listed version with or without the v, and a last_affected event', () => {
    const advisory = read(
      {
        affected: [
          {
            package: { ecosystem: 'Go', name: 'example.test/a' },
            ranges: [
              { events: [{ introduced: '1.0.0' }, { last_affected: '1.2.0' }], type: 'SEMVER' },
            ],
            versions: ['2.0.0'],
          },
        ],
        id: 'GHSA-aaaa-bbbb-cccc',
      },
      'GHSA-aaaa-bbbb-cccc',
    );

    assert.equal(affects(advisory, 'example.test/a', 'v1.2.0'), 'yes');
    assert.equal(affects(advisory, 'example.test/a', 'v1.2.1'), 'no');
    assert.equal(affects(advisory, 'example.test/a', 'v0.9.0'), 'no');
    assert.equal(affects(advisory, 'example.test/a', 'v2.0.0'), 'yes');
  });

  it('compares a module path as written: case matters, and another ecosystem is not this one', () => {
    const advisory = read(TEXT_GO, 'GO-2021-0113');

    assert.equal(affects(advisory, 'golang.org/x/Text', 'v0.1.0'), 'unknown');
    assert.equal(affects(advisory, 'golang.org/x/other', 'v0.1.0'), 'unknown');

    const crates = read(
      {
        affected: [
          {
            package: { ecosystem: 'crates.io', name: 'golang.org/x/text' },
            ranges: [{ events: [{ introduced: '0' }], type: 'SEMVER' }],
          },
        ],
        id: 'GHSA-aaaa-bbbb-cccc',
      },
      'GHSA-aaaa-bbbb-cccc',
    );

    assert.equal(affects(crates, 'golang.org/x/text', 'v0.1.0'), 'unknown');
  });

  it('says unknown, never no, for what it cannot read: a GIT range, a bad version, a cut list', () => {
    const git = read(
      {
        affected: [
          {
            package: { ecosystem: 'Go', name: 'example.test/a' },
            ranges: [{ events: [{ introduced: 'abcdef123456' }], type: 'GIT' }],
          },
        ],
        id: 'GHSA-aaaa-bbbb-cccc',
      },
      'GHSA-aaaa-bbbb-cccc',
    );
    const bad = read(
      {
        affected: [
          {
            package: { ecosystem: 'Go', name: 'example.test/a' },
            ranges: [{ events: [{ introduced: '0' }, { fixed: 'not a version' }], type: 'SEMVER' }],
          },
        ],
        id: 'GHSA-aaaa-bbbb-cccc',
      },
      'GHSA-aaaa-bbbb-cccc',
    );
    const cut = read(
      {
        affected: [
          {
            package: { ecosystem: 'Go', name: 'example.test/a' },
            ranges: Array.from({ length: 21 }, () => ({
              events: [{ introduced: '5.0.0' }],
              type: 'SEMVER',
            })),
          },
        ],
        id: 'GHSA-aaaa-bbbb-cccc',
      },
      'GHSA-aaaa-bbbb-cccc',
    );

    for (const advisory of [git, bad, cut]) {
      assert.equal(affects(advisory, 'example.test/a', 'v1.0.0'), 'unknown');
    }

    assert.equal(affects(git, 'example.test/a', 'not a version'), 'unknown');
  });

  it('refuses a record that is another’s, an id that cannot be one, and what is not a record', () => {
    assert.equal(parseAdvisory(TEXT_GO, 'GO-2021-9999'), undefined);
    assert.equal(parseAdvisory({ ...TEXT_GO, id: '../x' }, '../x'), undefined);
    assert.equal(parseAdvisory([], 'GO-2021-0113'), undefined);
    assert.equal(parseAdvisory('GO-2021-0113', 'GO-2021-0113'), undefined);
    assert.equal(parseAdvisory(null, 'GO-2021-0113'), undefined);

    for (const id of [
      '',
      'x',
      '../../etc',
      'GO-2021-0113/../..',
      'GO 2021',
      'GO-2021-0113\n',
      'A'.repeat(65),
    ]) {
      assert.equal(isAdvisoryId(id), false, id);
    }
  });

  it('cuts a title, an alias list and a pile of ranges to what it reads', () => {
    const advisory = read(
      {
        ...TEXT_GO,
        aliases: Array.from({ length: 100 }, (_, index) => `CVE-2021-${String(1000 + index)}`),
        summary: 'x'.repeat(10_000),
      },
      'GO-2021-0113',
    );

    assert.ok(advisory.title.length <= 300);
    assert.ok(advisory.aliases.length <= 20);
  });

  it('ignores a package named at more than 512 characters, far longer than any module path', () => {
    const record = (name: string): unknown => ({
      affected: [{ package: { ecosystem: 'Go', name }, ranges: [] }],
      id: 'GO-2021-0113',
    });

    assert.equal(parseAdvisory(record('a'.repeat(512)), 'GO-2021-0113')?.affected.length, 1);
    assert.equal(parseAdvisory(record('a'.repeat(513)), 'GO-2021-0113')?.affected.length, 0);
  });

  it('reads a hostile record with __proto__ keys, deep nesting and huge arrays quickly', () => {
    const hostile = JSON.parse(
      `{"id":"GO-2021-0113","__proto__":{"polluted":true},"affected":[{"package":{"ecosystem":"Go","name":"example.test/a"},"__proto__":{"x":1},"ranges":[{"type":"SEMVER","events":${JSON.stringify(
        Array.from({ length: 5000 }, (_, index) => ({ introduced: `${String(index)}.0.0` })),
      )}}],"versions":${JSON.stringify(Array.from({ length: 50_000 }, (_, index) => `1.0.${String(index)}`))}}]}`,
    ) as unknown;

    assertFast(
      'a hostile record',
      () => {
        const advisory = parseAdvisory(hostile, 'GO-2021-0113');
        assert.ok(advisory);
        // 1.0.0 is among the first 10,000 versions it lists, which is as far as it reads.
        assert.equal(affects(advisory, 'example.test/a', 'v1.0.0'), 'yes');
      },
      3000,
    );
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

describe('assess', () => {
  it('joins a Go record and its GitHub alias into one finding, named by GitHub’s, with its severity', () => {
    const goRecord = read(TEXT_GO, 'GO-2021-0113');
    const ghsa = read(TEXT_GHSA, 'GHSA-ppp9-7jff-5vj2');
    const { affecting, unreadable } = assess([goRecord, ghsa], 'golang.org/x/text', 'v0.3.6');

    assert.deepEqual(unreadable, []);
    assert.equal(affecting.length, 1);
    assert.equal(affecting[0]?.id, 'GHSA-ppp9-7jff-5vj2');
    assert.equal(affecting[0]?.severity, 'high');
    assert.deepEqual(affecting[0]?.aliases, ['CVE-2021-38561', 'GO-2021-0113']);
    assert.equal(affecting[0]?.cve, 'CVE-2021-38561');
    assert.equal(affecting[0]?.url, 'https://pkg.go.dev/vuln/GO-2021-0113');
  });

  it('reports nothing for a version past the fix, and names a record it could not check', () => {
    const goRecord = read(TEXT_GO, 'GO-2021-0113');

    assert.deepEqual(assess([goRecord], 'golang.org/x/text', 'v0.3.7').affecting, []);

    const unclear = read(
      {
        affected: [
          {
            package: { ecosystem: 'Go', name: 'golang.org/x/text' },
            ranges: [{ events: [{ introduced: 'abcdef' }], type: 'GIT' }],
          },
        ],
        id: 'GO-2022-0001',
      },
      'GO-2022-0001',
    );
    const result = assess([unclear], 'golang.org/x/text', 'v0.3.7');

    assert.deepEqual(result.affecting, []);
    assert.deepEqual(result.unreadable, ['GO-2022-0001']);
  });
});

describe('withV', () => {
  it('spells OSV’s Go versions as Go writes them, and 0 as the lowest', () => {
    assert.equal(withV('0.3.7'), 'v0.3.7');
    assert.equal(withV('v0.3.7'), 'v0.3.7');
    assert.equal(withV('0'), 'v0.0.0-0');
  });
});

/** Captured from OSV on 2026-11-03 and read unedited (see the README beside them). */
const CAPTURED = path.join(__dirname, 'fixtures', 'osv');
const real = (id: string): Advisory =>
  read(JSON.parse(readFileSync(path.join(CAPTURED, `vuln-${id}.json`), 'utf8')), id);

describe('the captured records of GO-2022-1059', () => {
  it('cover golang.org/x/text before v0.3.8 and nothing from it on, with the versions written without the v', () => {
    const go = real('GO-2022-1059');

    for (const [version, verdict] of [
      ['v0.1.0', 'yes'],
      ['v0.3.7', 'yes'],
      ['v0.3.8', 'no'],
      ['v0.43.0', 'no'],
    ] as const) {
      assert.equal(affects(go, 'golang.org/x/text', version), verdict, version);
    }

    // The record names the module, not the package it is about.
    assert.equal(affects(go, 'golang.org/x/text/language', 'v0.3.7'), 'unknown');
  });

  it('join into one finding named by GitHub’s record, high, with the CVE and the advisory link', () => {
    const records = [real('GO-2022-1059'), real('GHSA-69ch-w2m2-3vjp')];

    assert.deepEqual(assess(records, 'golang.org/x/text', 'v0.3.7'), {
      affecting: [
        {
          aliases: ['CVE-2022-32149', 'GO-2022-1059'],
          cve: 'CVE-2022-32149',
          id: 'GHSA-69ch-w2m2-3vjp',
          severity: 'high',
          title: 'golang.org/x/text/language Denial of service via crafted Accept-Language header',
          url: 'https://nvd.nist.gov/vuln/detail/CVE-2022-32149',
        },
      ],
      unreadable: [],
    });
    assert.deepEqual(assess(records, 'golang.org/x/text', 'v0.3.8'), {
      affecting: [],
      unreadable: [],
    });
  });
});
