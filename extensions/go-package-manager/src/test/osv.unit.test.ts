import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { HttpClient } from '../../../../src/family/extension/http';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { OSV_BATCH_SIZE, Osv, osvVersion } from '../extension/osv';

interface Call {
  readonly body: unknown;
  readonly method: string | undefined;
  readonly url: string;
}

function answering(status: number, body: unknown): { calls: Call[]; http: HttpClient } {
  const calls: Call[] = [];

  return {
    calls,
    http: (url, options) => {
      calls.push({
        body: options?.body === undefined ? undefined : (JSON.parse(options.body) as unknown),
        method: options?.method,
        url,
      });

      return Promise.resolve({ json: () => Promise.resolve(body), status });
    },
  };
}

describe('Osv.query', () => {
  it('asks about modules of the Go ecosystem by path and version, and nothing else', async () => {
    const { calls, http } = answering(200, { results: [{}, { vulns: [{ id: 'GO-2021-0113' }] }] });
    const answers = await new Osv(http).query([
      { name: 'golang.org/x/text', version: 'v0.3.6' },
      { name: 'github.com/Foo/Bar', version: 'v1.0.0-rc.1' },
    ]);

    assert.deepEqual(answers, [{ ids: [] }, { ids: ['GO-2021-0113'] }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, 'https://api.osv.dev/v1/querybatch');
    assert.equal(calls[0]?.method, 'POST');
    assert.deepEqual(calls[0]?.body, {
      queries: [
        { package: { ecosystem: 'Go', name: 'golang.org/x/text' }, version: '0.3.6' },
        { package: { ecosystem: 'Go', name: 'github.com/Foo/Bar' }, version: '1.0.0-rc.1' },
      ],
    });
  });

  it('spells a version as OSV’s Go records do, in one place', () => {
    assert.equal(osvVersion('v0.3.6'), '0.3.6');
    assert.equal(osvVersion('0.3.6'), '0.3.6');
  });

  it('is never asked more than a batch at once', async () => {
    const { http } = answering(200, { results: [] });
    const queries = Array.from({ length: OSV_BATCH_SIZE + 1 }, (_, index) => ({
      name: `example.test/m${String(index)}`,
      version: 'v1.0.0',
    }));

    await assert.rejects(new Osv(http).query(queries), { message: /modules/u, name: 'RangeError' });
  });

  it('calls an answer incomplete, never empty, when it cannot be the whole', async () => {
    const { http } = answering(200, {
      results: [
        { next_page_token: 'more', vulns: [{ id: 'GO-2021-0113' }] },
        { vulns: [{ id: '../../etc/passwd' }] },
        {
          vulns: Array.from({ length: 201 }, (_, index) => ({
            id: `GHSA-aaaa-bbbb-${String(index).padStart(4, '0')}`,
          })),
        },
        'not an object',
        { vulns: 'nope' },
        {},
      ],
    });

    assert.deepEqual(
      await new Osv(http).query(
        Array.from({ length: 6 }, () => ({ name: 'example.test/a', version: 'v1.0.0' })),
      ),
      [
        { incomplete: true },
        { incomplete: true },
        { incomplete: true },
        { incomplete: true },
        { incomplete: true },
        { ids: [] },
      ],
    );
  });

  it('rejects an answer it cannot read or that is not for every question, naming a host, not an address', async () => {
    for (const [status, body] of [
      [500, { results: [] }],
      [200, { results: [{}, {}] }],
      [200, 'text'],
      [200, { results: 'x' }],
    ] as const) {
      const { http } = answering(status, body);

      await assert.rejects(
        new Osv(http).query([{ name: 'example.test/a', version: 'v1.0.0' }]),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.ok(!error.message.includes('https://'), error.message);
          return true;
        },
      );
    }
  });
});

