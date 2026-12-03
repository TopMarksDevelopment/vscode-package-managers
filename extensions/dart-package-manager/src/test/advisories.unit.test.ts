import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import type { Advisory } from '../extension/advisories';
import { affects, assess, parseAdvisory } from '../extension/advisories';
import { Osv } from '../extension/osv';

/** Real: what OSV answered on 2026-11-19 (see `fixtures/osv/README.md`). */
const captured = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'osv', `${name}.json`), 'utf8'));
const GHSA = 'GHSA-4rgh-jx4f-qfcq';

/** Synthetic: a record of the Pub ecosystem, written to OSV's schema, for one rule at a time. */
function record(overrides: Record<string, unknown> = {}, affected: unknown[] = [range()]): unknown {
  return {
    affected,
    aliases: [],
    id: 'GHSA-aaaa-bbbb-cccc',
    summary: 'sample reads a file it should not',
    ...overrides,
  };
}

function range(
  events: readonly Record<string, string>[] = [{ introduced: '0' }, { fixed: '1.2.0+3' }],
  extra: Record<string, unknown> = {},
): unknown {
  return {
    package: { ecosystem: 'Pub', name: 'sample' },
    ranges: [{ events, type: 'ECOSYSTEM' }],
    ...extra,
  };
}

const read = (value: unknown, id = 'GHSA-aaaa-bbbb-cccc'): Advisory => {
  const advisory = parseAdvisory(value, id);

  assert.ok(advisory, id);
  return advisory;
};

