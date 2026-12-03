import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import { assertFast } from '../../../../src/family/test/support/timing';
import {
  NotFoundError,
  parseCompletionData,
  parseListing,
  MAX_TOTAL_VERSIONS,
  parseScore,
  PubRepositories,
  searchNames,
} from '../extension/repository';

/** Real: what pub.dev answered on 2026-11-19 (see `fixtures/pubdev/README.md`). */
const pubDev = (name: string): Buffer =>
  readFileSync(path.join(__dirname, 'fixtures', 'pubdev', name));
const captured = (name: string): unknown => JSON.parse(pubDev(name).toString('utf8'));

describe('a pub.dev listing, as captured', () => {
  it('reads every version of http, newest first, builds ordered as pub_semver orders them', () => {
    const listing = parseListing(captured('listing-http.json'), 'http');

    assert.equal(listing.versions.length, 130);
    assert.equal(listing.versions[0]?.version, '1.6.0');
    assert.equal(listing.latest, '1.6.0');
    assert.equal(listing.truncated, false);
    assert.equal(listing.advisoriesUpdated, '2026-05-04T16:03:47.124153Z');
    assert.equal(listing.discontinued, undefined);

    const builds = listing.versions
      .map((entry) => entry.version)
      .filter((version) => version.startsWith('0.11.3'));

    assert.deepEqual(builds.slice(0, 3), ['0.11.3+17', '0.11.3+16', '0.11.3+15']);
    assert.equal(builds.at(-1), '0.11.3');
  });

  it('reads a version’s published date, the SDKs it needs and its description, and nothing else', () => {
    const latest = parseListing(captured('listing-http.json'), 'http').versions[0];

    assert.deepEqual(Object.keys(latest ?? {}).sort(), [
      'description',
      'published',
      'retracted',
      'sdk',
      'version',
    ]);
    assert.equal(latest?.sdk, '^3.4.0');
    assert.equal(latest?.published, '2025-11-10T18:27:56.434747Z');
  });

  it('marks the retracted versions of dio, and only those', () => {
    const listing = parseListing(captured('listing-dio.json'), 'dio');

    assert.deepEqual(
      listing.versions.filter((entry) => entry.retracted).map((entry) => entry.version),
      ['5.8.0', '5.4.2'],
    );
  });

  it('reads pedantic as discontinued and replaced by lints', () => {
    assert.deepEqual(parseListing(captured('listing-pedantic.json'), 'pedantic').discontinued, {
      replacedBy: 'lints',
    });
  });

  it('reads http’s score', () => {
    const score = parseScore(captured('score-http.json'));

    assert.equal(score.grantedPoints, 160);
    assert.equal(score.maxPoints, 160);
    assert.equal(score.likes, 8482);
    assert.equal(score.downloads30Days, 15_031_419);
    assert.ok(score.tags.includes('publisher:dart.dev'));
  });

  it('reads pub.dev’s 20,000 completion names, most used first', async () => {
    const { gunzipSync } = await import('node:zlib');
    const names = parseCompletionData(
      JSON.parse(gunzipSync(pubDev('package-name-completion-data.json.gz')).toString('utf8')),
    );

    assert.equal(names.length, 20_000);
    assert.equal(names[0], 'http');
  });
});

