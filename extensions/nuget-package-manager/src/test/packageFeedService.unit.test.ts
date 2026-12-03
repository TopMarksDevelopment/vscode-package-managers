import assert from 'node:assert/strict';
import path from 'node:path';

import { FeedRequestCache } from '../extension/feeds/httpClient';
import { IconService, toImageDataUri } from '../extension/feeds/iconService';
import type { FeedPackageVersion, PackageFeed } from '../extension/feeds/packageFeed';
import {
  createFeedFactory,
  feedKey,
  PackageFeedService,
} from '../extension/feeds/packageFeedService';
import type { NugetSource } from '../shared/model';
import { FakeHttpClient } from './support/fakeHttpClient';
import { PNG_BYTES } from './support/zipWriter';

function source(name: string, location: string, enabled = true): NugetSource {
  return {
    canRemove: false,
    canToggle: false,
    enabled,
    location,
    name,
    provenance: 'unknown',
    workspaceFolder: 'sample',
    workspaceFolderUri: 'file:///sample',
  };
}

function fakeFeed(
  name: string,
  behaviour: {
    search?: PackageFeed['search'];
    versions?: Record<string, readonly FeedPackageVersion[]>;
    failVersions?: Error;
  },
): PackageFeed {
  return {
    getVersions: (id) =>
      behaviour.failVersions
        ? Promise.reject(behaviour.failVersions)
        : Promise.resolve(behaviour.versions?.[id.toLowerCase()]),
    key: name,
    kind: 'remote',
    name,
    reportsAdvisories: true,
    search: behaviour.search ?? (() => Promise.resolve({ results: [], totalHits: 0 })),
  };
}

