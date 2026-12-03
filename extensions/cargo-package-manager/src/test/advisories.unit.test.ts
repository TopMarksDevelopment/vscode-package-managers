import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { affects, assess, parseAdvisory } from '../extension/advisories';
import type { Advisory } from '../extension/advisories';

/** Captured from OSV on 2026-10-29 and read unedited (see the README beside them). */
const OSV = path.join(__dirname, 'fixtures', 'osv');
const body = (id: string): unknown =>
  JSON.parse(readFileSync(path.join(OSV, `vuln-${id}.json`), 'utf8'));
const real = (id: string): Advisory => {
  const advisory = parseAdvisory(body(id), id);
  assert.ok(advisory, id);
  return advisory;
};

describe('parseAdvisory, against the captured records', () => {
  it('reads a GitHub advisory: text severity, a CVE, its aliases, and a link', () => {
    const advisory = real('GHSA-43w2-9j62-hq99');

    assert.equal(advisory.id, 'GHSA-43w2-9j62-hq99');
    assert.equal(advisory.severity, 'critical');
    assert.equal(advisory.title, 'Buffer overflow in SmallVec::insert_many');
    assert.equal(advisory.cve, 'CVE-2021-25900');
    assert.deepEqual(advisory.aliases, ['CVE-2021-25900', 'RUSTSEC-2021-0003']);
    assert.equal(advisory.url, 'https://nvd.nist.gov/vuln/detail/CVE-2021-25900');
    assert.equal(advisory.informational, undefined);
  });

  it('works a severity out of the CVSS vector when there is no text for it, as RustSec records have', () => {
    const advisory = real('RUSTSEC-2021-0003');

    assert.equal(advisory.severity, 'critical');
    assert.equal(advisory.url, 'https://rustsec.org/advisories/RUSTSEC-2021-0003.html');
    assert.equal(advisory.informational, undefined);
  });

  it('marks an informational advisory by what RustSec calls it, and gives it no severity', () => {
    const unmaintained = real('RUSTSEC-2024-0375');
    const unsound = real('RUSTSEC-2021-0145');

    assert.equal(unmaintained.informational, 'unmaintained');
    assert.equal(unmaintained.severity, 'unknown');
    assert.equal(unmaintained.title, '`atty` is unmaintained');
    assert.equal(unsound.informational, 'unsound');
    assert.deepEqual(unsound.aliases, ['GHSA-g98v-hv3f-hcfr']);
  });

  it('refuses a record that is not the one asked for, or is not a record', () => {
    assert.equal(parseAdvisory(body('GHSA-43w2-9j62-hq99'), 'RUSTSEC-2021-0003'), undefined);

    for (const value of [null, [], 'text', 7, {}, { id: 7 }]) {
      assert.equal(parseAdvisory(value, 'GHSA-43w2-9j62-hq99'), undefined);
    }
  });
});

describe('affects, against the captured ranges', () => {
  const smallvec = real('RUSTSEC-2021-0003');

  it('says a version is affected from `introduced` to just before `fixed`, in each range', () => {
    for (const [version, answer] of [
      ['0.6.2', 'no'],
      ['0.6.3', 'yes'],
      ['0.6.13', 'yes'],
      ['0.6.14', 'no'],
      ['0.9.0', 'no'],
      ['1.0.0', 'yes'],
      ['1.6.0', 'yes'],
      ['1.6.1', 'no'],
      ['1.7.0', 'no'],
    ] as const) {
      assert.equal(affects(smallvec, 'smallvec', version), answer, version);
    }
  });

  it('says every version is affected when nothing has fixed it: introduced at 0.0.0-0', () => {
    for (const id of ['RUSTSEC-2024-0375', 'RUSTSEC-2021-0145']) {
      for (const version of ['0.0.1', '0.2.14', '1.0.0', '2.0.0-rc.1']) {
        assert.equal(affects(real(id), 'atty', version), 'yes', `${id} ${version}`);
      }
    }
  });

  it('cannot say for a crate the record does not name, or a version that is not a version', () => {
    assert.equal(affects(smallvec, 'serde', '1.0.0'), 'unknown');
    assert.equal(affects(smallvec, 'smallvec', 'banana'), 'unknown');
  });
});

