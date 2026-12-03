import assert from 'node:assert/strict';

import { buildRegistryConfig, parseNpmrc } from '../extension/npmrc';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient, HttpRequestOptions } from '../../../../src/family/extension/http';
import {
  jsonAnswer,
  redirectTo,
  scriptedTransport,
} from '../../../../src/family/test/support/scriptedTransport';
import {
  encodePackageName,
  NotFoundError,
  notFoundMessage,
  NpmRegistry,
  TrustRequiredError,
} from '../extension/registry';

interface Recorded {
  readonly options: HttpRequestOptions | undefined;
  readonly url: string;
}

function fakeHttp(routes: Record<string, { body?: unknown; location?: string; status?: number }>): {
  readonly http: HttpClient;
  readonly requests: Recorded[];
} {
  const requests: Recorded[] = [];
  const http: HttpClient = (url, options) => {
    requests.push({ options, url });
    const route = routes[url];
    return Promise.resolve({
      json: () => Promise.resolve(route?.body),
      status: route ? (route.status ?? 200) : 404,
      ...(route?.location === undefined ? {} : { location: route.location }),
    });
  };

  return { http, requests };
}

const BASE = 'https://registry.example.test';

describe('notFoundMessage', () => {
  it('names the host of the registry asked, never its path, which can hold a token', () => {
    assert.equal(
      notFoundMessage('https://art.example.test:8443/api/npm/t0k3n/team-a'),
      'Not found in art.example.test:8443. It may be private or come from another registry.',
    );
    assert.match(notFoundMessage('not an address'), /^Not found in the registry\./u);
  });
});

describe('encodePackageName', () => {
  it('keeps the scope marker and encodes the slash', () => {
    assert.equal(encodePackageName('@types/node'), '@types%2Fnode');
    assert.equal(encodePackageName('lodash'), 'lodash');
  });
});