describe('a hostile listing', () => {
  it('is refused when it is not a listing at all', () => {
    for (const listing of [null, 3, 'x', [], {}, { versions: 'no' }]) {
      assert.throws(() => parseListing(listing, 'a'), /not a package listing/u);
    }
  });

  it('passes over versions of the wrong shape, and values of the wrong type', () => {
    const listing = parseListing(
      {
        isDiscontinued: 'yes',
        latest: { version: '9.9.9' },
        replacedBy: 'not-a-name',
        versions: [
          null,
          { version: 7 },
          { version: 'v1.0.0' },
          { pubspec: 'x', published: 'not a date', retracted: 'true', version: '1.0.0' },
          { pubspec: { description: 3, environment: { sdk: [] } }, version: '1.0.0' },
          {
            archive_url: 'https://evil.example/x.tar.gz',
            pubspec: { description: 'x'.repeat(5000), homepage: 'javascript:alert(1)' },
            version: '2.0.0',
          },
        ],
      },
      'a',
    );

    assert.deepEqual(
      listing.versions.map((entry) => [entry.version, entry.retracted, entry.published]),
      [
        ['2.0.0', false, undefined],
        ['1.0.0', false, undefined],
      ],
    );
    assert.equal(listing.versions[0]?.description?.length, 1000);
    assert.equal(listing.latest, undefined);
    assert.equal(listing.discontinued, undefined);
    assert.ok(!JSON.stringify(listing).includes('evil.example'));
    assert.ok(!JSON.stringify(listing).includes('javascript'));
  });

  it('reads at most 10,000 versions quickly, and says it was cut', () => {
    const versions = Array.from({ length: 10_050 }, (_, index) => ({
      version: `1.0.${String(index)}`,
    }));

    assertFast('many versions', () => {
      const listing = parseListing({ versions }, 'a');

      assert.equal(listing.versions.length, 10_000);
      assert.equal(listing.truncated, true);
    });
  });

  it('reads a score whose numbers and tags are of the wrong type as having none', () => {
    assert.deepEqual(
      parseScore({ grantedPoints: '160', likeCount: -1, tags: [1, 'x'.repeat(200), 'ok'] }),
      { tags: ['ok'] },
    );
  });
});

describe('searchNames', () => {
  const names = ['http', 'dio', 'http_parser', 'shelf', 'my_http', 'Http2'];

  it('lists the names that start with the text first, then those that hold it, in order', () => {
    assert.deepEqual(searchNames(names, 'HTTP', 0, 10), {
      hasMore: false,
      names: ['http', 'http_parser', 'Http2', 'my_http'],
    });
  });

  it('pages, and finds nothing for nothing', () => {
    assert.deepEqual(searchNames(names, 'http', 1, 2), {
      hasMore: true,
      names: ['http_parser', 'Http2'],
    });
    assert.deepEqual(searchNames(names, '  ', 0, 10), { hasMore: false, names: [] });
  });
});

describe('PubRepositories, against a server on this machine', () => {
  let server: LocalServer;
  const completion = pubDev('package-name-completion-data.json.gz');

  before(async () => {
    server = await serve((request, response) => {
      const url = request.url ?? '';

      if (url === '/pub/api/packages/http') {
        json(response, captured('listing-http.json'));
      } else if (url === '/pub/api/packages/private') {
        response.writeHead(401, { 'www-authenticate': 'Bearer realm="pub", message="go away"' });
        response.end();
      } else if (url === '/pub/api/packages/broken') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{not json');
      } else if (url === '/api/package-name-completion-data') {
        response.writeHead(200, {
          'content-encoding': 'gzip',
          'content-type': 'application/json; charset="utf-8"',
        });
        response.end(completion);
      } else {
        // pub.dev's own 404 is an XML body, not the specification's JSON error.
        response.writeHead(404, { 'content-type': 'application/xml; charset=UTF-8' });
        response.end(pubDev('404-top_marks_no_such_package_example'));
      }
    });
  });

  after(() => server.close());

  const repositories = (): PubRepositories =>
    new PubRepositories(createFetchHttpClient('test-agent'));

  it('asks for a listing under the repository’s path, with no credential', async () => {
    const listing = await repositories().listing(`${server.origin}/pub/`, 'http');

    assert.equal(listing.latest, '1.6.0');
    assert.equal(server.requests.at(-1)?.url, '/pub/api/packages/http');
    assert.equal(server.requests.at(-1)?.authorization, undefined);
  });

  it('reads a 404 with any body as not found, and a 401 as needing a token, never as not found', async () => {
    const pub = repositories();

    await assert.rejects(pub.listing(`${server.origin}/pub/`, 'nothing'), NotFoundError);
    await assert.rejects(
      pub.listing(`${server.origin}/pub/`, 'private'),
      (error: unknown) =>
        !(error instanceof NotFoundError) &&
        error instanceof Error &&
        /asks for a token/u.test(error.message) &&
        !error.message.includes('go away'),
    );
    await assert.rejects(
      pub.listing(`${server.origin}/pub/`, 'broken'),
      /could not be read as JSON/u,
    );
  });

  it('asks nothing for a name that is not a package name', async () => {
    const before = server.requests.length;

    await assert.rejects(repositories().listing(`${server.origin}/pub/`, '../x'), /not a valid/u);
    assert.equal(server.requests.length, before);
  });

  it('keeps a listing until Refresh, and forgets a failure at once', async () => {
    const pub = repositories();
    const asked = (): number =>
      server.requests.filter((request) => request.url === '/pub/api/packages/http').length;
    const before = asked();

    await pub.listing(`${server.origin}/pub/`, 'http');
    await pub.listing(`${server.origin}/pub/`, 'http');
    assert.equal(asked(), before + 1);
    pub.expire();
    await pub.listing(`${server.origin}/pub/`, 'http');
    assert.equal(asked(), before + 2);
  });

  it('reads gzip completion data as HTTP says, through the family client', async () => {
    const http = createFetchHttpClient('test-agent');
    const pub = new PubRepositories((url, options) =>
      http(url.replace('https://pub.dev', server.origin), options),
    );

    const names = await pub.completionNames();

    assert.equal(names.length, 20_000);
  });
});