describe('affects, with the other ways a record says it', () => {
  const record = (affected: unknown): Advisory => {
    const advisory = parseAdvisory({ affected, id: 'X-1', summary: 's' }, 'X-1');
    assert.ok(advisory);
    return advisory;
  };
  const entry = (extra: Record<string, unknown>): Record<string, unknown> => ({
    package: { ecosystem: 'crates.io', name: 'foo' },
    ...extra,
  });

  it('reads `last_affected` as inclusive, events in any order, and an explicit list of versions', () => {
    const range = record([
      entry({
        ranges: [
          {
            events: [{ last_affected: '1.2.0' }, { introduced: '0' }, { introduced: '2.0.0' }],
            type: 'SEMVER',
          },
        ],
      }),
    ]);

    for (const [version, answer] of [
      ['0.0.1', 'yes'],
      ['1.2.0', 'yes'],
      ['1.2.1', 'no'],
      ['2.0.0', 'yes'],
    ] as const) {
      assert.equal(affects(range, 'foo', version), answer, version);
    }

    assert.equal(affects(record([entry({ versions: ['1.0.0', '1.0.1'] })]), 'foo', '1.0.1'), 'yes');
    assert.equal(affects(record([entry({ versions: ['1.0.0'] })]), 'foo', '1.0.1'), 'no');
  });

  it('reads an ECOSYSTEM range as a SEMVER one, and a GIT range as one it cannot', () => {
    const events = [{ introduced: '1.0.0' }, { fixed: '1.1.0' }];

    assert.equal(
      affects(record([entry({ ranges: [{ events, type: 'ECOSYSTEM' }] })]), 'foo', '1.0.5'),
      'yes',
    );
    assert.equal(
      affects(record([entry({ ranges: [{ events, type: 'GIT' }] })]), 'foo', '1.0.5'),
      'unknown',
    );
  });

  it('matches a crate name as crates.io does: without regard to case, and `-` as `_`', () => {
    const advisory = record([
      entry({ package: { ecosystem: 'crates.io', name: 'Serde_Json' }, versions: ['1.0.0'] }),
    ]);

    assert.equal(affects(advisory, 'serde-json', '1.0.0'), 'yes');
  });

  it('ignores an entry for another ecosystem', () => {
    const advisory = record([
      entry({ package: { ecosystem: 'npm', name: 'foo' }, versions: ['1.0.0'] }),
    ]);

    assert.equal(affects(advisory, 'foo', '1.0.0'), 'unknown');
  });
});

describe('assess', () => {
  const smallvec = [real('GHSA-43w2-9j62-hq99'), real('RUSTSEC-2021-0003')];

  it('lists one vulnerability once when it arrives under two ids, with both, and the worst severity', () => {
    const { affecting, unreadable } = assess(smallvec, 'smallvec', '1.6.0');

    assert.deepEqual(unreadable, []);
    assert.equal(affecting.length, 1);
    assert.equal(affecting[0]?.id, 'GHSA-43w2-9j62-hq99');
    assert.deepEqual(affecting[0]?.aliases, ['CVE-2021-25900', 'RUSTSEC-2021-0003']);
    assert.equal(affecting[0]?.severity, 'critical');
  });

  it('drops what the version is not in, since OSV’s own answer is not trusted alone', () => {
    assert.deepEqual(assess(smallvec, 'smallvec', '1.6.1'), { affecting: [], unreadable: [] });
  });

  it('keeps what it cannot read, named, and does not count it as affecting', () => {
    const { affecting, unreadable } = assess(smallvec, 'serde', '1.0.0');

    assert.deepEqual(affecting, []);
    assert.deepEqual(unreadable, ['GHSA-43w2-9j62-hq99']);
  });

  it('treats an advisory as informational when any record of it says so, and still lists it', () => {
    // GHSA-g98v-hv3f-hcfr was not fetched: this stands in for it, as OSV would answer.
    const twin = parseAdvisory(
      {
        affected: [
          {
            package: { ecosystem: 'crates.io', name: 'atty' },
            ranges: [{ events: [{ introduced: '0' }], type: 'SEMVER' }],
          },
        ],
        aliases: ['RUSTSEC-2021-0145'],
        database_specific: { severity: 'LOW' },
        id: 'GHSA-g98v-hv3f-hcfr',
        summary: 'Potential unaligned read in atty',
      },
      'GHSA-g98v-hv3f-hcfr',
    );

    assert.ok(twin);

    const { affecting } = assess(
      [real('RUSTSEC-2024-0375'), real('RUSTSEC-2021-0145'), twin],
      'atty',
      '0.2.14',
    );

    assert.deepEqual(
      affecting.map((entry) => [entry.id, entry.informational, entry.severity]),
      [
        ['GHSA-g98v-hv3f-hcfr', 'unsound', 'low'],
        ['RUSTSEC-2024-0375', 'unmaintained', 'unknown'],
      ],
    );
  });
});