describe('NpmRegistry', () => {
  it('reads versions, deprecation and dist-tags from the abbreviated packument', async () => {
    const { http, requests } = fakeHttp({
      [`${BASE}/left-pad`]: {
        body: {
          'dist-tags': { latest: '1.3.0' },
          versions: { '1.0.0': { deprecated: 'old' }, '1.3.0': {} },
        },
      },
    });
    const packument = await new NpmRegistry(http, BASE).packument('left-pad');

    assert.deepEqual(packument.distTags, { latest: '1.3.0' });
    assert.deepEqual(packument.versions, [
      { deprecated: true, version: '1.0.0' },
      { deprecated: false, version: '1.3.0' },
    ]);
    assert.match(requests[0]?.options?.headers?.accept ?? '', /install-v1/u);
  });

  it('requests a package once however many callers ask', async () => {
    const { http, requests } = fakeHttp({
      [`${BASE}/left-pad`]: { body: { 'dist-tags': {}, versions: {} } },
    });
    const registry = new NpmRegistry(http, BASE);

    await Promise.all([registry.packument('left-pad'), registry.packument('left-pad')]);

    assert.equal(requests.length, 1);
  });

  it('does not cache a failure', async () => {
    let attempts = 0;
    const http: HttpClient = () => {
      attempts += 1;
      return Promise.resolve({
        json: () => Promise.resolve({ 'dist-tags': {}, versions: {} }),
        status: attempts === 1 ? 503 : 200,
      });
    };
    const registry = new NpmRegistry(http, BASE);

    await assert.rejects(registry.packument('flaky'), /503/u);
    await registry.packument('flaky');
    assert.equal(attempts, 2);
  });

  describe('configured registries', () => {
    const config = buildRegistryConfig([
      parseNpmrc(
        [
          '@corp:registry=https://corp.example.test/npm/',
          '//corp.example.test/npm/:_authToken=secret-token',
        ].join('\n'),
        {},
      ),
    ]).config;

    it('fetches a scoped package from its registry with that registry’s token', async () => {
      const { http, requests } = fakeHttp({
        'https://corp.example.test/npm/@corp%2Fui': { body: { 'dist-tags': {}, versions: {} } },
      });

      await new NpmRegistry(http, config).packument('@corp/ui');

      assert.equal(requests[0]?.options?.headers?.authorization, 'Bearer secret-token');
    });

    it('fetches other packages from the public registry without any token', async () => {
      const { http, requests } = fakeHttp({
        'https://registry.npmjs.org/left-pad': { body: { 'dist-tags': {}, versions: {} } },
      });

      await new NpmRegistry(http, config).packument('left-pad');

      assert.equal(requests[0]?.options?.headers?.authorization, undefined);
    });

    it('searches the default registry, not a scoped one', async () => {
      const { http, requests } = fakeHttp({});

      await new NpmRegistry(http, config).search('corp', 0, 20).catch(() => undefined);

      assert.match(requests[0]?.url ?? '', /^https:\/\/registry\.npmjs\.org\/-\/v1\/search/u);
      assert.equal(requests[0]?.options?.headers?.authorization, undefined);
    });

    it('asks the owning registry for advisories, signed in', async () => {
      const { http, requests } = fakeHttp({
        'https://corp.example.test/npm/-/npm/v1/security/advisories/bulk': { body: {} },
      });

      await new NpmRegistry(http, config).audit(new Map([['@corp/ui', ['1.0.0']]]));

      assert.equal(requests[0]?.options?.headers?.authorization, 'Bearer secret-token');
    });

    it('refuses to mix registries in one advisory request', async () => {
      const { http } = fakeHttp({});

      await assert.rejects(
        new NpmRegistry(http, config).audit(
          new Map([
            ['@corp/ui', ['1.0.0']],
            ['left-pad', ['1.0.0']],
          ]),
        ),
        /one registry at a time/u,
      );
    });

    it('tells the user to check their token when a registry refuses it', async () => {
      const { http } = fakeHttp({ 'https://corp.example.test/npm/@corp%2Fui': { status: 401 } });

      await assert.rejects(
        new NpmRegistry(http, config).packument('@corp/ui'),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : '';

          assert.match(message, /corp.example.test answered 401.*.npmrc/u);
          assert.doesNotMatch(message, /secret-token/u);
          return true;
        },
      );
    });
  });

  describe('before the workspace is trusted', () => {
    const withheld = buildRegistryConfig([
      parseNpmrc(
        [
          '@corp:registry=https://corp.example.test/npm/',
          '//corp.example.test/npm/:_authToken=PLANTED-S3CR3T-token',
        ].join('\n'),
        {},
      ),
    ]).config.withholding();

    for (const status of [401, 403, 404]) {
      it(`does not take a ${String(status)} from a registry asked without its token for an answer`, async () => {
        const { http, requests } = fakeHttp({
          'https://corp.example.test/npm/@corp%2Fui': { status },
        });

        await assert.rejects(
          new NpmRegistry(http, withheld).packument('@corp/ui'),
          (error: unknown) => {
            assert.ok(error instanceof TrustRequiredError);
            assert.equal(error instanceof NotFoundError, false);
            assert.match(error.message, /trust this folder to look it up/iu);
            assert.doesNotMatch(error.message, /not found|PLANTED/iu);
            return true;
          },
        );
        // Asked once, without the token, and of no other registry.
        assert.deepEqual(
          requests.map((request) => [request.url, request.options?.headers?.authorization]),
          [['https://corp.example.test/npm/@corp%2Fui', undefined]],
        );
      });
    }

    it('sends no token for advisories, and reads a refusal as a need for trust', async () => {
      const { http, requests } = fakeHttp({
        'https://corp.example.test/npm/-/npm/v1/security/advisories/bulk': { status: 401 },
      });

      await assert.rejects(
        new NpmRegistry(http, withheld).audit(new Map([['@corp/ui', ['1.0.0']]])),
        TrustRequiredError,
      );
      assert.equal(requests[0]?.options?.headers?.authorization, undefined);
    });

    it('still reads a public package, and a 404 from the public registry is not found', async () => {
      const { http } = fakeHttp({
        'https://registry.npmjs.org/left-pad': { body: { 'dist-tags': {}, versions: {} } },
      });
      const registry = new NpmRegistry(http, withheld);

      assert.deepEqual((await registry.packument('left-pad')).versions, []);
      await assert.rejects(registry.packument('nope'), NotFoundError);
    });
  });

  describe('a redirect of a request that carries a credential', () => {
    const TOKEN = 'Bearer PLANTED-S3CR3T-redirect';
    const config = buildRegistryConfig([
      parseNpmrc(
        [
          '@corp:registry=https://corp.example.test/npm/',
          '//corp.example.test/npm/:_authToken=PLANTED-S3CR3T-redirect',
        ].join('\n'),
        {},
      ),
    ]).config;
    const FIRST = 'https://corp.example.test/npm/@corp%2Fui';
    const empty = { body: { 'dist-tags': {}, versions: {} } };
    const sent = (requests: readonly Recorded[]): [string, string | undefined][] =>
      requests.map((request) => [request.url, request.options?.headers?.authorization]);

    it('is followed by hand, and the token goes again only inside its entry', async () => {
      const { http, requests } = fakeHttp({
        [FIRST]: { location: '/npm/mirror/@corp%2Fui', status: 302 },
        'https://corp.example.test/npm/mirror/@corp%2Fui': empty,
      });

      await new NpmRegistry(http, config).packument('@corp/ui');

      assert.deepEqual(sent(requests), [
        [FIRST, TOKEN],
        ['https://corp.example.test/npm/mirror/@corp%2Fui', TOKEN],
      ]);
      assert.equal(
        requests.every((request) => request.options?.redirect === 'manual'),
        true,
      );
    });

    it('is not followed nearer than the registry was, by any spelling', async () => {
      for (const target of [
        'http://localhost:2375/containers/json',
        'https://127.0.0.2/x',
        'https://[::ffff:127.0.0.1]/x',
        'https://rebind.example.test/x',
        'https://169.254.169.254/latest/meta-data/',
      ]) {
        const transport = scriptedTransport(
          {
            [FIRST]: redirectTo('https://corp.example.test/npm/hop'),
            'https://corp.example.test/npm/hop': redirectTo(target),
          },
          { 'rebind.example.test': 'thisMachine' },
        );

        await assert.rejects(
          new NpmRegistry(createFetchHttpClient('test/1.0', {}, transport), config).packument(
            '@corp/ui',
          ),
          /corp\.example\.test redirected the request to (this machine|a private network)/u,
          target,
        );
        assert.deepEqual(
          transport.requests.map((request) => request.url),
          [FIRST, 'https://corp.example.test/npm/hop'],
          target,
        );
      }

      const local = scriptedTransport({
        'http://localhost:4873/@corp%2Fui': redirectTo('http://127.0.0.1:4874/@corp%2Fui'),
        'http://127.0.0.1:4874/@corp%2Fui': jsonAnswer(empty.body),
      });
      const localConfig = buildRegistryConfig([
        parseNpmrc(
          [
            '@corp:registry=http://localhost:4873/',
            '//localhost:4873/:_authToken=PLANTED-S3CR3T-local',
          ].join('\n'),
          {},
        ),
      ]).config;

      await new NpmRegistry(createFetchHttpClient('test/1.0', {}, local), localConfig).packument(
        '@corp/ui',
      );
      assert.equal(local.requests.length, 2);
    });

    it('does not carry the token to another path on the same host', async () => {
      const { http, requests } = fakeHttp({
        [FIRST]: { location: 'https://corp.example.test/other-tenant/@corp%2Fui', status: 307 },
        'https://corp.example.test/other-tenant/@corp%2Fui': empty,
      });

      await new NpmRegistry(http, config).packument('@corp/ui');

      assert.deepEqual(sent(requests), [
        [FIRST, TOKEN],
        ['https://corp.example.test/other-tenant/@corp%2Fui', undefined],
      ]);
    });

    it('does not carry the token to another origin', async () => {
      const { http, requests } = fakeHttp({
        [FIRST]: { location: 'https://cdn.example.test/@corp%2Fui', status: 301 },
        'https://cdn.example.test/@corp%2Fui': empty,
      });

      await new NpmRegistry(http, config).packument('@corp/ui');

      assert.deepEqual(sent(requests), [
        [FIRST, TOKEN],
        ['https://cdn.example.test/@corp%2Fui', undefined],
      ]);
    });

    it('is not followed to plain http on another machine, or more than five times', async () => {
      const toHttp = fakeHttp({
        [FIRST]: { location: 'http://corp.example.test/npm/@corp%2Fui', status: 302 },
      });

      await assert.rejects(new NpmRegistry(toHttp.http, config).packument('@corp/ui'), /redirect/u);
      assert.equal(toHttp.requests.length, 1);

      const looping = fakeHttp({ [FIRST]: { location: FIRST, status: 302 } });

      await assert.rejects(
        new NpmRegistry(looping.http, config).packument('@corp/ui'),
        /redirect/u,
      );
      assert.equal(looping.requests.length, 6);
    });

    it('of an advisory request is never followed, so the names are not posted elsewhere', async () => {
      const { http, requests } = fakeHttp({
        'https://corp.example.test/npm/-/npm/v1/security/advisories/bulk': {
          location: 'https://elsewhere.example.test/bulk',
          status: 307,
        },
      });

      await assert.rejects(
        new NpmRegistry(http, config).audit(new Map([['@corp/ui', ['1.0.0']]])),
        /answered 307/u,
      );
      assert.equal(requests.length, 1);
      assert.equal(requests[0]?.options?.redirect, 'manual');
    });
  });

  it('distinguishes a missing package from a failed request', async () => {
    const { http } = fakeHttp({});

    await assert.rejects(new NpmRegistry(http, BASE).packument('nope'), NotFoundError);
  });

  it('parses a version manifest', async () => {
    const { http } = fakeHttp({
      [`${BASE}/@scope%2Fpkg/latest`]: {
        body: {
          dependencies: { dep: '^1.0.0', bad: 1 },
          deprecated: 'use other',
          description: 'A package',
          homepage: 'https://example.test',
          keywords: ['a', 2],
          license: 'MIT',
          maintainers: [{ name: 'someone' }, {}],
          version: '2.0.0',
        },
      },
    });
    const manifest = await new NpmRegistry(http, BASE).latestManifest('@scope/pkg');

    assert.deepEqual(manifest, {
      dependencies: [{ name: 'dep', range: '^1.0.0' }],
      deprecated: 'use other',
      description: 'A package',
      homepage: 'https://example.test',
      keywords: ['a'],
      license: 'MIT',
      maintainers: ['someone'],
      version: '2.0.0',
    });
  });

  it('maps search hits and reports the total', async () => {
    const { http } = fakeHttp({
      [`${BASE}/-/v1/search?text=react%20hooks&size=20&from=40`]: {
        body: {
          objects: [
            {
              package: {
                date: '2024-01-02T00:00:00Z',
                description: 'Hooks',
                name: 'react-hooks',
                publisher: { username: 'dev' },
                version: '1.0.0',
              },
            },
            { package: { name: 5 } },
          ],
          total: 90,
        },
      },
    });
    const page = await new NpmRegistry(http, BASE).search('react hooks', 40, 20);

    assert.equal(page.total, 90);
    assert.deepEqual(page.hits, [
      {
        date: '2024-01-02T00:00:00Z',
        description: 'Hooks',
        id: 'react-hooks',
        publisher: 'dev',
        version: '1.0.0',
      },
    ]);
  });

  describe('audit', () => {
    const advisory = {
      severity: 'high',
      title: 'Prototype pollution',
      url: 'https://github.com/advisories/GHSA-1',
      vulnerable_versions: '<4.17.21',
    };

    it('posts the exact versions and keeps only advisories that cover them', async () => {
      const { http, requests } = fakeHttp({
        [`${BASE}/-/npm/v1/security/advisories/bulk`]: { body: { lodash: [advisory] } },
      });
      const audited = await new NpmRegistry(http, BASE).audit(
        new Map([['lodash', ['4.17.15', '4.17.21']]]),
      );

      assert.deepEqual(JSON.parse(requests[0]?.options?.body ?? ''), {
        lodash: ['4.17.15', '4.17.21'],
      });
      assert.equal(requests[0]?.options?.method, 'POST');
      assert.deepEqual([...(audited.get('lodash')?.keys() ?? [])], ['4.17.15']);
      assert.deepEqual(audited.get('lodash')?.get('4.17.15'), [
        {
          advisoryUrl: 'https://github.com/advisories/GHSA-1',
          severity: 'high',
          title: 'Prototype pollution',
        },
      ]);
    });

    it('reports an unknown severity as unknown', async () => {
      const { http } = fakeHttp({
        [`${BASE}/-/npm/v1/security/advisories/bulk`]: {
          body: { lodash: [{ ...advisory, severity: 'weird' }] },
        },
      });
      const audited = await new NpmRegistry(http, BASE).audit(new Map([['lodash', ['4.17.15']]]));

      assert.equal(audited.get('lodash')?.get('4.17.15')?.[0]?.severity, 'unknown');
    });

    it('makes no request when there is nothing to check', async () => {
      const { http, requests } = fakeHttp({});

      await new NpmRegistry(http, BASE).audit(new Map());
      assert.equal(requests.length, 0);
    });

    it('fails rather than reporting a package safe when the service errors', async () => {
      const { http } = fakeHttp({
        [`${BASE}/-/npm/v1/security/advisories/bulk`]: { status: 503 },
      });

      await assert.rejects(
        new NpmRegistry(http, BASE).audit(new Map([['lodash', ['4.17.15']]])),
        /503/u,
      );
    });
  });
});
