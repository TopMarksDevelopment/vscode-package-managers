import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertFast } from '../../../../src/family/test/support/timing';
import { CratesIo, NotFoundError, parseIndexFile } from '../extension/cratesIo';

/** Captured from crates.io on 2026-10-28 and served unedited (see the README beside them). */
const CAPTURED = path.join(__dirname, 'fixtures', 'crates-io');
const captured = (name: string): string => readFileSync(path.join(CAPTURED, name), 'utf8');

const ROUTES: Readonly<Record<string, string>> = {
  '/api/v1/crates/serde': 'api-crate-serde.json',
  '/api/v1/crates?q=serde&per_page=5&page=1': 'api-search-serde.json',
  '/3/l/log': 'index-log',
  '/ge/tr/getrandom': 'index-getrandom',
  '/ra/nd/rand': 'index-rand',
  '/ri/ng/ring': 'index-ring',
  '/se/rd/serde': 'index-serde',
};

describe('CratesIo, against the captured answers', () => {
  let server: LocalServer;
  let headers: Record<string, string | undefined>[];
  let cratesIo: CratesIo;
  let now: number;

  before(async () => {
    server = await serve((request, response: ServerResponse) => {
      headers.push({
        ifNoneMatch: request.headers['if-none-match'] as string | undefined,
        userAgent: request.headers['user-agent'],
      });
      const file = ROUTES[request.url ?? ''];

      if (!file) {
        response.writeHead(404);
        response.end();
        return;
      }

      const etag = `"${file}"`;

      if (request.headers['if-none-match'] === etag) {
        response.writeHead(304, { etag });
        response.end();
        return;
      }

      response.writeHead(200, { 'cache-control': 'public,max-age=600', etag });
      response.end(captured(file));
    });
  });

  beforeEach(() => {
    headers = [];
    server.requests.length = 0;
    now = 0;
    cratesIo = new CratesIo(createFetchHttpClient('top-marks-cargo-package-manager/test'), {
      api: server.origin,
      index: server.origin,
      now: () => now,
    });
  });

  after(() => server.close());

  it('reads a crate’s file from the sparse index at the path Cargo uses, with every version', async () => {
    const versions = await cratesIo.versions('Serde');

    assert.equal(server.requests[0]?.url, '/se/rd/serde');
    assert.equal(headers[0]?.userAgent, 'top-marks-cargo-package-manager/test');
    assert.equal(versions.length, 316);
    assert.deepEqual(versions.at(-1)?.version, '1.0.229');
    assert.deepEqual(
      versions.filter((entry) => entry.yanked).map((entry) => entry.version),
      ['0.7.6', '1.0.31', '1.0.95'],
    );
    assert.equal((await cratesIo.versions('log')).length, 64);
    assert.equal(server.requests[1]?.url, '/3/l/log');
  });

  it('reads yanked versions, renamed and target dependencies, and v2 features', async () => {
    const ring = await cratesIo.versions('ring');
    const getrandom = await cratesIo.versions('getrandom');
    const rand = await cratesIo.versions('rand');
    const latestRand = rand.find((entry) => entry.version === '0.10.3');

    assert.equal(ring.filter((entry) => entry.yanked).length, 65);
    assert.deepEqual(
      getrandom
        .find((entry) => entry.version === '0.2.17')
        ?.dependencies.filter((dependency) => dependency.name === 'rustc-std-workspace-core')
        .map((dependency) => dependency.optional),
      [true],
    );
    assert.ok(
      ring.at(-1)?.dependencies.some((dependency) => dependency.target?.startsWith('cfg(')),
    );
    assert.equal(latestRand?.rustVersion, '1.85');
    assert.deepEqual(latestRand?.features, [
      'alloc',
      'chacha',
      'default',
      'log',
      'serde',
      'simd_support',
      'std',
      'std_rng',
      'sys_rng',
      'thread_rng',
      'unbiased',
    ]);
  });

  it('reads a crate’s description, licence and links from the API', async () => {
    const info = await cratesIo.crate('serde');

    assert.equal(server.requests[0]?.url, '/api/v1/crates/serde');
    assert.equal(info.description, 'A generic serialization/deserialization framework');
    assert.equal(info.homepage, 'https://serde.rs');
    assert.equal(info.documentation, 'https://docs.rs/serde');
    assert.equal(info.repository, 'https://github.com/serde-rs/serde');
    assert.equal(info.licenses.get('1.0.229'), 'MIT OR Apache-2.0');
  });

  it('searches the API and reads each hit and the total', async () => {
    const page = await cratesIo.search('serde', 0, 5);

    assert.equal(server.requests[0]?.url, '/api/v1/crates?q=serde&per_page=5&page=1');
    assert.equal(page.total, 24467);
    assert.deepEqual(
      page.hits.map((hit) => `${hit.id} ${hit.latest ?? ''}`),
      [
        'serde 1.0.229',
        'serde-saphyr 2.0.0',
        'clickhouse 0.15.3',
        'serde_yml 0.0.13',
        'serde_valid 3.2.0',
      ],
    );
  });

  it('keeps a crate’s file for the max-age it was served with, then revalidates it by its ETag', async () => {
    await cratesIo.versions('serde');
    now = 599_000;
    await cratesIo.versions('serde');
    assert.equal(server.requests.length, 1);

    now = 601_000;
    const again = await cratesIo.versions('serde');

    assert.equal(server.requests.length, 2);
    assert.equal(headers[1]?.ifNoneMatch, '"index-serde"');
    assert.equal(again.length, 316);
  });

  it('revalidates every file after Refresh, and keeps the copy the server says is unchanged', async () => {
    await cratesIo.versions('serde');
    cratesIo.expire();
    const again = await cratesIo.versions('serde');

    assert.equal(server.requests.length, 2);
    assert.equal(headers[1]?.ifNoneMatch, '"index-serde"');
    assert.equal(again.length, 316);
  });

  it('says a crate is not there, as distinct from failing to ask', async () => {
    await assert.rejects(cratesIo.versions('no-such-crate'), NotFoundError);
    await assert.rejects(cratesIo.crate('no-such-crate'), NotFoundError);
  });
});

