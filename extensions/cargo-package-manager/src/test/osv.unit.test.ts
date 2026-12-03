import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { Osv, OSV_BATCH_SIZE } from '../extension/osv';

/** Captured from OSV on 2026-10-29 and served unedited (see the README beside them). */
const OSV = path.join(__dirname, 'fixtures', 'osv');
const captured = (name: string): string => readFileSync(path.join(OSV, name), 'utf8');

async function read(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks).toString('utf8');
}

describe('Osv, against the captured answers', () => {
  let server: LocalServer;
  let bodies: string[];
  let headers: IncomingMessage['headers'][];
  let batch: (body: string) => string | number;
  let osv: Osv;

  before(async () => {
    server = await serve((request, response) => {
      void read(request).then((body) => {
        bodies.push(body);
        headers.push(request.headers);

        const id = /^\/v1\/vulns\/([^/?]+)$/u.exec(request.url ?? '')?.[1];
        const file = id ? `vuln-${decodeURIComponent(id)}.json` : undefined;

        if (request.method === 'POST' && request.url === '/v1/querybatch') {
          const answer = batch(body);

          if (typeof answer === 'number') {
            response.writeHead(answer);
            response.end();
          } else {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(answer);
          }
        } else if (request.method === 'GET' && file && /^[\w.-]+$/u.test(file)) {
          let content: string | undefined;

          try {
            content = captured(file);
          } catch {
            content = undefined;
          }

          response.writeHead(content === undefined ? 404 : 200, {
            'content-type': 'application/json',
          });
          response.end(content ?? '{"code":5,"message":"Bug not found."}');
        } else {
          response.writeHead(404);
          response.end();
        }
      });
    });
  });

  beforeEach(() => {
    bodies = [];
    headers = [];
    server.requests.length = 0;
    batch = () => captured('querybatch-smallvec-atty-serde.json');
    osv = new Osv(createFetchHttpClient('top-marks-cargo-package-manager/test'), {
      base: server.origin,
    });
  });

  after(() => server.close());

  it('asks about each crate and version in one POST, with nothing else, and reads the ids back in order', async () => {
    const answers = await osv.query([
      { name: 'smallvec', version: '1.6.0' },
      { name: 'atty', version: '0.2.14' },
      { name: 'serde', version: '1.0.229' },
    ]);

    assert.equal(server.requests.length, 1);
    assert.deepEqual(JSON.parse(bodies[0] ?? ''), {
      queries: [
        { package: { ecosystem: 'crates.io', name: 'smallvec' }, version: '1.6.0' },
        { package: { ecosystem: 'crates.io', name: 'atty' }, version: '0.2.14' },
        { package: { ecosystem: 'crates.io', name: 'serde' }, version: '1.0.229' },
      ],
    });
    assert.equal(headers[0]?.['content-type'], 'application/json');
    assert.equal(headers[0]?.['user-agent'], 'top-marks-cargo-package-manager/test');
    assert.equal(headers[0]?.authorization, undefined);
    assert.deepEqual(answers, [
      { ids: ['GHSA-43w2-9j62-hq99', 'RUSTSEC-2021-0003'] },
      { ids: ['GHSA-g98v-hv3f-hcfr', 'RUSTSEC-2021-0145', 'RUSTSEC-2024-0375'] },
      { ids: [] },
    ]);
  });

  it('asks about at most so many at once, and leaves the batching to the caller', async () => {
    const queries = Array.from({ length: OSV_BATCH_SIZE + 1 }, (_, index) => ({
      name: `crate-${String(index)}`,
      version: '1.0.0',
    }));

    await assert.rejects(osv.query(queries), { message: /crates/u, name: 'RangeError' });
    assert.equal(server.requests.length, 0);
  });

  it('refuses an answer that does not have one result for each question, and a status that is not 200', async () => {
    batch = () => '{"results":[{}]}';
    await assert.rejects(
      osv.query([
        { name: 'a', version: '1.0.0' },
        { name: 'b', version: '1.0.0' },
      ]),
      /could not be read/u,
    );

    batch = () => 'not json';
    await assert.rejects(osv.query([{ name: 'a', version: '1.0.0' }]));

    batch = () => 500;
    await assert.rejects(
      osv.query([{ name: 'a', version: '1.0.0' }]),
      (error: unknown) =>
        (error as Error).message === `${server.host} answered 500 for the advisory query.`,
    );
  });

  it('says an answer is incomplete, never that it is empty, when it has a page token, an id that is not one, or too many', async () => {
    batch = () =>
      JSON.stringify({
        results: [
          { next_page_token: 'abc', vulns: [{ id: 'RUSTSEC-2021-0003' }] },
          { vulns: [{ id: 'RUSTSEC-2021-0003' }, { id: '../../etc/passwd' }] },
          {
            vulns: Array.from({ length: 500 }, (_, index) => ({
              id: `RUSTSEC-2021-${String(1000 + index)}`,
            })),
          },
          { vulns: 'nonsense' },
        ],
      });

    const answers = await osv.query(
      ['a', 'b', 'c', 'd'].map((name) => ({ name, version: '1.0.0' })),
    );

    assert.deepEqual(
      answers.map((answer) => ('incomplete' in answer ? 'incomplete' : answer.ids.length)),
      ['incomplete', 'incomplete', 'incomplete', 'incomplete'],
    );
  });

  it('reads a record from /v1/vulns/{id}, and keeps it for the session', async () => {
    const advisory = await osv.advisory('RUSTSEC-2021-0003');
    await osv.advisory('RUSTSEC-2021-0003');

    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0]?.url, '/v1/vulns/RUSTSEC-2021-0003');
    assert.equal(advisory.id, 'RUSTSEC-2021-0003');
    assert.equal(advisory.severity, 'critical');

    osv.expire();
    await osv.advisory('RUSTSEC-2021-0003');
    assert.equal(server.requests.length, 2);
  });

  it('asks nothing for an id that could not be one, so no other text reaches a path', async () => {
    for (const id of ['../x', 'a/b', 'RUSTSEC-2021-0003?x=1', '', '__proto__', 'A'.repeat(65)]) {
      await assert.rejects(osv.advisory(id), /not a valid advisory id/u, id);
    }

    assert.equal(server.requests.length, 0);
  });

  it('says what is wrong with a record it cannot use: missing, or not the one asked for', async () => {
    await assert.rejects(osv.advisory('RUSTSEC-2099-0001'), /was not found/u);
    await assert.rejects(
      new Osv(
        (url) =>
          Promise.resolve({
            json: () => Promise.resolve({ id: 'RUSTSEC-2021-0003' }),
            status: url.includes('GHSA') ? 200 : 404,
          }),
        { base: 'https://osv.example.test' },
      ).advisory('GHSA-43w2-9j62-hq99'),
      /could not be read/u,
    );
  });

  it('says a failure with the address in it reduced to its host, as every error is', async () => {
    const failing = new Osv(
      () =>
        Promise.reject(new Error('could not reach https://user:s3cr3t-planted@osv.example.test/x')),
      { base: 'https://osv.example.test' },
    );

    await assert.rejects(failing.advisory('RUSTSEC-2021-0003'), (error: unknown) => {
      const shown = toErrorMessage(error);

      return !shown.includes('s3cr3t') && shown.includes('osv.example.test');
    });
  });
});
