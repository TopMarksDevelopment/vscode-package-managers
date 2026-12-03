import assert from 'node:assert/strict';

import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { dotnetFailure } from '../extension/sources/dotnetRunner';
import { createFetchHttpClient, FeedRequestCache } from '../extension/feeds/httpClient';
import {
  createFeedFactory,
  feedKey,
  PackageFeedService,
} from '../extension/feeds/packageFeedService';
import {
  parseDetailedNugetSources,
  resolveSourceProvenance,
} from '../extension/sources/nugetSourceParser';
import { describeNugetSource } from '../extension/sources/sourceCollection';

/**
 * A recognisable secret, planted where NuGet keeps one (a `ClearTextPassword`, a user name and
 * password in an address, a key in a path or a query) and in the output of `dotnet`, and then every
 * output the extension has is searched for it: what the view is told, every message, the names it
 * gives a feed, and what goes over the wire. The approach is the Composer test's, with the same
 * helper. This extension never reads a credential, so this proves it never repeats one either.
 */
const SECRET = 'PLANTED-tok-S3CR3T-9f2b-xyzzy';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`);
const ADDRESSES = {
  embedded: `https://deploy:${SECRET}@embedded.example.test/v3/index.json`,
  inPath: `https://path.example.test/${SECRET}/v3/index.json`,
  inQuery: `https://query.example.test/v3/index.json?apikey=${SECRET}`,
  local: '/srv/feeds/local',
  plain: 'https://plain.example.test/v3/index.json',
} as const;
const NAMES = ['embedded', 'inPath', 'inQuery', 'local', 'plain'] as const;

const configXml = `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
${NAMES.map((name) => `    <add key="${name}" value="${ADDRESSES[name]}" />`).join('\n')}
  </packageSources>
  <packageSourceCredentials>
${NAMES.map(
  (name) => `    <${name}>
      <add key="Username" value="deploy" />
      <add key="ClearTextPassword" value="${SECRET}" />
    </${name}>`,
).join('\n')}
  </packageSourceCredentials>
</configuration>
`;

/** What `dotnet nuget list source --format Detailed` prints for them, address under each name. */
const listing = NAMES.map(
  (name, index) => `  ${String(index + 1)}.  ${name} [Enabled]\n      ${ADDRESSES[name]}`,
).join('\n');

describe('a credential planted in NuGet.Config and in a source address', () => {
  const sources = resolveSourceProvenance(
    parseDetailedNugetSources(listing),
    [{ path: '/ws/NuGet.Config', xml: configXml }],
    '/ws/NuGet.Config',
    { name: 'ws', uri: 'file:///ws' },
    (left, right) => left === right,
  );

  it('is read as the sources it declares, and nothing else', () => {
    assert.deepEqual(
      sources.map((entry) => entry.name),
      [...NAMES],
    );
    assert.deepEqual(
      Object.keys(sources[0] ?? {}).sort(),
      [
        'canRemove',
        'canToggle',
        'declaredIn',
        'enabled',
        'location',
        'name',
        'provenance',
        'workspaceFolder',
        'workspaceFolderUri',
      ].sort(),
    );
  });

  it('is not in anything the view is told of a source, only its host or folder', () => {
    const told = sources.map(describeNugetSource);

    assertNoLeak(LEAK, { told });
    assert.deepEqual(
      told.map((entry) => entry.place),
      [
        'embedded.example.test',
        'path.example.test',
        'query.example.test',
        '/srv/feeds/local',
        'plain.example.test',
      ],
    );
    assert.equal(
      told.every((entry) => !('location' in entry)),
      true,
    );
  });

  it('is not in the name the view gives a feed, which is a digest of the address', () => {
    const keys = Object.values(ADDRESSES).map(feedKey);

    assertNoLeak(LEAK, { keys });
    assert.equal(new Set(keys).size, keys.length);
  });

  it('is not in the message of a feed that cannot be reached, or in a summary of the feeds', async () => {
    // The real client, so that a library’s own message for an address with a password in it is
    // what is searched. Nothing is sent: fetch refuses such an address before any request.
    const service = new PackageFeedService(
      createFeedFactory(new FeedRequestCache(createFetchHttpClient('leak-test/1.0', 500))),
    );
    const summaries = service.configure(sources);
    const search = await service.search('anything', { includePrerelease: false, skip: 0, take: 5 });
    const found = await service.getPackage('Newtonsoft.Json', {});

    assert.equal(
      search.errors.some((error) => error.startsWith('embedded:')),
      true,
    );
    assertNoLeak(LEAK, {
      found: found.errors,
      search: search.errors,
      summaries,
    });
  });

  it('is not in what dotnet failing says, wherever it repeats an address', () => {
    const message = dotnetFailure(
      ['nuget', 'add', 'source', ADDRESSES.embedded, '--name', 'embedded'],
      Object.assign(new Error(`Command failed: dotnet nuget add source ${ADDRESSES.embedded}`), {
        code: 1,
      }),
      `Unable to load the service index for source ${ADDRESSES.inQuery}.\nSee ${ADDRESSES.embedded}`,
    );

    assertNoLeak(LEAK, { message: message.message });
    assert.match(message.message, /embedded\.example\.test/u);
  });

  describe('on the wire', () => {
    let server!: LocalServer;

    before(async () => {
      server = await serve((_request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
      });
    });

    after(async () => {
      await server.close();
    });

    it('is never sent: a request carries no credential header, whatever the config holds', async () => {
      const seen: Record<string, string | string[] | undefined>[] = [];
      const recorder = await serve((request, response) => {
        seen.push(request.headers);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
      });

      try {
        await createFetchHttpClient('leak-test/1.0').get(`${recorder.origin}/v3/index.json`, {
          accept: 'application/json',
          maxBytes: 1000,
        });
      } finally {
        await recorder.close();
      }

      assert.equal(seen.length, 1);
      const names = Object.keys(seen[0] ?? {});

      assert.equal(
        names.some((name) => /authorization|cookie|api-?key/iu.test(name)),
        false,
        names.join(','),
      );
    });

    it('does not make a request at all for an address that holds a user name and password', async () => {
      const hits = server.requests.length;
      const address = `http://deploy:${SECRET}@${server.host}/v3/index.json`;

      await assert.rejects(createFetchHttpClient('leak-test/1.0').get(address, { maxBytes: 1000 }));
      assert.equal(server.requests.length, hits);
    });
  });
});
