import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { HttpClient, HttpRequestOptions } from '../../../../src/family/extension/http';
import {
  ADVISORY_BATCH_SIZE,
  expandMinified,
  NotFoundError,
  Packagist,
} from '../extension/packagist';

const FIXTURES = path.join(__dirname, 'fixtures', 'packagist');
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as unknown;

interface Recorded {
  readonly options: HttpRequestOptions | undefined;
  readonly url: string;
}

function fakeHttp(answer: (url: string) => { body?: unknown; status?: number }): {
  readonly http: HttpClient;
  readonly requests: Recorded[];
} {
  const requests: Recorded[] = [];
  const http: HttpClient = (url, options) => {
    requests.push({ options, url });
    const { body, status = 200 } = answer(url);
    return Promise.resolve({ json: () => Promise.resolve(body), status });
  };

  return { http, requests };
}

describe('Packagist', () => {
  describe('search', () => {
    it('asks search.json for the page that holds the offset, and reads what Packagist returned', async () => {
      const { http, requests } = fakeHttp(() => ({ body: fixture('search-monolog.json') }));

      const page = await new Packagist(http).search('monolog logger', 40, 20);

      assert.equal(
        requests[0]?.url,
        'https://packagist.org/search.json?q=monolog%20logger&per_page=20&page=3',
      );
      assert.equal(page.total, 1145);
      assert.deepEqual(
        page.hits.map((hit) => [hit.id, hit.downloads]),
        [
          ['monolog/monolog', 1_076_753_860],
          ['symfony/monolog-bundle', 279_272_430],
          ['symfony/monolog-bridge', 220_935_136],
        ],
      );
      assert.equal(
        page.hits[0]?.description,
        'Sends your logs to files, sockets, inboxes, databases and various web services',
      );
    });

    it('reads an abandoned package and survives results without a name', async () => {
      const { http } = fakeHttp(() => ({
        body: {
          results: [
            { name: 'a/old', abandoned: 'a/new' },
            { name: 'a/dead', abandoned: true },
            { description: 'no name' },
            { name: 'a/fine', description: '' },
          ],
        },
      }));

      const page = await new Packagist(http).search('a', 0, 20);

      assert.deepEqual(
        page.hits.map((hit) => [hit.id, hit.abandoned, hit.description]),
        [
          ['a/old', 'a/new', undefined],
          ['a/dead', true, undefined],
          ['a/fine', undefined, undefined],
        ],
      );
      assert.equal(page.total, 4);
    });

    it('reports a failed search with the status, not as an empty result', async () => {
      const { http } = fakeHttp(() => ({ status: 503 }));

      await assert.rejects(new Packagist(http).search('x', 0, 20), /answered 503 for The search/u);
    });
  });

  describe('package releases', () => {
    it('expands the minified v2 metadata so every release is whole', async () => {
      const { http, requests } = fakeHttp(() => ({ body: fixture('psr-log.p2.json') }));

      const releases = await new Packagist(http).packageReleases('psr/log');

      assert.equal(requests[0]?.url, 'https://repo.packagist.org/p2/psr/log.json');
      assert.deepEqual(
        releases.map((release) => release.version),
        [
          '3.0.2',
          '3.0.1',
          '3.0.0',
          '2.0.0',
          '1.1.4',
          '1.1.3',
          '1.1.2',
          '1.1.1',
          '1.1.0',
          '1.0.2',
          '1.0.1',
          '1.0.0',
        ],
      );
      // 3.0.1 states only what changed, so its description and license come from 3.0.2.
      assert.equal(releases[1]?.description, 'Common interface for logging libraries');
      assert.deepEqual(releases[1]?.license, ['MIT']);
      assert.deepEqual(releases[1]?.requirements, [{ constraint: '>=8.0.0', name: 'php' }]);
      assert.deepEqual(releases[1]?.keywords, ['log', 'psr', 'psr-3']);
      assert.equal(releases[1]?.homepage, 'https://github.com/php-fig/log');
    });

    it('drops what a release unsets', async () => {
      const { http } = fakeHttp(() => ({ body: fixture('psr-log.p2.json') }));

      const oldest = (await new Packagist(http).packageReleases('psr/log')).at(-1);

      assert.equal(oldest?.version, '1.0.0');
      assert.deepEqual(oldest?.requirements, []);
      assert.equal(oldest?.homepage, undefined);
    });

    it('reads abandonment and skips malformed entries', async () => {
      const { http } = fakeHttp(() => ({
        body: {
          minified: 'composer/2.0',
          packages: {
            'a/b': [
              { version: '2.0.0', abandoned: 'a/c', require: { php: '^8', 'x/y': 3 } },
              { version: 7 },
              { version: '1.0.0', abandoned: false },
            ],
          },
        },
      }));

      const releases = await new Packagist(http).packageReleases('a/b');

      assert.deepEqual(
        releases.map((release) => [release.version, release.abandoned]),
        [
          ['2.0.0', 'a/c'],
          ['1.0.0', undefined],
        ],
      );
      assert.deepEqual(releases[0]?.requirements, [{ constraint: '^8', name: 'php' }]);
    });

    it('caches a package for the life of the object, but not a failure', async () => {
      let healthy = false;
      const { http, requests } = fakeHttp(() =>
        healthy ? { body: fixture('psr-log.p2.json') } : { status: 500 },
      );
      const packagist = new Packagist(http);

      await assert.rejects(packagist.packageReleases('psr/log'));
      healthy = true;
      await packagist.packageReleases('psr/log');
      await packagist.packageReleases('psr/log');

      assert.equal(requests.length, 2);
    });

    it('says a package is missing rather than that the request failed', async () => {
      const { http } = fakeHttp(() => ({ status: 404 }));

      await assert.rejects(new Packagist(http).packageReleases('acme/private'), (error) => {
        assert.ok(error instanceof NotFoundError);
        assert.match(error.message, /acme\/private was not found on Packagist/u);
        return true;
      });
    });

    it('refuses a name that is not a Composer package name before asking the network', async () => {
      const { http, requests } = fakeHttp(() => ({ body: {} }));

      for (const name of ['../../etc/passwd', 'psr/log?x=1', 'Psr/Log', 'psr']) {
        await assert.rejects(
          new Packagist(http).packageReleases(name),
          /not a valid Composer package name/u,
        );
      }

      assert.equal(requests.length, 0);
    });

    it('stops waiting when the caller aborts', async () => {
      const { http } = fakeHttp(() => ({ body: fixture('psr-log.p2.json') }));
      const controller = new AbortController();
      controller.abort();

      await assert.rejects(
        new Packagist(http).packageReleases('psr/log', controller.signal),
        (error: Error) => error.name === 'AbortError',
      );
    });
  });
});