describe('PackageFeedService', () => {
  it('queries each enabled location once and reports unsupported sources', () => {
    const factory = createFeedFactory(new FeedRequestCache(new FakeHttpClient()));
    const service = new PackageFeedService(factory);
    const localFolder = path.resolve('packages');

    const summaries = service.configure([
      source('nuget.org', 'https://api.nuget.org/v3/index.json'),
      source('nuget.org copy', 'https://API.nuget.org/v3/index.json/'),
      source('Disabled', 'https://disabled.example.test/v3/index.json', false),
      source('Insecure', 'http://insecure.example.test/v3/index.json'),
      source('Legacy', 'https://legacy.example.test/api/v2'),
      source('Local', localFolder),
    ]);

    assert.deepEqual(
      summaries.map((summary) => [summary.name, summary.kind, summary.unsupportedReason]),
      [
        ['nuget.org', 'remote', undefined],
        ['Insecure', 'remote', 'Plain HTTP sources are not queried; use an HTTPS source.'],
        ['Legacy', 'remote', "NuGet V2 feeds are not supported; use the feed's V3 service index."],
        ['Local', 'local', undefined],
      ],
    );
    assert.equal(
      feedKey('https://Example.test/index.json/'),
      feedKey('https://example.test/index.json'),
    );
    assert.notEqual(feedKey('https://example.test/a.json'), feedKey('https://example.test/b.json'));
  });

  it('names a feed without repeating its address, which can hold a credential', () => {
    for (const address of [
      'https://deploy:s3cret@pkgs.example.test/org/index.json?apikey=s3cret',
      'https://pkgs.example.test/s3cret/index.json',
    ]) {
      assert.match(feedKey(address), /^feed-[0-9a-f]{16}$/u, address);
    }
  });

  it('tells the view which feeds it has without repeating an address that holds a credential', () => {
    const service = new PackageFeedService(
      createFeedFactory(new FeedRequestCache(new FakeHttpClient())),
    );
    const summaries = service.configure([
      source(
        'Private',
        'https://deploy:s3cret@pkgs.example.test/org/s3cret/index.json?apikey=s3cret',
      ),
    ]);

    assert.equal(summaries.length, 1);
    assert.doesNotMatch(JSON.stringify(summaries), /s3cret|deploy|apikey|pkgs\.example/u);
  });

  it('merges search results in source order and keeps other feeds working when one fails', async () => {
    const feeds: Record<string, PackageFeed> = {
      a: fakeFeed('Private', {
        search: () =>
          Promise.resolve({ results: [{ id: 'Contoso.Core', version: '2.0.0' }], totalHits: 1 }),
      }),
      b: fakeFeed('Public', {
        search: () =>
          Promise.resolve({
            results: [
              { id: 'contoso.core', version: '9.9.9' },
              { id: 'Serilog', version: '4.2.0' },
            ],
            totalHits: 30,
          }),
      }),
      c: fakeFeed('Broken', { search: () => Promise.reject(new Error('HTTP 503')) }),
    };
    const service = new PackageFeedService((key, configured) => ({
      ...(feeds[configured.name] as PackageFeed),
      key,
    }));
    service.configure([
      source('a', 'https://a.test/index.json'),
      source('b', 'https://b.test/index.json'),
      source('c', 'https://c.test/index.json'),
    ]);

    const result = await service.search('contoso', { includePrerelease: false, skip: 0, take: 2 });

    assert.deepEqual(
      result.results.map((entry) => [entry.id, entry.version, entry.feedName, entry.feedKey]),
      [
        ['Contoso.Core', '2.0.0', 'Private', feedKey('https://a.test/index.json')],
        ['Serilog', '4.2.0', 'Public', feedKey('https://b.test/index.json')],
      ],
    );
    assert.equal(result.hasMore, true);
    assert.deepEqual(result.errors, ['Broken: HTTP 503']);
  });

  it('searches only the selected feed', async () => {
    let searched = '';
    const service = new PackageFeedService((key) =>
      fakeFeed(key, {
        search: () => {
          searched += key;
          return Promise.resolve({ results: [] });
        },
      }),
    );
    const [, second] = service.configure([
      source('A', 'https://a.test/index.json'),
      source('B', 'https://b.test/index.json'),
    ]);
    assert.ok(second);

    await service.search('x', { feedKey: second.key, includePrerelease: false, skip: 0, take: 20 });

    assert.equal(searched, second.key);
  });

  it('merges versions from every feed newest first, with the first feed winning duplicates', async () => {
    const service = new PackageFeedService((_key, configured) =>
      configured.name === 'A'
        ? fakeFeed('A', {
            versions: {
              serilog: [
                { listed: true, version: '4.0.0' },
                { listed: false, version: '4.1.0' },
              ],
            },
          })
        : configured.name === 'B'
          ? fakeFeed('B', {
              versions: {
                serilog: [
                  { listed: true, version: '4.1.0.0' },
                  { listed: true, version: '4.2.0' },
                ],
              },
            })
          : fakeFeed('C', { failVersions: new Error('timed out') }),
    );
    service.configure([
      source('A', 'https://a.test/index.json'),
      source('B', 'https://b.test/index.json'),
      source('C', 'https://c.test/index.json'),
    ]);

    const result = await service.getPackage('Serilog', {});

    assert.equal(result.found, true);
    assert.deepEqual(result.errors, ['C: timed out']);
    assert.deepEqual(
      result.versions.map((version) => [version.version, version.listed, version.feedName]),
      [
        ['4.2.0', true, 'B'],
        ['4.1.0', false, 'A'],
        ['4.0.0', true, 'A'],
      ],
    );
  });

  it('stops merging when the caller cancels', async () => {
    const controller = new AbortController();
    const service = new PackageFeedService(() =>
      fakeFeed('A', {
        search: () => {
          controller.abort();
          return Promise.resolve({ results: [{ id: 'Late', version: '1.0.0' }] });
        },
      }),
    );
    service.configure([source('A', 'https://a.test/index.json')]);

    await assert.rejects(
      service.search('x', { includePrerelease: false, skip: 0, take: 20 }, controller.signal),
      { name: 'AbortError' },
    );
  });

  it('reads owners only from the feed that supplied the package', async () => {
    const asked: string[] = [];
    const service = new PackageFeedService((key, configured) => ({
      ...fakeFeed(configured.name, {
        versions: { 'contoso.core': [{ listed: true, version: '1.0.0' }] },
      }),
      key,
      ...(configured.name === 'Public'
        ? {
            getOwnership: (id: string) => {
              asked.push(id);
              return Promise.resolve({ owners: 'someone-else', verified: true });
            },
          }
        : {}),
    }));
    service.configure([
      source('Private', 'https://private.test/index.json'),
      source('Public', 'https://public.test/index.json'),
    ]);

    const [supplier] = (await service.getPackage('Contoso.Core', {})).versions;
    assert.equal(supplier?.feedName, 'Private');
    assert.equal(await service.getOwnership('Contoso.Core', supplier.feedKey), undefined);
    assert.deepEqual(asked, []);

    assert.deepEqual(
      await service.getOwnership('Contoso.Core', feedKey('https://public.test/index.json')),
      { owners: 'someone-else', verified: true },
    );
  });
});

describe('IconService', () => {
  it('returns data URIs for raster images only', () => {
    assert.match(toImageDataUri(PNG_BYTES) ?? '', /^data:image\/png;base64,/u);
    assert.equal(toImageDataUri(new TextEncoder().encode('<svg onload="alert(1)"/>')), undefined);
  });

  it('caches icons by key and retries after a failure', async () => {
    let loads = 0;
    const icons = new IconService();
    const failing = {
      key: 'https://icons.test/a.png',
      load: () => {
        loads += 1;
        return loads === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(PNG_BYTES);
      },
    };

    assert.deepEqual(await icons.resolveMany([failing]), {});
    const resolved = await icons.resolveMany([failing, failing]);
    await icons.resolveMany([failing]);

    assert.deepEqual(Object.keys(resolved), ['https://icons.test/a.png']);
    assert.equal(loads, 2);
  });
});
