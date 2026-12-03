import assert from 'node:assert/strict';

import {
  jsonAnswer,
  scriptedTransport,
} from '../../../../src/family/test/support/scriptedTransport';
import {
  createFetchHttpClient,
  FeedAuthenticationError,
  FeedRequestCache,
} from '../extension/feeds/httpClient';
import { NugetV3Feed } from '../extension/feeds/nugetV3Feed';
import { parseVersion } from '../extension/packages/nugetVersion';
import { FakeHttpClient } from './support/fakeHttpClient';

const INDEX = 'https://feed.example.test/v3/index.json';
const SEARCH_A = 'https://search-a.example.test/query';
const SEARCH_B = 'https://search-b.example.test/query';
const REGISTRATION = 'https://feed.example.test/v3/registration/';

function serviceIndex(http: FakeHttpClient): FakeHttpClient {
  return http.json(INDEX, {
    resources: [
      { '@id': SEARCH_A, '@type': 'SearchQueryService/3.5.0' },
      { '@id': SEARCH_B, '@type': 'SearchQueryService/3.5.0' },
      {
        '@id': 'https://feed.example.test/v3/registration-semver1/',
        '@type': 'RegistrationsBaseUrl',
      },
      { '@id': REGISTRATION, '@type': 'RegistrationsBaseUrl/3.6.0' },
      { '@id': 'http://insecure.example.test/query', '@type': 'SearchQueryService' },
    ],
    version: '3.0.0',
  });
}

function leaf(version: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    catalogEntry: {
      authors: ['Ada', 'Grace'],
      description: `Serilog ${version}`,
      id: 'Serilog',
      listed: true,
      published: '2024-01-01T00:00:00Z',
      version,
      ...extra,
    },
  };
}

function searchUrl(base: string, query: string, skip = 0, take = 20, prerelease = false): string {
  return `${base}?q=${query}&skip=${skip}&take=${take}&prerelease=${prerelease}&semVerLevel=2.0.0`;
}

