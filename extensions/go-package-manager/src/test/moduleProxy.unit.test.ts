import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { describeModule } from '../extension/moduleDetails';
import {
  MAX_LISTED_VERSIONS,
  ModuleProxy,
  NotFoundError,
  parseProxyChain,
  SkippedError,
} from '../extension/moduleProxy';

type Answer = { readonly body?: string; readonly status: number } | Error;

/** Answers by exact URL and records every request, so a test can say what was never asked. */
function scripted(answers: Readonly<Record<string, Answer>>): {
  readonly http: HttpClient;
  readonly requests: string[];
} {
  const requests: string[] = [];

  return {
    http: (url) => {
      requests.push(url);
      const answer = answers[url] ?? { status: 404 };

      if (answer instanceof Error) {
        return Promise.reject(answer);
      }

      const body = answer.body ?? '';
      const response: HttpResponse = {
        json: () => Promise.resolve(JSON.parse(body) as unknown),
        status: answer.status,
        text: () => Promise.resolve(body),
      };

      return Promise.resolve(response);
    },
    requests,
  };
}

const PROXY = 'https://proxy.example.com';
const NO_PATTERNS = { noProxy: '', private: '' };
const proxyOf = (
  http: HttpClient,
  chain = `${PROXY}`,
  patterns: { noProxy: string; private: string } = NO_PATTERNS,
): ModuleProxy => new ModuleProxy(http, { chain: parseProxyChain(chain), patterns });

describe('parseProxyChain', () => {
  it('reads a list with , and | and the words direct and off', () => {
    const chain = parseProxyChain(
      'https://a.example.com, https://b.example.com|direct,off, ,https://c.example.com/path/',
    );

    assert.deepEqual(
      chain.entries.map((entry) => [
        entry.kind,
        entry.kind === 'proxy' ? entry.host : undefined,
        entry.then,
      ]),
      [
        ['proxy', 'a.example.com', ','],
        ['proxy', 'b.example.com', '|'],
        ['direct', undefined, ','],
        ['off', undefined, ','],
        ['proxy', 'c.example.com', undefined],
      ],
    );
  });

  it('will not use what it cannot ask, and says why without the address', () => {
    const chain = parseProxyChain(
      [
        'http://remote.example.com',
        'ftp://remote.example.com',
        'file:///tmp/folder',
        'https://user:SECRET@remote.example.com',
        'https://remote.example.com/x?token=SECRET',
        'https://remote.example.com/x#SECRET',
        'not a url',
        'http://127.0.0.1:8080',
        'http://localhost:8080',
      ].join(','),
    );
    const kinds = chain.entries.map((entry) => entry.kind);

    assert.deepEqual(kinds, [
      'unusable',
      'unusable',
      'unusable',
      // A user name and password are a credential only when one is allowed; the proxy is still asked.
      'proxy',
      'unusable',
      'unusable',
      'unusable',
      'proxy',
      'proxy',
    ]);
    assert.ok(!JSON.stringify(chain).includes('SECRET'));
    // A proxy shows its host and nothing of its address: no scheme, user name, password or path.
    assert.ok(!JSON.stringify(chain).includes('://'));
    assert.ok(!JSON.stringify(chain).includes('user'));
    assert.ok(!String(chain).includes('SECRET'));
  });

  it('keeps no address in anything it prints', () => {
    const chain = parseProxyChain('https://proxy.example.com/private/path');

    assert.ok(!JSON.stringify(chain).includes('private'));
    assert.ok(!Object.keys(chain.entries[0] ?? {}).some((key) => /url|address|base/iu.test(key)));
  });
});