describe('Osv.advisory', () => {
  const RECORD = {
    affected: [
      {
        package: { ecosystem: 'Go', name: 'golang.org/x/text' },
        ranges: [{ events: [{ introduced: '0' }, { fixed: '0.3.7' }], type: 'SEMVER' }],
      },
    ],
    id: 'GO-2021-0113',
    summary: 'Out-of-bounds read',
  };

  it('reads a record once, keeps it, and asks again after expire', async () => {
    const { calls, http } = answering(200, RECORD);
    const osv = new Osv(http);

    assert.equal((await osv.advisory('GO-2021-0113')).id, 'GO-2021-0113');
    await osv.advisory('GO-2021-0113');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, 'https://api.osv.dev/v1/vulns/GO-2021-0113');
    osv.expire();
    await osv.advisory('GO-2021-0113');
    assert.equal(calls.length, 2);
  });

  it('refuses an id that cannot be one without asking, and a record that is another’s', async () => {
    const { calls, http } = answering(200, { ...RECORD, id: 'GO-2021-9999' });

    for (const id of ['../x', 'GO 2021', '', 'a'.repeat(100)]) {
      await assert.rejects(new Osv(http).advisory(id), /not a valid advisory id/u, id);
    }

    assert.equal(calls.length, 0);
    await assert.rejects(new Osv(http).advisory('GO-2021-0113'), /could not be read/u);
  });

  it('does not keep a failure, so the next request tries again', async () => {
    let status = 500;
    let asked = 0;
    const http: HttpClient = () => {
      asked++;
      return Promise.resolve({ json: () => Promise.resolve(RECORD), status });
    };
    const osv = new Osv(http);

    await assert.rejects(osv.advisory('GO-2021-0113'));
    status = 200;
    assert.equal((await osv.advisory('GO-2021-0113')).id, 'GO-2021-0113');
    assert.equal(asked, 2);
  });

  it('works over a real connection with no credential, to a base that only a test can name', async () => {
    const server = await serve((request, response) => {
      if (request.url === '/v1/vulns/GO-2021-0113') {
        json(response, RECORD);
      } else {
        response.writeHead(404);
        response.end();
      }
    });

    try {
      const osv = new Osv(createFetchHttpClient('test'), { base: server.origin });

      assert.equal((await osv.advisory('GO-2021-0113')).title, 'Out-of-bounds read');
      await assert.rejects(osv.advisory('GO-2021-0114'), /was not found/u);
      assert.ok(server.requests.every((request) => request.authorization === undefined));
    } finally {
      await server.close();
    }
  });
});

/** Captured from OSV on 2026-11-03 and served unedited (see the README beside them). */
const CAPTURED = path.join(__dirname, 'fixtures', 'osv');
const captured = (name: string): string => readFileSync(path.join(CAPTURED, name), 'utf8');

describe('Osv, against the captured answers', () => {
  const IDS = ['GHSA-69ch-w2m2-3vjp', 'GO-2022-1059', 'GO-2026-5970', 'GO-2026-6629'];
  const bodies: string[] = [];
  let server: LocalServer;
  let osv: Osv;

  before(async () => {
    server = await serve((request, response) => {
      const chunks: Buffer[] = [];

      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const id = /^\/v1\/vulns\/(GO-2022-1059|GHSA-69ch-w2m2-3vjp)$/u.exec(
          request.url ?? '',
        )?.[1];

        if (request.method === 'POST' && request.url === '/v1/querybatch') {
          bodies.push(Buffer.concat(chunks).toString('utf8'));
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(captured('querybatch-x-text-0.3.7-both-spellings.json'));
        } else if (id) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(captured(`vuln-${id}.json`));
        } else {
          response.writeHead(404);
          response.end();
        }
      });
    });
    osv = new Osv(createFetchHttpClient('test'), { base: server.origin });
  });

  after(async () => {
    await server.close();
  });

  it('asks in the spelling OSV answered for, and reads the ids of a version known to be affected', async () => {
    const answers = await osv.query([
      { name: 'golang.org/x/text', version: 'v0.3.7' },
      { name: 'golang.org/x/text', version: '0.3.7' },
    ]);

    assert.deepEqual(answers, [{ ids: IDS }, { ids: IDS }]);
    // The capture asked for `0.3.7` and `v0.3.7` and got the same answer for both; the client
    // sends the spelling OSV's own records use.
    assert.deepEqual(JSON.parse(bodies[0] ?? ''), {
      queries: [
        { package: { ecosystem: 'Go', name: 'golang.org/x/text' }, version: '0.3.7' },
        { package: { ecosystem: 'Go', name: 'golang.org/x/text' }, version: '0.3.7' },
      ],
    });
  });

  it('reads both records of one vulnerability: the Go database’s with no severity, GitHub’s with one', async () => {
    const go = await osv.advisory('GO-2022-1059');
    const ghsa = await osv.advisory('GHSA-69ch-w2m2-3vjp');

    assert.equal(go.severity, 'unknown');
    assert.equal(go.cve, 'CVE-2022-32149');
    assert.deepEqual(go.aliases, ['CVE-2022-32149', 'GHSA-69ch-w2m2-3vjp']);
    assert.equal(
      go.title,
      'Denial of service via crafted Accept-Language header in golang.org/x/text/language',
    );
    assert.equal(
      go.url,
      'https://groups.google.com/g/golang-announce/c/-hjNw559_tE/m/KlGTfid5CAAJ',
      'no ADVISORY reference, so the first WEB one',
    );
    assert.equal(ghsa.severity, 'high');
    assert.equal(ghsa.url, 'https://nvd.nist.gov/vuln/detail/CVE-2022-32149');
    assert.ok(server.requests.every((request) => request.authorization === undefined));
  });
});