describe('NugetV3Feed', () => {
  let http: FakeHttpClient;
  let feed: NugetV3Feed;

  beforeEach(() => {
    http = serviceIndex(new FakeHttpClient());
    feed = new NugetV3Feed('key', 'Example', INDEX, new FeedRequestCache(http));
  });

  it('names the host, not the address, when a feed has no service index', async () => {
    const address = 'https://deploy:s3cret@feed.example.test/s3cret/index.json?apikey=s3cret';
    const keyed = new NugetV3Feed(
      'key',
      'Private',
      address,
      new FeedRequestCache(new FakeHttpClient().json(address, [])),
    );

    await assert.rejects(
      keyed.search('serilog', { includePrerelease: false, skip: 0, take: 20 }),
      (error: Error) => {
        assert.match(
          error.message,
          /Private has no NuGet V3 service index at feed\.example\.test\./u,
        );
        assert.doesNotMatch(error.message, /s3cret|deploy|apikey/u);
        return true;
      },
    );
  });

  it('searches with SemVer 2.0.0 and maps untrusted result fields', async () => {
    http.json(searchUrl(SEARCH_A, 'serilog'), {
      data: [
        {
          authors: 'Serilog Contributors',
          description: 'Structured logging',
          iconUrl: 'https://api.example.test/icon.png',
          id: 'Serilog',
          owners: ['serilog', 'nblumhardt'],
          totalDownloads: 42,
          verified: true,
          version: '4.2.0',
          vulnerabilities: [],
        },
        {
          deprecation: { alternatePackage: { id: 'Serilog', range: '*' }, reasons: ['Legacy'] },
          id: 'Serilog.Old',
          version: '1.0.0',
          vulnerabilities: [{ advisoryUrl: 'https://github.com/advisories/GHSA-2', severity: 2 }],
        },
        { id: 'NoVersion' },
        { iconUrl: 'javascript:alert(1)', id: 'Unsafe.Icon', version: '1.0.0' },
      ],
      totalHits: 4,
    });

    const page = await feed.search('serilog', { includePrerelease: false, skip: 0, take: 20 });

    assert.equal(page.totalHits, 4);
    assert.deepEqual(
      page.results.map(({ iconSource, ...result }) => ({ ...result, icon: iconSource?.key })),
      [
        {
          authors: 'Serilog Contributors',
          description: 'Structured logging',
          icon: 'https://api.example.test/icon.png',
          id: 'Serilog',
          owners: 'serilog, nblumhardt',
          totalDownloads: 42,
          verified: true,
          version: '4.2.0',
          vulnerabilities: [],
        },
        {
          deprecation: { alternatePackage: { id: 'Serilog' }, reasons: ['Legacy'] },
          icon: undefined,
          id: 'Serilog.Old',
          version: '1.0.0',
          vulnerabilities: [
            { advisoryUrl: 'https://github.com/advisories/GHSA-2', severity: 'high' },
          ],
        },
        { icon: undefined, id: 'Unsafe.Icon', version: '1.0.0' },
      ],
    );
  });

  it('reads owners and verification from an exact package ID search', async () => {
    const ownerSearch = (id: string): string =>
      searchUrl(SEARCH_A, `packageid%3A${id}`, 0, 1, true);
    http.json(ownerSearch('serilog'), {
      data: [{ id: 'Serilog', owners: ['serilog'], verified: true, version: '4.2.0' }],
    });
    http.json(ownerSearch('Serilog.Sinks.Private'), {
      data: [{ authors: 'Contoso', id: 'Serilog.Sinks.Private', version: '1.0.0' }],
    });
    http.json(ownerSearch('Serilog.Missing'), {
      data: [{ id: 'Serilog.Missing.Other', owners: ['someone'], version: '1.0.0' }],
    });

    assert.deepEqual(await feed.getOwnership('serilog'), { owners: 'serilog', verified: true });
    assert.equal(await feed.getOwnership('Serilog.Sinks.Private'), undefined);
    assert.equal(await feed.getOwnership('Serilog.Missing'), undefined);
  });

  it('fails over to another search replica', async () => {
    http.status(searchUrl(SEARCH_A, 'x'), 503);
    http.json(searchUrl(SEARCH_B, 'x'), { data: [{ id: 'X', version: '1.0.0' }], totalHits: 1 });

    const page = await feed.search('x', { includePrerelease: false, skip: 0, take: 20 });
    assert.deepEqual(
      page.results.map((result) => result.id),
      ['X'],
    );
  });

  it('reads inlined and paged registrations, skipping pages older than requested', async () => {
    const olderPage = 'https://feed.example.test/v3/registration/serilog/page/1.0.0/2.0.0.json';
    const newerPage = 'https://feed.example.test/v3/registration/serilog/page/3.0.0/4.2.0.json';
    http.json(`${REGISTRATION}serilog/index.json`, {
      items: [
        { '@id': olderPage, lower: '1.0.0', upper: '2.0.0' },
        { '@id': newerPage, lower: '3.0.0', upper: '4.2.0' },
        { items: [leaf('5.0.0-beta.1')], lower: '5.0.0-beta.1', upper: '5.0.0-beta.1' },
      ],
    });
    http.json(newerPage, {
      items: [
        leaf('3.0.0', { listed: false }),
        leaf('3.1.0', { published: '1900-01-01T00:00:00Z' }),
        leaf('4.2.0', {
          dependencyGroups: [
            {
              dependencies: [{ id: 'System.Memory', range: '[4.5.5, )' }],
              targetFramework: 'net8.0',
            },
            { targetFramework: '.NETStandard2.0' },
          ],
          deprecation: {
            alternatePackage: { id: 'Serilog.Next', range: '*' },
            message: 'Use the next package.',
            reasons: ['Legacy'],
          },
          iconUrl: 'https://feed.example.test/icon',
          licenseExpression: 'Apache-2.0',
          licenseUrl: 'https://licenses.example.test/Apache-2.0',
          projectUrl: 'javascript:alert(1)',
          requireLicenseAcceptance: true,
          tags: ['logging', 'structured'],
          vulnerabilities: [
            { advisoryUrl: 'https://github.com/advisories/GHSA-1', severity: '3' },
            { severity: '9' },
          ],
        }),
      ],
    });

    const minVersion = parseVersion('3.0.0');
    assert.ok(minVersion);
    const versions = await feed.getVersions('Serilog', { minVersion });
    assert.ok(versions);

    assert.equal(http.count(olderPage), 0);
    assert.deepEqual(
      versions.map((version) => [version.version, version.listed]),
      [
        ['3.0.0', false],
        ['3.1.0', false],
        ['4.2.0', true],
        ['5.0.0-beta.1', true],
      ],
    );

    const { iconSource, ...metadata } = versions[2]?.metadata ?? {};
    assert.equal(iconSource?.key, 'https://feed.example.test/icon');
    assert.deepEqual(metadata, {
      authors: 'Ada, Grace',
      dependencyGroups: [
        { dependencies: [{ id: 'System.Memory', range: '[4.5.5, )' }], targetFramework: 'net8.0' },
        { dependencies: [], targetFramework: '.NETStandard2.0' },
      ],
      deprecation: {
        alternatePackage: { id: 'Serilog.Next' },
        message: 'Use the next package.',
        reasons: ['Legacy'],
      },
      description: 'Serilog 4.2.0',
      id: 'Serilog',
      licenseExpression: 'Apache-2.0',
      licenseUrl: 'https://licenses.example.test/Apache-2.0',
      published: '2024-01-01T00:00:00Z',
      requireLicenseAcceptance: true,
      tags: ['logging', 'structured'],
      version: '4.2.0',
      vulnerabilities: [
        { advisoryUrl: 'https://github.com/advisories/GHSA-1', severity: 'critical' },
        { severity: 'unknown' },
      ],
    });
  });

  it('reports a missing package as not found', async () => {
    assert.equal(await feed.getVersions('Missing', {}), undefined);
  });

  it('explains authentication failures', async () => {
    http.status(`${REGISTRATION}private/index.json`, 401);

    await assert.rejects(
      feed.getVersions('Private', {}),
      (error: unknown) =>
        error instanceof FeedAuthenticationError && /requires authentication/u.test(error.message),
    );
  });

  it('resolves a broken service index once per feed instance', async () => {
    const broken = new FakeHttpClient().status(INDEX, 500);
    const brokenFeed = new NugetV3Feed('key', 'Broken', INDEX, new FeedRequestCache(broken));

    await assert.rejects(brokenFeed.getVersions('A', {}), /HTTP 500/u);
    await assert.rejects(brokenFeed.getVersions('B', {}), /HTTP 500/u);
    assert.equal(broken.count(INDEX), 1);
  });
});