describe('parseAdvisory, with hostile input', () => {
  it('shows text as text, cut to a length, and keeps only http and https links', () => {
    const advisory = parseAdvisory(
      {
        id: 'X-1',
        references: [
          { type: 'ADVISORY', url: 'javascript:alert(1)' },
          { type: 'WEB', url: 'data:text/html,hi' },
          { type: 'WEB', url: 'http://example.test/a' },
        ],
        summary: `<img src=x onerror=alert(1)>${'x'.repeat(2000)}`,
      },
      'X-1',
    );

    assert.equal(advisory?.url, 'http://example.test/a');
    assert.ok((advisory?.title.length ?? 0) <= 300);
    assert.match(advisory?.title ?? '', /^<img src=x/u);
  });

  it('takes a severity it does not know as unknown, never as low', () => {
    for (const database_specific of [{ severity: 'EXTREME' }, { severity: 7 }, {}]) {
      assert.equal(parseAdvisory({ database_specific, id: 'X-1' }, 'X-1')?.severity, 'unknown');
    }

    assert.equal(
      parseAdvisory({ id: 'X-1', severity: [{ score: 'CVSS:4.0/AV:N', type: 'CVSS_V4' }] }, 'X-1')
        ?.severity,
      'unknown',
    );
  });

  it('keeps "__proto__" and "constructor" as ordinary keys and pollutes nothing', () => {
    const advisory = parseAdvisory(
      JSON.parse(
        '{"id":"X-1","__proto__":{"polluted":1},"constructor":{"x":1},"database_specific":{"__proto__":{"severity":"CRITICAL"}},"aliases":["__proto__"]}',
      ),
      'X-1',
    );

    assert.equal(advisory?.severity, 'unknown');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('ignores a package named at more than 64 characters, the longest a crate’s name is', () => {
    const record = (name: string): unknown => ({
      affected: [{ package: { ecosystem: 'crates.io', name }, ranges: [] }],
      id: 'X-1',
    });

    assert.equal(parseAdvisory(record('a'.repeat(64)), 'X-1')?.affected.length, 1);
    assert.equal(parseAdvisory(record('a'.repeat(65)), 'X-1')?.affected.length, 0);
  });

  it('reads a very large record in time that grows with it, and says what it cannot read', () => {
    const events = Array.from({ length: 200_000 }, (_, index) => ({
      introduced: `1.${String(index)}.0`,
    }));
    const advisory = parseAdvisory(
      {
        affected: [
          {
            package: { ecosystem: 'crates.io', name: 'foo' },
            ranges: [{ events, type: 'SEMVER' }],
            versions: Array.from({ length: 200_000 }, (_, index) => `1.0.${String(index)}`),
          },
        ],
        id: 'X-1',
      },
      'X-1',
    );

    assertFast('large record', () => {
      assert.ok(advisory);
      assert.equal(affects(advisory, 'foo', '1.5.0'), 'unknown');
    });
  });
});