describe('ModuleProxy', () => {
  it('lists the versions, newest first, and reads the latest', async () => {
    const { http, requests } = scripted({
      [`${PROXY}/example.test/alpha/@v/list`]: {
        body: 'v1.0.0\nv1.2.0\nv1.1.0\nv1.3.0-rc.1\nnonsense\nv1\nv1.0.0-01\n\n',
        status: 200,
      },
      [`${PROXY}/example.test/alpha/@latest`]: {
        body: JSON.stringify({ Time: '2024-03-02T03:04:05Z', Version: 'v1.2.0' }),
        status: 200,
      },
    });
    const listing = await proxyOf(http).versions('example.test/alpha');

    assert.deepEqual(listing.versions, ['v1.3.0-rc.1', 'v1.2.0', 'v1.1.0', 'v1.0.0']);
    assert.equal(listing.latest, 'v1.2.0');
    assert.deepEqual(requests.sort(), [
      `${PROXY}/example.test/alpha/@latest`,
      `${PROXY}/example.test/alpha/@v/list`,
    ]);
  });

  it('falls back to the highest release when a proxy has no @latest, or a bad one', async () => {
    for (const latest of [
      { status: 404 },
      { body: '{"Version":"v9"}', status: 200 },
      { body: 'x', status: 200 },
    ]) {
      const { http } = scripted({
        [`${PROXY}/example.test/alpha/@v/list`]: {
          body: 'v1.0.0\nv1.1.0\nv1.2.0-rc.1\n',
          status: 200,
        },
        [`${PROXY}/example.test/alpha/@latest`]: latest,
      });

      assert.equal((await proxyOf(http).versions('example.test/alpha')).latest, 'v1.1.0');
    }
  });

  it('drops pseudo-versions from a list, which Go’s own never has', async () => {
    const { http } = scripted({
      [`${PROXY}/example.test/alpha/@v/list`]: {
        body: 'v0.0.0-20240102030405-abcdef123456\nv1.0.0\n',
        status: 200,
      },
    });

    assert.deepEqual((await proxyOf(http).versions('example.test/alpha')).versions, ['v1.0.0']);
  });

  it('asks for an upper-case letter as the protocol writes it', async () => {
    const { http, requests } = scripted({});

    await proxyOf(http)
      .versions('example.test/Cap')
      .catch(() => undefined);
    assert.ok(requests.includes(`${PROXY}/example.test/!cap/@v/list`), requests.join(' '));
  });

  it('says a module is not there for a 404 or a 410, as Go reads them', async () => {
    for (const status of [404, 410]) {
      const { http } = scripted({ [`${PROXY}/example.test/alpha/@v/list`]: { status } });

      await assert.rejects(proxyOf(http).versions('example.test/alpha'), NotFoundError);
    }
  });

  it('does not call a refusal or a failure a missing module', async () => {
    for (const status of [401, 403, 500, 502]) {
      const { http } = scripted({ [`${PROXY}/example.test/alpha/@v/list`]: { status } });

      await assert.rejects(proxyOf(http).versions('example.test/alpha'), (error: unknown) => {
        assert.ok(!(error instanceof NotFoundError));
        assert.ok(error instanceof Error);
        assert.match(error.message, /proxy\.example\.com/u);
        assert.ok(!error.message.includes('https://'));
        return true;
      });
    }
  });

  describe('a chain', () => {
    const second = 'https://second.example.com';
    const answers = (first: Answer): Record<string, Answer> => ({
      [`${PROXY}/example.test/alpha/@v/list`]: first,
      [`${second}/example.test/alpha/@v/list`]: { body: 'v1.0.0\n', status: 200 },
    });

    it('goes on after a 404 when the entry is followed by a comma', async () => {
      const { http } = scripted(answers({ status: 404 }));

      assert.deepEqual(
        (await proxyOf(http, `${PROXY},${second}`).versions('example.test/alpha')).versions,
        ['v1.0.0'],
      );
    });

    it('stops at any other failure after a comma, and goes on after one with a pipe', async () => {
      const { http } = scripted(answers({ status: 500 }));

      await assert.rejects(
        proxyOf(http, `${PROXY},${second}`).versions('example.test/alpha'),
        /500/u,
      );
      assert.deepEqual(
        (await proxyOf(http, `${PROXY}|${second}`).versions('example.test/alpha')).versions,
        ['v1.0.0'],
      );
    });

    it('goes on after a network error when the entry is followed by a pipe', async () => {
      const { http } = scripted(
        answers(new Error('connect ECONNREFUSED https://proxy.example.com/x')),
      );

      assert.deepEqual(
        (await proxyOf(http, `${PROXY}|${second}`).versions('example.test/alpha')).versions,
        ['v1.0.0'],
      );
    });

    it('skips an entry it cannot ask and goes on to the next', async () => {
      const { http, requests } = scripted(answers({ status: 404 }));

      await proxyOf(http, `http://remote.example.com,${second}`).versions('example.test/alpha');
      assert.ok(requests.every((url) => url.startsWith(second)));
    });

    it('is skipped, not missing, when only direct could have it', async () => {
      const { http } = scripted({});

      await assert.rejects(
        proxyOf(http, `${PROXY},direct`).versions('example.test/alpha'),
        (error: unknown) => {
          assert.ok(error instanceof SkippedError);
          assert.match(error.message, /version control/u);
          return true;
        },
      );
    });

    it('is skipped when GOPROXY is off or has nothing it can ask', async () => {
      const { http, requests } = scripted({});

      for (const chain of ['off', 'direct', 'http://remote.example.com', '']) {
        await assert.rejects(
          proxyOf(http, chain).versions('example.test/alpha'),
          SkippedError,
          chain,
        );
      }

      assert.equal(requests.length, 0);
    });
  });

  describe('a private module', () => {
    it('is never sent to a proxy, by GOPRIVATE or by GONOPROXY', async () => {
      for (const patterns of [
        { noProxy: '', private: 'example.test/*' },
        { noProxy: 'example.test/alpha', private: '' },
        { noProxy: '', private: '*.test' },
      ]) {
        const { http, requests } = scripted({});

        await assert.rejects(
          proxyOf(http, PROXY, patterns).versions('example.test/alpha'),
          (error: unknown) => {
            assert.ok(error instanceof SkippedError);
            assert.match(error.message, /private|GONOPROXY/u);
            return true;
          },
        );
        await assert.rejects(
          proxyOf(http, PROXY, patterns).moduleFile('example.test/alpha', 'v1.0.0'),
          SkippedError,
        );
        await assert.rejects(
          proxyOf(http, PROXY, patterns).versionInfo('example.test/alpha', 'v1.0.0'),
          SkippedError,
        );
        assert.equal(requests.length, 0);
      }
    });

    it('does not hide a module the patterns do not cover', async () => {
      const { http } = scripted({
        [`${PROXY}/example.test/alpha/@v/list`]: { body: 'v1.0.0\n', status: 200 },
      });

      assert.deepEqual(
        (
          await proxyOf(http, PROXY, { noProxy: '', private: 'other.test' }).versions(
            'example.test/alpha',
          )
        ).versions,
        ['v1.0.0'],
      );
    });
  });

  it('asks nothing about text that is not a module path a proxy could serve', async () => {
    const { http, requests } = scripted({});

    for (const path of [
      '',
      'myapp/lib',
      '../x',
      'a b.test/x',
      '-x.test/y',
      'x.test/a?b',
      'x.test/%2e%2e',
    ]) {
      await assert.rejects(proxyOf(http).versions(path), SkippedError, path);
    }

    assert.equal(requests.length, 0);
  });

  it('reads a version’s date and rejects an answer for another version', async () => {
    const url = `${PROXY}/example.test/alpha/@v/v1.2.0.info`;
    const good = scripted({
      [url]: { body: '{"Version":"v1.2.0","Time":"2024-03-02T03:04:05Z"}', status: 200 },
    });
    const wrong = scripted({
      [url]: { body: '{"Version":"v9.9.9","Time":"2024-03-02T03:04:05Z"}', status: 200 },
    });
    const odd = scripted({
      [url]: { body: '{"Version":"v1.2.0","Time":"yesterday"}', status: 200 },
    });

    assert.deepEqual(await proxyOf(good.http).versionInfo('example.test/alpha', 'v1.2.0'), {
      published: '2024-03-02',
      version: 'v1.2.0',
    });
    await assert.rejects(
      proxyOf(wrong.http).versionInfo('example.test/alpha', 'v1.2.0'),
      /another version/u,
    );
    assert.deepEqual(await proxyOf(odd.http).versionInfo('example.test/alpha', 'v1.2.0'), {
      version: 'v1.2.0',
    });
    await assert.rejects(
      proxyOf(good.http).versionInfo('example.test/alpha', 'latest'),
      SkippedError,
    );
    await assert.rejects(
      proxyOf(good.http).versionInfo('example.test/alpha', '../v1.2.0'),
      SkippedError,
    );
  });

  it('reads the time a version was made, to the second, from the same request as its date', async () => {
    const url = `${PROXY}/example.test/alpha/@v/v1.2.0.info`;
    const good = scripted({
      [url]: { body: '{"Version":"v1.2.0","Time":"2024-03-02T03:04:05Z"}', status: 200 },
    });
    const wrong = scripted({
      [url]: { body: '{"Version":"v9.9.9","Time":"2024-03-02T03:04:05Z"}', status: 200 },
    });
    const odd = scripted({
      [url]: { body: '{"Version":"v1.2.0","Time":"yesterday"}', status: 200 },
    });
    const proxy = proxyOf(good.http);

    assert.equal(
      await proxy.versionTime('example.test/alpha', 'v1.2.0'),
      '2024-03-02T03:04:05.000Z',
    );
    // The date the details panel shows came from the same answer: one request, not two.
    assert.equal((await proxy.versionInfo('example.test/alpha', 'v1.2.0')).published, '2024-03-02');
    assert.equal(good.requests.length, 1);
    await assert.rejects(
      proxyOf(wrong.http).versionTime('example.test/alpha', 'v1.2.0'),
      /another version/u,
    );
    await assert.rejects(
      proxyOf(odd.http).versionTime('example.test/alpha', 'v1.2.0'),
      /gave no time/u,
    );
    await assert.rejects(
      proxyOf(good.http).versionTime('example.test/alpha', '../v1.2.0'),
      SkippedError,
    );
  });

  it('reads a version’s go.mod, and says when it cannot', async () => {
    const url = `${PROXY}/example.test/dep/@v/v1.2.0.mod`;
    const good = scripted({
      [url]: {
        body: '// Deprecated: use alpha.\nmodule example.test/dep\n\ngo 1.23\n\nretract v1.1.0 // broken\n',
        status: 200,
      },
    });
    const bad = scripted({
      [url]: { body: 'module example.test/dep\nrequire x v1\n', status: 200 },
    });
    const mod = await proxyOf(good.http).moduleFile('example.test/dep', 'v1.2.0');

    assert.equal(mod.deprecated, 'use alpha.');
    assert.equal(mod.goVersion, '1.23');
    assert.deepEqual(
      mod.retracts.map((item) => [item.low, item.high]),
      [['v1.1.0', 'v1.1.0']],
    );
    await assert.rejects(
      proxyOf(bad.http).moduleFile('example.test/dep', 'v1.2.0'),
      /could not be read/u,
    );
  });

  it('keeps an answer for the session, and asks again after expire', async () => {
    const { http, requests } = scripted({
      [`${PROXY}/example.test/alpha/@v/list`]: { body: 'v1.0.0\n', status: 200 },
    });
    const proxy = proxyOf(http);

    await proxy.versions('example.test/alpha');
    await proxy.versions('example.test/alpha');
    assert.equal(requests.filter((url) => url.endsWith('/list')).length, 1);
    proxy.expire();
    await proxy.versions('example.test/alpha');
    assert.equal(requests.filter((url) => url.endsWith('/list')).length, 2);
  });

  it('asks at most ten things at once', async () => {
    let active = 0;
    let most = 0;
    const http: HttpClient = async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return { json: () => Promise.resolve({}), status: 404 };
    };
    const proxy = proxyOf(http);

    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        proxy.versions(`example.test/m${String(index)}`).catch(() => undefined),
      ),
    );
    assert.ok(most <= 10 && most > 1, `most ${String(most)}`);
  });

  it('keeps the newest of a very long list, and refuses one nobody could have written', async () => {
    const lines = (count: number): string =>
      Array.from({ length: count }, (_, index) => `v1.${String(index)}.0`).join('\n');
    const long = scripted({
      [`${PROXY}/example.test/alpha/@v/list`]: { body: lines(90_000), status: 200 },
    });
    const started = Date.now();
    const listing = await proxyOf(long.http).versions('example.test/alpha');

    assert.equal(listing.versions.length, MAX_LISTED_VERSIONS);
    assert.equal(listing.versions[0], 'v1.89999.0');
    assert.ok(Date.now() - started < 5000);

    const absurd = scripted({
      [`${PROXY}/example.test/alpha/@v/list`]: { body: lines(1_000_000), status: 200 },
    });
    const refusedAt = Date.now();

    await assert.rejects(proxyOf(absurd.http).versions('example.test/alpha'), /more than 100000/u);
    assert.ok(Date.now() - refusedAt < 5000);
  });

  it('reads past lines that are hostile', async () => {
    const hostile = scripted({
      [`${PROXY}/example.test/alpha/@v/list`]: {
        body: `${'v1.0.0-' + 'a'.repeat(100_000)}\n${'x'.repeat(1_000_000)}\r\nv1.0.0\r\n__proto__\n`,
        status: 200,
      },
    });

    assert.deepEqual((await proxyOf(hostile.http).versions('example.test/alpha')).versions, [
      'v1.0.0',
    ]);
  });

  it('never puts an address, a user name or a password into what it throws', async () => {
    const secret = 'https://user:SECRET-PASSWORD@proxy.example.com/path?token=SECRET-TOKEN';
    const failures: Answer[] = [
      new Error(`connect ECONNREFUSED ${secret}`),
      { body: secret, status: 500 },
    ];

    for (const failure of failures) {
      const { http } = scripted({ [`${PROXY}/example.test/alpha/@v/list`]: failure });

      await assert.rejects(proxyOf(http).versions('example.test/alpha'), (error: unknown) => {
        const text = error instanceof Error ? error.message : '';
        assert.ok(!text.includes('SECRET'), text);
        assert.ok(!text.includes('user:'), text);
        assert.ok(!text.includes('/path'), text);
        return true;
      });
    }
  });

  it('works over a real connection, with the family’s client', async () => {
    const server = await serve((request, response) => {
      if (request.url === '/example.test/alpha/@v/list') {
        response.writeHead(200);
        response.end('v1.0.0\nv1.1.0\n');
      } else if (request.url === '/example.test/alpha/@latest') {
        json(response, { Time: '2024-02-02T03:04:05Z', Version: 'v1.1.0' });
      } else {
        response.writeHead(404);
        response.end();
      }
    });

    try {
      const proxy = proxyOf(createFetchHttpClient('test'), server.origin);

      assert.deepEqual(await proxy.versions('example.test/alpha'), {
        latest: 'v1.1.0',
        versions: ['v1.1.0', 'v1.0.0'],
      });
      assert.ok(server.requests.every((request) => request.authorization === undefined));
      await assert.rejects(proxy.versions('example.test/missing'), NotFoundError);
    } finally {
      await server.close();
    }
  });
});