describe('Packagist advisories', () => {
  const ADVISORIES = 'https://packagist.org/api/security-advisories/';

  it('asks for the names in one GET, with no body and no credential', async () => {
    const { http, requests } = fakeHttp(() => ({ body: fixture('advisories-none.json') }));

    await new Packagist(http).advisories(['monolog/monolog', 'psr/log']);

    assert.equal(
      requests[0]?.url,
      `${ADVISORIES}?packages[]=monolog%2Fmonolog&packages[]=psr%2Flog`,
    );
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0]?.options, { signal: undefined });
  });

  it('reads what Packagist really serves, with a missing severity unknown and a missing CVE absent', async () => {
    const { http } = fakeHttp(() => ({ body: fixture('advisories.json') }));

    const result = await new Packagist(http).advisories([
      'monolog/monolog',
      'psr/log',
      'twig/twig',
    ]);
    const monolog = result.get('monolog/monolog');
    const twig = result.get('twig/twig') ?? [];

    assert.deepEqual(monolog, [
      {
        affectedVersions: '>=1.8.0,<1.12.0',
        id: 'PKSA-dmw8-jd8k-q3c6',
        link: 'https://github.com/Seldaek/monolog/pull/448#issuecomment-68208704',
        severity: 'low',
        title: 'Header injection in NativeMailerHandler',
      },
    ]);
    assert.deepEqual(result.get('psr/log'), []);
    assert.equal(twig.length, 7);
    assert.deepEqual(
      Object.fromEntries(twig.map((entry) => [entry.id, [entry.severity, entry.cve]])),
      {
        'PKSA-3mcc-k66d-pydb': ['moderate', 'CVE-2026-46638'],
        'PKSA-6cvh-gt46-wq7q': ['low', 'CVE-2019-9942'],
        'PKSA-8zx5-v2nz-58pb': ['high', 'CVE-2026-49981'],
        'PKSA-g1zx-twcw-9z6k': ['moderate', undefined],
        'PKSA-h8hf-ytnd-5t9q': ['critical', 'CVE-2026-46633'],
        'PKSA-v3kg-5xkr-pykw': ['moderate', 'CVE-2025-24374'],
        'PKSA-yd6k-t2gh-1m43': ['unknown', 'CVE-2026-46636'],
      },
    );
  });

  it('answers every name it was asked about when Packagist has nothing at all to report', async () => {
    // PHP serves an empty `advisories` as a list, not an object.
    const { http } = fakeHttp(() => ({ body: fixture('advisories-none.json') }));

    const result = await new Packagist(http).advisories(['acme/one', 'acme/two']);

    assert.deepEqual(
      [...result],
      [
        ['acme/one', []],
        ['acme/two', []],
      ],
    );
  });

  it('treats a name Packagist leaves out as having none, and sends nothing for no names', async () => {
    const { http, requests } = fakeHttp(() => ({ body: { advisories: { 'a/b': [] } } }));
    const packagist = new Packagist(http);

    assert.deepEqual(
      [...(await packagist.advisories(['a/b', 'a/c']))].map(([name, found]) => [
        name,
        found.length,
      ]),
      [
        ['a/b', 0],
        ['a/c', 0],
      ],
    );
    assert.equal((await packagist.advisories([])).size, 0);
    assert.equal(requests.length, 1);
  });

  it('keeps an advisory it cannot fully read, so the version is not cleared of it', async () => {
    const { http } = fakeHttp(() => ({
      body: {
        advisories: {
          'a/b': [
            {
              advisoryId: 'PKSA-1',
              affectedVersions: '<1.0.0',
              title: 'Fine',
              link: 'javascript:alert(1)',
            },
            { remoteId: 'remote-2', title: 'No range' },
            'not an advisory',
            { advisoryId: 'PKSA-3', affectedVersions: 7, severity: 'medium', cve: 12 },
          ],
        },
      },
    }));

    const found = (await new Packagist(http).advisories(['a/b'])).get('a/b') ?? [];

    assert.deepEqual(
      found.map((entry) => [
        entry.id,
        entry.affectedVersions,
        entry.link,
        entry.title,
        entry.severity,
      ]),
      [
        ['PKSA-1', '<1.0.0', undefined, 'Fine', 'unknown'],
        ['remote-2', '', undefined, 'No range', 'unknown'],
        ['PKSA-3', '', undefined, 'Security advisory', 'moderate'],
      ],
    );
    assert.equal(found[2]?.cve, undefined);
  });

  it('keeps only http and https advisory links', async () => {
    const { http } = fakeHttp(() => ({
      body: {
        advisories: {
          'a/b': [
            { advisoryId: 'A', link: 'https://example.test/a' },
            { advisoryId: 'B', link: 'http://example.test/b' },
            { advisoryId: 'C', link: 'data:text/html,<script>' },
            { advisoryId: 'D', link: 'file:///etc/passwd' },
          ],
        },
      },
    }));

    const links = (await new Packagist(http).advisories(['a/b']))
      .get('a/b')
      ?.map((entry) => entry.link);

    assert.deepEqual(links, [
      'https://example.test/a',
      'http://example.test/b',
      undefined,
      undefined,
    ]);
  });

  it('reports a failed request with the status, never as no advisories', async () => {
    for (const status of [404, 500, 503]) {
      const { http } = fakeHttp(() => ({ status }));

      await assert.rejects(
        new Packagist(http).advisories(['a/b']),
        new RegExp(`answered ${String(status)} for the security advisories`, 'u'),
        String(status),
      );
    }
  });

  it('refuses an answer in a form it does not read, rather than taking it for none', async () => {
    for (const body of [{}, [], 'oops', null, { status: 'error', message: 'bad' }]) {
      const { http } = fakeHttp(() => ({ body }));

      await assert.rejects(
        new Packagist(http).advisories(['a/b']),
        /form this manager does not read/u,
        JSON.stringify(body),
      );
    }
  });

  it('refuses names that are not Composer names, or too many for one URL, before asking', async () => {
    const { http, requests } = fakeHttp(() => ({ body: { advisories: [] } }));
    const packagist = new Packagist(http);

    await assert.rejects(
      packagist.advisories(['a/b', 'A/B']),
      /not a valid Composer package name/u,
    );
    await assert.rejects(
      packagist.advisories(
        Array.from({ length: ADVISORY_BATCH_SIZE + 1 }, (_, index) => `a/p${String(index)}`),
      ),
      /at most 50/u,
    );
    assert.equal(requests.length, 0);
  });

  it('stops waiting when the caller aborts', async () => {
    const { http } = fakeHttp(() => ({ body: fixture('advisories-none.json') }));
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      new Packagist(http).advisories(['a/b'], controller.signal),
      (error: Error) => error.name === 'AbortError',
    );
  });
});