describe('what a listing keeps for every version', () => {
  it('keeps a description only for the version that speaks for the package, and cuts a constraint', () => {
    const listing = parseListing(
      {
        latest: { version: '1.1.0' },
        versions: ['1.0.0', '1.1.0', '1.2.0-dev'].map((version) => ({
          pubspec: {
            description: `about ${version}`,
            environment: { sdk: `^3.0.0${'x'.repeat(500)}` },
          },
          version,
        })),
      },
      'a',
    );

    assert.deepEqual(
      listing.versions.map((entry) => [entry.version, entry.description]),
      [
        ['1.2.0-dev', undefined],
        ['1.1.0', 'about 1.1.0'],
        ['1.0.0', undefined],
      ],
    );
    assert.ok(listing.versions.every((entry) => (entry.sdk?.length ?? 0) <= 128));
  });
});

describe('the versions kept across every listing', () => {
  /** A repository that lists `count` versions of every package it is asked about. */
  const hostile = (count: number) => {
    const versions = Array.from({ length: count }, (_, index) => ({
      archive_url: 'https://example.invalid/a.tar.gz',
      pubspec: { environment: { sdk: '^3.0.0' }, version: `1.0.${String(index)}` },
      version: `1.0.${String(index)}`,
    }));

    return new PubRepositories(() =>
      Promise.resolve({ json: () => Promise.resolve({ versions }), status: 200 }),
    );
  };

  it('stops keeping listings once the repositories have listed MAX_TOTAL_VERSIONS in all', async () => {
    const pub = hostile(10_000);
    const kept = MAX_TOTAL_VERSIONS / 10_000;

    for (let index = 0; index < kept; index += 1) {
      await pub.listing('https://repo.example', `p${String(index)}`);
    }

    await assert.rejects(
      pub.listing('https://repo.example', 'one_too_many'),
      (error: unknown) =>
        !(error instanceof NotFoundError) &&
        error instanceof Error &&
        error.message.includes(MAX_TOTAL_VERSIONS.toLocaleString('en-GB')),
    );
  });

  it('counts a listing once however often it is asked for, and starts again after Refresh', async () => {
    const pub = hostile(10_000);
    const kept = MAX_TOTAL_VERSIONS / 10_000;

    for (let index = 0; index < kept; index += 1) {
      await pub.listing('https://repo.example', `p${String(index)}`);
      await pub.listing('https://repo.example', `p${String(index)}`);
    }

    await assert.rejects(pub.listing('https://repo.example', 'later'));
    pub.expire();
    await pub.listing('https://repo.example', 'later');
  });
});