/** Captured from proxy.golang.org on 2026-11-03 and served unedited (see the README beside them). */
const CAPTURED = path.join(__dirname, 'fixtures', 'proxy-golang-org');
const captured = (name: string): string => readFileSync(path.join(CAPTURED, name), 'utf8');

describe('ModuleProxy, against the captured answers of proxy.golang.org', () => {
  const LINT_LATEST = 'v0.0.0-20241112194109-818c5a804067';
  const FILES: Readonly<Record<string, { readonly file: string; readonly status: number }>> = {
    '/example.test/does-not-exist/@v/list': {
      file: '404-list-example.test-does-not-exist',
      status: 404,
    },
    '/github.com/go-chi/chi/@latest': { file: 'latest-github.com-go-chi-chi.json', status: 200 },
    '/github.com/go-chi/chi/@v/v1.5.5.mod': {
      file: 'mod-github.com-go-chi-chi-v1.5.5',
      status: 200,
    },
    '/golang.org/x/lint/@latest': { file: 'latest-golang.org-x-lint.json', status: 200 },
    [`/golang.org/x/lint/@v/${LINT_LATEST}.mod`]: {
      file: `mod-golang.org-x-lint-${LINT_LATEST}`,
      status: 200,
    },
    '/golang.org/x/text/@latest': { file: 'latest-golang.org-x-text.json', status: 200 },
    '/golang.org/x/text/@v/list': { file: 'list-golang.org-x-text', status: 200 },
    '/golang.org/x/text/@v/v0.3.7.info': {
      file: 'info-golang.org-x-text-v0.3.7.json',
      status: 200,
    },
    '/golang.org/x/text/@v/v0.3.7.mod': { file: 'mod-golang.org-x-text-v0.3.7', status: 200 },
    '/golang.org/x/text/@v/v9.9.9.info': { file: 'info-golang.org-x-text-v9.9.9', status: 404 },
  };
  let server: LocalServer;
  let proxy: ModuleProxy;

  before(async () => {
    server = await serve((request, response) => {
      const answer = FILES[request.url ?? ''];

      if (answer) {
        response.writeHead(answer.status, {
          'content-type': answer.file.endsWith('.json')
            ? 'application/json'
            : 'text/plain; charset=UTF-8',
        });
        response.end(captured(answer.file));
      } else {
        response.writeHead(404);
        response.end('not found');
      }
    });
    proxy = proxyOf(createFetchHttpClient('test'), server.origin);
  });

  after(async () => {
    await server.close();
  });

  it('reads the list of golang.org/x/text, which the proxy does not sort, newest first, and its @latest', async () => {
    const listing = await proxy.versions('golang.org/x/text');
    const lines = captured('list-golang.org-x-text')
      .split('\n')
      .filter((line) => line !== '');

    assert.equal(lines.length, 51);
    assert.notDeepEqual(lines, listing.versions, 'the proxy’s own order is not newest first');
    assert.deepEqual([...listing.versions].sort(), [...lines].sort());
    assert.equal(listing.versions[0], 'v0.43.0');
    assert.ok(listing.versions.indexOf('v0.3.8') < listing.versions.indexOf('v0.3.7'));
    assert.equal(listing.versions.at(-1), 'v0.1.0');
    assert.equal(listing.latest, 'v0.43.0');
  });

  it('reads a version’s date and its go.mod as the proxy writes them', async () => {
    assert.deepEqual(await proxy.versionInfo('golang.org/x/text', 'v0.3.7'), {
      published: '2021-08-10',
      version: 'v0.3.7',
    });

    const mod = await proxy.moduleFile('golang.org/x/text', 'v0.3.7');

    assert.equal(mod.modulePath, 'golang.org/x/text');
    assert.equal(mod.goVersion, '1.17');
    assert.equal(mod.deprecated, undefined);
    assert.deepEqual(mod.retracts, []);
    assert.deepEqual(
      mod.requires.map((item) => [item.path, item.version, item.indirect]),
      [['golang.org/x/tools', 'v0.0.0-20180917221912-90fa682c2a6e', false]],
    );
  });

  it('reads a Deprecated: comment from a real go.mod, and none from a module deprecated only in its README', async () => {
    const chi = await proxy.moduleFile('github.com/go-chi/chi', 'v1.5.5');
    const lint = await proxy.moduleFile('golang.org/x/lint', LINT_LATEST);

    assert.equal(
      chi.deprecated,
      'Please upgrade to the latest major version: go get github.com/go-chi/chi/v5',
    );
    assert.equal(
      describeModule(
        'github.com/go-chi/chi',
        { latest: 'v1.5.5', versions: ['v1.5.5'] },
        { includePrerelease: false, inUse: [], newestMod: chi },
      ).deprecated,
      chi.deprecated,
    );
    assert.equal(lint.deprecated, undefined);
    assert.equal(lint.goVersion, '1.11');
  });

  it('reads a 404 as a missing module or version, and never repeats the address in the proxy’s own text', async () => {
    await assert.rejects(proxy.versions('example.test/does-not-exist'), (error: unknown) => {
      assert.ok(error instanceof NotFoundError);
      assert.doesNotMatch(error.message, /go-get=1|https?:\/\/|example\.test|8\.8\.8\.8/u);
      return true;
    });
    await assert.rejects(proxy.versionInfo('golang.org/x/text', 'v9.9.9'), NotFoundError);
    assert.ok(server.requests.every((request) => request.authorization === undefined));
  });
});