describe('Packagist request limit', () => {
  it('never has more than 10 requests in flight, whatever mix is asked for', async () => {
    let inFlight = 0;
    let peak = 0;
    const waiting: (() => void)[] = [];
    const http: HttpClient = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => waiting.push(resolve));
      inFlight -= 1;
      return {
        json: () => Promise.resolve({ advisories: [], packages: {}, results: [] }),
        status: 200,
      };
    };
    const packagist = new Packagist(http);
    const work = [
      ...Array.from({ length: 15 }, (_, index) => packagist.packageReleases(`a/p${String(index)}`)),
      ...Array.from({ length: 10 }, (_, index) => packagist.advisories([`b/p${String(index)}`])),
      packagist.search('monolog', 0, 20),
    ];

    // Let each batch of started requests finish until none are left.
    while (waiting.length > 0 || inFlight > 0) {
      await new Promise((resolve) => setImmediate(resolve));
      waiting.splice(0).forEach((release) => release());
    }

    await Promise.all(work);
    assert.equal(peak, 10);
  });
});

describe('expandMinified', () => {
  it('carries fields forward, overrides them and removes the unset ones', () => {
    assert.deepEqual(
      expandMinified([
        { a: 1, b: 2, version: '2' },
        { a: 3, version: '1' },
        { b: '__unset', version: '0' },
      ]),
      [
        { a: 1, b: 2, version: '2' },
        { a: 3, b: 2, version: '1' },
        { a: 3, version: '0' },
      ],
    );
  });
});