describe('the OSV record of http, as captured', () => {
  const advisory = read(captured(`vuln-${GHSA}`), GHSA);

  it('is read with GitHub’s severity word, its CVE and its page', () => {
    assert.equal(advisory.severity, 'moderate');
    assert.equal(advisory.cve, 'CVE-2020-35669');
    assert.equal(advisory.id, GHSA);
    assert.match(advisory.url ?? '', /^https:\/\//u);
  });

  it('affects the versions it lists, builds included, and not the fixed one', () => {
    assert.equal(affects(advisory, 'http', '0.13.0'), 'yes');
    assert.equal(affects(advisory, 'http', '0.11.3+17'), 'yes');
    assert.equal(affects(advisory, 'http', '0.13.3'), 'no');
    assert.equal(affects(advisory, 'http', '1.2.0'), 'no');
  });

  it('compares a name as written, so another case is another package', () => {
    assert.equal(affects(advisory, 'Http', '0.13.0'), 'unknown');
    assert.equal(affects(advisory, 'dio', '0.13.0'), 'unknown');
  });

  it('is found by assess for 0.13.0 and not for 1.2.0', () => {
    assert.deepEqual(
      assess([advisory], 'http', '0.13.0').affecting.map((finding) => finding.id),
      [GHSA],
    );
    assert.deepEqual(assess([advisory], 'http', '1.2.0'), { affecting: [], unreadable: [] });
  });
});

describe('a range, read in pub_semver’s order (synthetic)', () => {
  it('starts at the lowest version there is, which is a pre-release of 0.0.0', () => {
    const advisory = read(record());

    for (const version of ['0.0.0-0', '0.0.0', '1.0.0', '1.2.0+2', '1.2.0-dev.1']) {
      assert.equal(affects(advisory, 'sample', version), 'yes', version);
    }
  });

  it('ends at the fix, a build of it counting as after the version without one', () => {
    const advisory = read(record());

    assert.equal(affects(advisory, 'sample', '1.2.0'), 'yes');
    assert.equal(affects(advisory, 'sample', '1.2.0+3'), 'no');
    assert.equal(affects(advisory, 'sample', '1.2.0+4'), 'no');
    assert.equal(affects(advisory, 'sample', '1.2.1'), 'no');
  });

  it('puts a pre-release of a version before the version, for introduced and fixed alike', () => {
    const advisory = read(record({}, [range([{ introduced: '2.0.0' }, { fixed: '3.0.0' }])]));

    assert.equal(affects(advisory, 'sample', '2.0.0-beta.1'), 'no');
    assert.equal(affects(advisory, 'sample', '2.0.0'), 'yes');
    assert.equal(affects(advisory, 'sample', '3.0.0-beta.1'), 'yes');
    assert.equal(affects(advisory, 'sample', '3.0.0'), 'no');
  });

  it('takes a version the record lists as affected, whatever its ranges say', () => {
    const advisory = read(
      record({}, [range([{ introduced: '0' }, { fixed: '1.0.0' }], { versions: ['1.5.0'] })]),
    );

    assert.equal(affects(advisory, 'sample', '1.5.0'), 'yes');
    assert.equal(affects(advisory, 'sample', '1.5.1'), 'no');
  });

  it('does not clear a version on a range it cannot read, or on a list that was cut', () => {
    const git = read(
      record({}, [
        {
          package: { ecosystem: 'Pub', name: 'sample' },
          ranges: [{ events: [{ introduced: 'abc123' }], type: 'GIT' }],
        },
      ]),
    );
    const odd = read(record({}, [range([{ introduced: '1.0' }, { fixed: '2.0.0' }])]));
    const cut = read(
      record({}, [
        range([{ introduced: '0' }, { fixed: '1.0.0' }], {
          versions: Array.from({ length: 10_001 }, (_, index) => `0.0.${String(index)}`),
        }),
      ]),
    );

    assert.equal(affects(git, 'sample', '1.0.0'), 'unknown');
    assert.equal(affects(odd, 'sample', '1.5.0'), 'unknown');
    assert.equal(affects(cut, 'sample', '5.0.0'), 'unknown');
  });

  it('says it cannot tell for a version that is not one', () => {
    for (const version of ['latest', '1.0', '', '1.0.0.0', '01.0.0 ']) {
      assert.equal(affects(read(record()), 'sample', version), 'unknown', version);
    }
  });
});

describe('a hostile record (synthetic)', () => {
  it('is refused when it is another record’s, has no object body or an id that could not be one', () => {
    assert.equal(
      parseAdvisory(record({ id: 'GHSA-aaaa-bbbb-dddd' }), 'GHSA-aaaa-bbbb-cccc'),
      undefined,
    );

    for (const body of [null, 'text', [], 7, { id: 5 }]) {
      assert.equal(parseAdvisory(body, 'GHSA-aaaa-bbbb-cccc'), undefined);
    }

    assert.equal(parseAdvisory(record({ id: '../etc/passwd' }), '../etc/passwd'), undefined);
  });

  it('ignores an affected entry of another ecosystem, and one whose name is too long', () => {
    const other = read(
      record({}, [{ package: { ecosystem: 'npm', name: 'sample' }, versions: ['1.0.0'] }]),
    );
    const long = read(
      record({}, [{ package: { ecosystem: 'Pub', name: 'x'.repeat(65) }, versions: ['1.0.0'] }]),
    );

    assert.equal(affects(other, 'sample', '1.0.0'), 'unknown');
    assert.equal(affects(long, 'x'.repeat(65), '1.0.0'), 'unknown');
  });

  it('cuts a title, takes no link that is not http or https, and reads no more aliases than it should', () => {
    const advisory = read(
      record({
        aliases: Array.from({ length: 100 }, (_, index) => `CVE-2099-${String(1000 + index)}`),
        references: [
          { type: 'ADVISORY', url: 'javascript:alert(1)' },
          { type: 'WEB', url: 'file:///etc/passwd' },
        ],
        summary: 'T'.repeat(5000),
      }),
    );

    assert.ok(advisory.title.length <= 300);
    assert.equal(advisory.url, undefined);
    assert.ok(advisory.aliases.length <= 20);
  });

  it('reads a record with a __proto__ key as data, and with a severity nobody scored as unknown', () => {
    const advisory = read(
      JSON.parse(
        '{"id":"GHSA-aaaa-bbbb-cccc","__proto__":{"polluted":true},"affected":[],"database_specific":{"severity":"__proto__"}}',
      ),
    );

    assert.equal(advisory.severity, 'unknown');
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);
  });

  it('does not take ten thousand events or a hundred ranges for more than it reads', () => {
    const events = Array.from({ length: 5000 }, (_, index) => ({
      introduced: `1.0.${String(index)}`,
    }));
    const advisory = read(record({}, [range(events)]));

    assert.equal(affects(advisory, 'sample', '9.9.9'), 'unknown');
  });
});

describe('OSV, asked through the family’s client for the Pub ecosystem', () => {
  let server: LocalServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('puts the name and version of a package to OSV as the Pub ecosystem, and nothing else', async () => {
    const bodies: unknown[] = [];

    server = await serve((request, response) => {
      let text = '';
      request.on('data', (chunk: Buffer) => (text += chunk.toString()));
      request.on('end', () => {
        bodies.push(JSON.parse(text));
        json(response, captured('querybatch-http-0.13.0'));
      });
    });

    const osv = new Osv(createFetchHttpClient('test'), { base: server.origin });
    const answers = await osv.query([{ name: 'http', version: '0.13.0' }]);

    assert.deepEqual(bodies, [
      { queries: [{ package: { ecosystem: 'Pub', name: 'http' }, version: '0.13.0' }] },
    ]);
    assert.deepEqual(answers, [{ ids: [GHSA] }]);
    assert.equal(server.requests[0]?.authorization, undefined);
  });

  it('reads the record it names with the Pub reader', async () => {
    server = await serve((_request, response) => json(response, captured(`vuln-${GHSA}`)));

    const osv = new Osv(createFetchHttpClient('test'), { base: server.origin });
    const advisory = await osv.advisory(GHSA);

    assert.equal(affects(advisory, 'http', '0.13.0'), 'yes');
  });
});