describe('FeedRequestCache', () => {
  const URL_A = 'https://feed.example.test/a.json';

  it('shares one request between concurrent callers and caches the result', async () => {
    const http = new FakeHttpClient().json(URL_A, { value: 1 });
    const cache = new FeedRequestCache(http);

    const results = await Promise.all([
      cache.getJson(URL_A),
      cache.getJson(URL_A),
      cache.getJson(URL_A),
    ]);
    await cache.getJson(URL_A);

    assert.deepEqual(results, [{ value: 1 }, { value: 1 }, { value: 1 }]);
    assert.equal(http.count(URL_A), 1);
  });

  it('does not cache failures, so a retry can recover', async () => {
    let attempts = 0;
    const http = new FakeHttpClient().route(URL_A, () => {
      attempts += 1;
      return attempts === 1
        ? new Error('connection reset')
        : { body: new TextEncoder().encode('{"ok":true}'), status: 200 };
    });
    const cache = new FeedRequestCache(http);

    await assert.rejects(cache.getJson(URL_A), /connection reset/u);
    assert.deepEqual(await cache.getJson(URL_A), { ok: true });
  });

  it('expires cached responses and supports clearing', async () => {
    let now = 0;
    const http = new FakeHttpClient().json(URL_A, { value: 1 });
    const cache = new FeedRequestCache(http, 1000, () => now);

    await cache.getJson(URL_A);
    now = 999;
    await cache.getJson(URL_A);
    now = 1000;
    await cache.getJson(URL_A);
    cache.clear();
    await cache.getJson(URL_A);

    assert.equal(http.count(URL_A), 3);
  });

  it('lets one caller cancel without failing another caller of the same request', async () => {
    const http = new FakeHttpClient().json(URL_A, { value: 1 });
    const cache = new FeedRequestCache(http);
    const controller = new AbortController();

    const cancelled = cache.getJson(URL_A, controller.signal);
    const kept = cache.getJson(URL_A);
    controller.abort();

    await assert.rejects(cancelled, { name: 'AbortError' });
    assert.deepEqual(await kept, { value: 1 });
  });

  it('rejects invalid JSON with a feed error', async () => {
    const http = new FakeHttpClient().bytes(URL_A, new TextEncoder().encode('<html>'));
    await assert.rejects(new FeedRequestCache(http).getJson(URL_A), /returned invalid JSON/u);
  });
});

describe('NugetV3Feed and the addresses its service index names', () => {
  const index = (search: string, registration: string) =>
    jsonAnswer({
      resources: [
        { '@id': search, '@type': 'SearchQueryService/3.5.0' },
        { '@id': registration, '@type': 'RegistrationsBaseUrl/3.6.0' },
      ],
      version: '3.0.0',
    });
  const feedOver = (transport: ReturnType<typeof scriptedTransport>, address: string) =>
    new NugetV3Feed(
      'key',
      'Example',
      address,
      new FeedRequestCache(createFetchHttpClient('test/1.0', undefined, transport)),
    );

  it('never asks one nearer than the feed was, for a search or a package’s versions', async () => {
    const transport = scriptedTransport(
      {
        'https://feed.example.test/v3/index.json': index(
          'https://10.0.0.5/PLANTED/query',
          'https://rebind.example.test/PLANTED/registration/',
        ),
      },
      { 'rebind.example.test': 'thisMachine' },
    );
    const feed = feedOver(transport, 'https://feed.example.test/v3/index.json');

    await assert.rejects(
      feed.search('serilog', { includePrerelease: false, skip: 0, take: 20 }),
      /named an address on a private network, which the request was not sent to/u,
    );
    await assert.rejects(
      feed.getVersions('Serilog', {}),
      /named an address on this machine, which the request was not sent to/u,
    );
    assert.deepEqual(
      transport.requests.map((request) => request.url),
      ['https://feed.example.test/v3/index.json'],
    );
  });

  it('asks them from a feed on the same private network, and holds them to it', async () => {
    const transport = scriptedTransport({
      'https://10.0.0.5/v3/index.json': index(
        'https://10.0.0.6/query',
        'https://127.0.0.1/registration/',
      ),
      'https://10.0.0.6/query?q=serilog&skip=0&take=20&prerelease=false&semVerLevel=2.0.0':
        jsonAnswer({ data: [], totalHits: 0 }),
    });
    const feed = feedOver(transport, 'https://10.0.0.5/v3/index.json');

    assert.deepEqual(
      await feed.search('serilog', { includePrerelease: false, skip: 0, take: 20 }),
      { results: [], totalHits: 0 },
    );
    await assert.rejects(feed.getVersions('Serilog', {}), /on this machine/u);
  });
});