describe('CratesIo, with names and answers that are not to be trusted', () => {
  it('asks nothing for a name crates.io would refuse, so no other text reaches a path', async () => {
    const asked: string[] = [];
    const http: HttpClient = (url) => {
      asked.push(url);
      return Promise.reject(new Error('not reached'));
    };
    const cratesIo = new CratesIo(http);

    for (const name of ['../config.json', 'a/b', '__proto__', 'a?b', '-v', '']) {
      await assert.rejects(cratesIo.versions(name), /not a valid crate name/u);
      await assert.rejects(cratesIo.crate(name), /not a valid crate name/u);
    }

    assert.deepEqual(asked, []);
  });

  it('names only the host in a failure, and the crate it was about', async () => {
    const http: HttpClient = () =>
      Promise.resolve({
        json: () => Promise.resolve({}),
        status: 500,
        text: () => Promise.resolve(''),
      });
    const cratesIo = new CratesIo(http, {
      api: 'https://u:s3cr3t@api.example.test/x',
      index: 'https://idx.example.test/',
    });

    await assert.rejects(
      cratesIo.versions('serde'),
      (error: unknown) =>
        error instanceof Error && error.message === 'idx.example.test answered 500 for serde.',
    );
    await assert.rejects(
      cratesIo.crate('serde'),
      (error: unknown) => error instanceof Error && !error.message.includes('s3cr3t'),
    );
  });

  it('shows only http and https links from the API, and only text where text is expected', async () => {
    const http: HttpClient = () =>
      Promise.resolve({
        json: () =>
          Promise.resolve({
            crate: {
              description: { toString: 'x' },
              documentation: 'javascript:alert(1)',
              homepage: 'data:text/html,hi',
              repository: 'http://example.test/repo',
            },
            versions: [
              { license: 7, num: '1.0.0' },
              'nonsense',
              { license: 'MIT', num: '__proto__' },
            ],
          }),
        status: 200,
      });
    const info = await new CratesIo(http).crate('serde');

    assert.equal(info.description, undefined);
    assert.equal(info.documentation, undefined);
    assert.equal(info.homepage, undefined);
    assert.equal(info.repository, 'http://example.test/repo');
    assert.equal(info.licenses.get('1.0.0'), undefined);
    assert.equal(info.licenses.size, 0);
  });
});

describe('parseIndexFile', () => {
  it('skips a line it cannot read, a line of another crate and a version it cannot order', () => {
    const versions = parseIndexFile(
      [
        'not json',
        '{"name":"serde","vers":"1.0.0","deps":[],"yanked":false,"features":{}}',
        '{"name":"other","vers":"1.0.1","deps":[],"yanked":false,"features":{}}',
        '{"name":"serde","vers":"banana","deps":[],"yanked":false,"features":{}}',
        '{"name":"serde","vers":"2.0.0","deps":"x","yanked":"yes","features":[]}',
        '{"name":"serde","vers":"3.0.0","v":3,"deps":[],"yanked":false,"features":{}}',
        '[1]',
        '',
      ].join('\n'),
      'serde',
    );

    assert.deepEqual(
      versions.map((entry) => [entry.version, entry.yanked, entry.dependencies.length]),
      [
        ['1.0.0', false, 0],
        ['2.0.0', false, 0],
      ],
    );
  });

  it('keeps "__proto__" and "constructor" as feature names and dependency fields, polluting nothing', () => {
    const [version] = parseIndexFile(
      '{"name":"a","vers":"1.0.0","deps":[{"name":"__proto__","req":"^1","kind":"normal","optional":false,"target":null}],"yanked":false,"features":{"__proto__":[],"constructor":[]}}',
      'a',
    );

    assert.deepEqual(version?.features, ['__proto__', 'constructor']);
    assert.equal(version?.dependencies[0]?.name, '__proto__');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('reads a crate file of the largest size it accepts in time that grows with it', () => {
    const line =
      '{"name":"a","vers":"1.0.0","deps":[{"name":"b","req":"^1","kind":"normal","optional":false,"target":null}],"yanked":false,"features":{"x":[]}}';
    const text = Array.from({ length: 50_000 }, (_, index) =>
      line.replace('1.0.0', `1.0.${String(index)}`),
    ).join('\n');

    assertFast('large index file', () => parseIndexFile(text, 'a'), 1000);
  });
});

describe('CratesIo, as the index of another registry', () => {
  let server: LocalServer;

  before(async () => {
    server = await serve((request, response) => {
      if (request.url === '/index/se/rd/serde') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('{"name":"serde","vers":"1.0.0","deps":[],"yanked":false,"features":{}}\n');
      } else if (request.url === '/index/ne/ed/needs') {
        response.writeHead(401, {
          'www-authenticate': 'Cargo login_url="https://login.example.test/"',
        });
        response.end();
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });

  after(() => server.close());

  const registry = (): CratesIo =>
    new CratesIo(createFetchHttpClient('test/1.0'), {
      index: `${server.origin}/index`,
      label: 'the registry `private`',
    });

  it('asks its own config.json, then the path under its address, sending nothing but the crate’s name', async () => {
    server.requests.length = 0;
    const versions = await registry().versions('serde');

    assert.deepEqual(
      versions.map((entry) => entry.version),
      ['1.0.0'],
    );
    assert.deepEqual(
      server.requests.map((request) => [request.url, request.authorization]),
      [
        // Whether it wants a token is asked first, of its own config.json, without one.
        ['/index/config.json', undefined],
        ['/index/se/rd/serde', undefined],
      ],
    );
  });

  it('says a missing crate is missing from that registry, not from crates.io', async () => {
    await assert.rejects(registry().versions('nothing'), (error: unknown) => {
      assert.ok(error instanceof NotFoundError);
      assert.equal(error.message, 'nothing was not found in the registry `private`.');
      return true;
    });
  });

  it('says a registry that wants a token wants one, as a failure and not as a missing crate', async () => {
    await assert.rejects(registry().versions('needs'), (error: unknown) => {
      assert.ok(!(error instanceof NotFoundError));
      assert.match(String(error), /answered 401 for needs/u);
      assert.match(String(error), /needs a token, which this version does not send/u);
      assert.doesNotMatch(String(error), /login\.example/u);
      return true;
    });
  });
});

describe('CratesIo, as the index of a registry that wants a token', () => {
  const TOKEN = 'PLANTED-tok-S3CR3T-7c1e-xyzzy';
  let server: LocalServer;
  let elsewhere: LocalServer;
  let authRequired: boolean;

  before(async () => {
    elsewhere = await serve((_request, response) => {
      response.writeHead(200);
      response.end('{"name":"serde","vers":"9.9.9","deps":[],"yanked":false,"features":{}}\n');
    });
    server = await serve((request, response) => {
      if (request.url === '/index/config.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ 'auth-required': authRequired, dl: 'x' }));
      } else if (request.url === '/index/mo/ve/moved') {
        response.writeHead(302, { location: `${elsewhere.origin}/index/mo/ve/moved` });
        response.end();
      } else if (request.url === '/index/se/rd/serde') {
        if (authRequired && request.headers.authorization !== TOKEN) {
          response.writeHead(401);
          response.end();
        } else {
          response.writeHead(200);
          response.end('{"name":"serde","vers":"1.0.0","deps":[],"yanked":false,"features":{}}\n');
        }
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });

  after(async () => {
    await server.close();
    await elsewhere.close();
  });

  beforeEach(() => {
    server.requests.length = 0;
    elsewhere.requests.length = 0;
    authRequired = true;
  });

  const registry = (token: string | undefined): CratesIo =>
    new CratesIo(createFetchHttpClient('test/1.0'), {
      index: `${server.origin}/index`,
      label: 'the registry `private`',
      token: () => token,
      tokenHint: 'Set CARGO_REGISTRIES_PRIVATE_TOKEN.',
    });

  it('sends the token to the index files of a registry that says it needs one, and to nothing else', async () => {
    const versions = await registry(TOKEN).versions('serde');

    assert.equal(versions[0]?.version, '1.0.0');
    assert.deepEqual(
      server.requests.map((request) => [request.url, request.authorization]),
      [
        ['/index/config.json', undefined],
        ['/index/se/rd/serde', TOKEN],
      ],
    );
  });

  it('sends no token to a registry that does not say it needs one, even when one is set', async () => {
    authRequired = false;
    await registry(TOKEN).versions('serde');

    assert.ok(server.requests.every((request) => request.authorization === undefined));
  });

  it('asks the registry whether it needs a token once, until the next Refresh', async () => {
    const client = registry(TOKEN);

    await client.versions('serde');
    client.expire();
    await client.versions('serde');

    assert.equal(
      server.requests.filter((request) => request.url === '/index/config.json').length,
      2,
    );
  });

  it('says a token is needed and not set, naming how to set it, without asking for the crate', async () => {
    await assert.rejects(registry(undefined).versions('serde'), (error: unknown) => {
      assert.ok(!(error instanceof NotFoundError));
      assert.match(String(error), /needs a token.*none is set.*CARGO_REGISTRIES_PRIVATE_TOKEN/su);
      return true;
    });
    assert.deepEqual(
      server.requests.map((request) => request.url),
      ['/index/config.json'],
    );
  });

  it('does not follow a redirect with the token, and says so without naming where it pointed', async () => {
    await assert.rejects(registry(TOKEN).versions('moved'), (error: unknown) => {
      assert.match(String(error), /redirected.*token.*not sent to another address/su);
      assert.doesNotMatch(String(error), /127\.0\.0\.1:\d+\/index\/mo/u);
      return true;
    });
    assert.deepEqual(elsewhere.requests, []);
  });

  it('says the token was not accepted when the registry refuses it, never repeating it', async () => {
    await assert.rejects(registry('wrong-token').versions('serde'), (error: unknown) => {
      assert.match(String(error), /answered 401 for serde.*token that was sent was not accepted/su);
      assert.doesNotMatch(String(error), /wrong-token/u);
      return true;
    });
  });
});
