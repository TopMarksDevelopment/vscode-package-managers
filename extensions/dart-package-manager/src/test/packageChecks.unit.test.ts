import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import type { PackageLookup } from '../extension/installedPackages';
import {
  auditPackages,
  checkPackages,
  checkRepositoryAdvisories,
  lookupKeyOf,
  MAX_LOOKUPS,
  planAudits,
  planLookups,
  planRepositoryAdvisories,
  pruneLookups,
} from '../extension/packageChecks';
import { Osv } from '../extension/osv';
import type { Discovery } from '../extension/projects';
import { discoverProjects } from '../extension/projects';
import type { Listing } from '../extension/repository';
import { NotFoundError, parseListing, PubRepositories } from '../extension/repository';
import { defaultRepositoryOf } from '../extension/routes';
import { memoryFiles } from './support/files';

const captured = (folder: string, name: string): unknown =>
  JSON.parse(readFileSync(path.join(__dirname, 'fixtures', folder, name), 'utf8'));
const GHSA = 'GHSA-4rgh-jx4f-qfcq';

const lockOf = (entries: Readonly<Record<string, [string, string?]>>): string =>
  [
    'packages:',
    ...Object.entries(entries).flatMap(([name, [version, url]]) => [
      `  ${name}:`,
      '    dependency: "direct main"',
      `    description: {name: ${name}, sha256: "00", url: "${url ?? 'https://pub.dev'}"}`,
      '    source: hosted',
      `    version: "${version}"`,
    ]),
    'sdks:',
    '  dart: ">=3.6.0 <4.0.0"',
  ].join('\n');

async function discover(
  files: Record<string, string>,
  options: { env?: Record<string, string>; trusted?: boolean } = {},
): Promise<Discovery> {
  return discoverProjects(memoryFiles(files), {
    defaultRoute: defaultRepositoryOf(options.env ?? {}),
    trusted: options.trusted ?? true,
  });
}

const APP = {
  'app/pubspec.lock': lockOf({
    corp_only: ['2.1.0', 'https://corp.example/pub/'],
    http: ['0.13.0'],
    shared: ['1.0.0'],
  }),
  'app/pubspec.yaml': [
    'name: app',
    'dependencies:',
    '  http: ^0.13.0',
    '  corp_only: {hosted: "https://corp.example/pub", version: ^2.0.0}',
    '  from_git: {git: "https://git.example/x.git"}',
    '  local: {path: ../local}',
    '  fixed: any',
    '  shared: ^1.0.0',
    'dev_dependencies:',
    '  flutter_test: {sdk: flutter}',
    'dependency_overrides:',
    '  fixed: 1.0.0',
  ].join('\n'),
};

describe('planLookups', () => {
  it('asks once for each repository and name, and never about git, path, SDK or overridden packages', async () => {
    const discovery = await discover(APP);
    const asked = planLookups(discovery, new Map());

    assert.deepEqual(
      asked.map((entry) => [entry.route.host, entry.route.name]),
      [
        ['corp.example', 'corp_only'],
        ['pub.dev', 'http'],
        ['pub.dev', 'shared'],
      ],
    );
  });

  it('asks a name twice when two projects take it from two repositories, as two packages', async () => {
    const discovery = await discover({
      'a/pubspec.yaml': 'name: a\ndependencies:\n  x: ^1.0.0\n',
      'b/pubspec.yaml':
        'name: b\ndependencies:\n  x: {hosted: "https://corp.example/pub", version: ^1.0.0}\n',
    });

    assert.deepEqual(
      planLookups(discovery, new Map()).map((entry) => entry.route.host),
      ['corp.example', 'pub.dev'],
    );
  });

  it('never asks pub.dev about a name while PUB_HOSTED_URL says another repository is the default', async () => {
    const discovery = await discover(APP, {
      env: { PUB_HOSTED_URL: 'https://mirror.example/pub' },
    });
    const hosts = planLookups(discovery, new Map()).map((entry) => entry.route.host);

    assert.ok(
      hosts.every((host) => host !== 'pub.dev'),
      hosts.join(),
    );
  });

  it('asks no repository a project names of its own while the workspace is untrusted', async () => {
    const discovery = await discover(APP, { trusted: false });

    assert.deepEqual(
      planLookups(discovery, new Map()).map((entry) => entry.route.host),
      ['pub.dev', 'pub.dev'],
    );
  });

  it('keeps what was found, asks again for what failed, and says what it did not ask', async () => {
    const discovery = await discover(APP);
    const lookups = new Map<string, PackageLookup>();
    const [corp, http, shared] = planLookups(discovery, new Map());

    assert.ok(corp && http && shared);
    lookups.set(lookupKeyOf(http.route), {
      listing: parseListing({ versions: [] }, 'http'),
      status: 'found',
    });
    lookups.set(lookupKeyOf(corp.route), { message: 'down', status: 'failed' });
    lookups.set(lookupKeyOf(shared.route), { message: 'gone', status: 'notFound' });

    assert.deepEqual(
      planLookups(discovery, lookups).map((entry) => entry.route.name),
      ['corp_only', 'shared'],
    );
  });

  it('looks only so many up, and says of the rest that they were not', async () => {
    const names = Array.from(
      { length: MAX_LOOKUPS + 5 },
      (_, index) => `package_${String(index).padStart(5, '0')}`,
    );
    const discovery = await discover({
      'app/pubspec.yaml': `name: app\ndependencies:\n${names.map((name) => `  ${name}: any`).join('\n')}\n`,
    });
    const lookups = new Map<string, PackageLookup>();

    assert.equal(planLookups(discovery, lookups).length, MAX_LOOKUPS);
    assert.equal(lookups.size, 5);
    assert.ok(
      [...lookups.values()].every(
        (lookup) => lookup.status === 'skipped' && /was not/u.test(lookup.message),
      ),
    );
  });

  it('forgets what was learnt about a package no project declares any more', async () => {
    const discovery = await discover(APP);
    const lookups = new Map<string, PackageLookup>();

    for (const entry of planLookups(discovery, lookups)) {
      lookups.set(lookupKeyOf(entry.route), { status: 'pending' });
    }

    lookups.set('https://gone.example\ngone', { status: 'pending' });
    pruneLookups(discovery, lookups);

    assert.equal(lookups.size, 3);
  });
});

describe('checkPackages', () => {
  const run = (
    discovery: Discovery,
    lookups: Map<string, PackageLookup>,
    listing: (name: string) => Promise<Listing>,
    state = { current: true },
  ): Parameters<typeof checkPackages>[0] => {
    void discovery;
    return {
      isCurrent: () => state.current,
      listing: (route) => listing(route.name),
      lookups,
      onProgress: () => undefined,
      signal: new AbortController().signal,
    };
  };

  it('records the listing, and says a package is not there or that asking failed, never one for the other', async () => {
    const discovery = await discover(APP);
    const lookups = new Map<string, PackageLookup>();
    const missing = new NotFoundError('shared', 'pub.dev');

    await checkPackages(
      run(discovery, lookups, (name) =>
        name === 'http'
          ? Promise.resolve(parseListing(captured('pubdev', 'listing-http.json'), 'http'))
          : name === 'shared'
            ? Promise.reject(missing)
            : Promise.reject(new Error('503')),
      ),
      planLookups(discovery, lookups),
    );

    const by = (name: string): PackageLookup | undefined =>
      [...lookups].find(([key]) => key.endsWith(`\n${name}`))?.[1];

    assert.equal(by('http')?.status, 'found');
    assert.equal(by('shared')?.status, 'notFound');
    assert.equal(by('corp_only')?.status, 'failed');
  });

  it('records nothing once a newer refresh has superseded it, and leaves no pending lookup when aborted', async () => {
    const discovery = await discover(APP);
    const lookups = new Map<string, PackageLookup>();
    const state = { current: true };
    const controller = new AbortController();
    const asked = planLookups(discovery, lookups);

    await assert.rejects(
      checkPackages(
        {
          isCurrent: () => state.current,
          listing: () => {
            state.current = false;
            controller.abort();
            return Promise.reject(new DOMException('aborted', 'AbortError'));
          },
          lookups,
          onProgress: () => undefined,
          signal: controller.signal,
        },
        asked,
      ),
    );

    assert.ok([...lookups.values()].every((lookup) => lookup.status !== 'pending'));
  });
});

describe('planAudits: what may be put to OSV', () => {
  it('is pub.dev’s packages by name and locked version, and nothing a project names elsewhere', async () => {
    const discovery = await discover(APP);

    assert.deepEqual(planAudits(discovery.projects, discovery, new Map(), true), [
      { name: 'http', version: '0.13.0' },
      { name: 'shared', version: '1.0.0' },
    ]);
  });

  it('is nothing at all in an untrusted workspace', async () => {
    const discovery = await discover(APP, { trusted: false });

    assert.deepEqual(planAudits(discovery.projects, discovery, new Map(), false), []);
  });

  it('is nothing for a package of a mirror the user made the default, or one the lock sends elsewhere', async () => {
    const discovery = await discover(APP, {
      env: { PUB_HOSTED_URL: 'https://mirror.example/pub' },
    });

    assert.deepEqual(planAudits(discovery.projects, discovery, new Map(), true), []);
  });

  it('sends a name that is pub.dev’s in one project and private in another only for the one that is pub.dev’s', async () => {
    const discovery = await discover({
      'a/pubspec.lock': lockOf({ x: ['1.0.0'] }),
      'a/pubspec.yaml': 'name: a\ndependencies:\n  x: ^1.0.0\n',
      'b/pubspec.lock': lockOf({ x: ['9.0.0', 'https://corp.example/pub/'] }),
      'b/pubspec.yaml':
        'name: b\ndependencies:\n  x: {hosted: "https://corp.example/pub", version: ^9.0.0}\n',
    });

    assert.deepEqual(planAudits(discovery.projects, discovery, new Map(), true), [
      { name: 'x', version: '1.0.0' },
    ]);
  });

  it('has no question for a package with no lock, an unreadable version or one already checked', async () => {
    const discovery = await discover({
      'a/pubspec.lock': lockOf({ http: ['0.13.0'] }),
      'a/pubspec.yaml': 'name: a\ndependencies:\n  http: ^0.13.0\n  unlocked: ^1.0.0\n',
    });
    const checked: AuditResult = { findings: [], status: 'checked', unreadable: [] };
    const audits = new Map([[auditKey('http', '0.13.0'), checked]]);

    assert.deepEqual(planAudits(discovery.projects, discovery, audits, true), []);
    assert.deepEqual(planAudits(discovery.projects, discovery, new Map(), true), [
      { name: 'http', version: '0.13.0' },
    ]);
  });

  it('asks about only so many packages', async () => {
    const names = Array.from(
      { length: MAX_LOOKUPS + 5 },
      (_, index) => `package_${String(index).padStart(5, '0')}`,
    );
    const discovery = await discover({
      'app/pubspec.lock': lockOf(Object.fromEntries(names.map((name) => [name, ['1.0.0']]))),
      'app/pubspec.yaml': `name: app\ndependencies:\n${names.map((name) => `  ${name}: any`).join('\n')}\n`,
    });

    assert.equal(planAudits(discovery.projects, discovery, new Map(), true).length, MAX_LOOKUPS);
  });
});

describe('auditPackages, with OSV’s captured answers', () => {
  let server: LocalServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('finds the advisory of http 0.13.0 and clears 1.2.0, in pub_semver’s order', async () => {
    server = await serve((request, response) => {
      if (request.url === '/v1/querybatch') {
        let text = '';
        request.on('data', (chunk: Buffer) => (text += chunk.toString()));
        request.on('end', () => {
          const { queries } = JSON.parse(text) as { queries: { version: string }[] };
          json(response, {
            results: queries.map((query) =>
              query.version === '0.13.0' ? { vulns: [{ id: GHSA }] } : {},
            ),
          });
        });
      } else {
        json(response, captured('osv', `vuln-${GHSA}.json`));
      }
    });

    const osv = new Osv(createFetchHttpClient('test'), { base: server.origin });
    const audits = new Map<string, AuditResult>();

    await auditPackages(
      {
        advisory: (id, signal) => osv.advisory(id, signal),
        audits,
        isCurrent: () => true,
        onProgress: () => undefined,
        query: (batch, signal) => osv.query(batch, signal),
        signal: new AbortController().signal,
      },
      [
        { name: 'http', version: '0.13.0' },
        { name: 'http', version: '1.2.0' },
      ],
    );

    const found = audits.get(auditKey('http', '0.13.0'));
    const clear = audits.get(auditKey('http', '1.2.0'));

    assert.equal(found?.status, 'checked');
    assert.deepEqual(
      found.status === 'checked' ? found.findings.map((finding) => finding.id) : [],
      [GHSA],
    );
    assert.deepEqual(clear, { findings: [], status: 'checked', unreadable: [] });
  });

  it('never calls a version clear when OSV fails, answers nonsense or has a further page', async () => {
    for (const answer of [
      { status: 500, body: {} },
      { status: 200, body: { results: [] } },
      { status: 200, body: { results: [{ next_page_token: 'x', vulns: [] }] } },
      { status: 200, body: { results: [{ vulns: [{ id: '../../x' }] }] } },
    ]) {
      server = await serve((_request, response) => json(response, answer.body, answer.status));
      const osv = new Osv(createFetchHttpClient('test'), { base: server.origin });
      const audits = new Map<string, AuditResult>();

      await auditPackages(
        {
          advisory: (id, signal) => osv.advisory(id, signal),
          audits,
          isCurrent: () => true,
          onProgress: () => undefined,
          query: (batch, signal) => osv.query(batch, signal),
          signal: new AbortController().signal,
        },
        [{ name: 'http', version: '0.13.0' }],
      );

      const result = audits.get(auditKey('http', '0.13.0'));

      assert.notEqual(result?.status, 'checked', JSON.stringify(answer));
      await server.close();
      server = undefined;
    }
  });
});

describe('a repository’s own advisories (D4)', () => {
  let servers: LocalServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((server) => server.close()));
    servers = [];
  });

  const repositoryAt = async (
    handler: Parameters<typeof serve>[0],
  ): Promise<{ readonly origin: string; readonly server: LocalServer }> => {
    const server = await serve(handler);

    servers.push(server);
    return { origin: server.origin, server };
  };

  const listingWith = (advisoriesUpdated?: string): unknown => ({
    ...(advisoriesUpdated ? { advisoriesUpdated } : {}),
    latest: { version: '1.0.0' },
    versions: [{ pubspec: {}, version: '1.0.0' }],
  });

  it('is asked of a third-party repository that advertises it, in a trusted workspace, with no token', async () => {
    const { origin, server } = await repositoryAt((request, response) => {
      if (request.url?.endsWith('/advisories')) {
        json(response, {
          advisories: [
            {
              ...(captured('pubdev', 'advisories-http.json') as { advisories: object[] })
                .advisories[0],
              affected: [
                {
                  package: { ecosystem: 'Pub', name: 'private_pkg' },
                  ranges: [
                    { events: [{ introduced: '0' }, { fixed: '2.0.0' }], type: 'ECOSYSTEM' },
                  ],
                },
              ],
            },
          ],
        });
      } else {
        json(response, listingWith('2026-01-01T00:00:00Z'));
      }
    });
    const discovery = await discover(
      {
        'a/pubspec.lock': lockOf({ private_pkg: ['1.0.0', `${origin}/`] }),
        'a/pubspec.yaml': `name: a\ndependencies:\n  private_pkg: {hosted: "${origin}", version: ^1.0.0}\n`,
      },
      { trusted: true },
    );
    const repositories = new PubRepositories(createFetchHttpClient('test'));
    const lookups = new Map<string, PackageLookup>();
    const audits = new Map<string, AuditResult>();

    await checkPackages(
      {
        isCurrent: () => true,
        listing: (route, signal) => repositories.listing(route.url, route.name, signal),
        lookups,
        onProgress: () => undefined,
        signal: new AbortController().signal,
      },
      planLookups(discovery, lookups),
    );

    const items = planRepositoryAdvisories(discovery.projects, discovery, lookups, audits, true);

    assert.equal(items.length, 1);

    await checkRepositoryAdvisories(
      {
        advisories: (route, signal) => repositories.advisories(route.url, route.name, signal),
        audits,
        isCurrent: () => true,
        onProgress: () => undefined,
        signal: new AbortController().signal,
      },
      items,
    );

    const [item] = items;
    const result = item && audits.get(auditKey(lookupKeyOf(item.route), '1.0.0'));

    assert.equal(result?.status, 'checked');
    assert.equal(result.status === 'checked' ? result.findings.length : 0, 1);
    assert.ok(server.requests.every((request) => request.authorization === undefined));
    assert.ok(
      server.requests.some((request) =>
        request.url.endsWith('/api/packages/private_pkg/advisories'),
      ),
    );
  });

  it('is not asked in an untrusted workspace, of pub.dev, or of a repository that does not advertise it', async () => {
    const withListing = async (
      advisoriesUpdated: string | undefined,
    ): Promise<{ discovery: Discovery; lookups: Map<string, PackageLookup> }> => {
      const { origin } = await repositoryAt((_request, response) =>
        json(response, listingWith(advisoriesUpdated)),
      );
      const discovery = await discover({
        'a/pubspec.lock': lockOf({ private_pkg: ['1.0.0', `${origin}/`] }),
        'a/pubspec.yaml': `name: a\ndependencies:\n  private_pkg: {hosted: "${origin}", version: ^1.0.0}\n`,
      });
      const lookups = new Map<string, PackageLookup>();

      for (const entry of planLookups(discovery, lookups)) {
        lookups.set(lookupKeyOf(entry.route), {
          listing: parseListing(listingWith(advisoriesUpdated), 'private_pkg'),
          status: 'found',
        });
      }

      return { discovery, lookups };
    };
    const advertised = await withListing('2026-01-01T00:00:00Z');
    const silent = await withListing(undefined);

    assert.equal(
      planRepositoryAdvisories(
        advertised.discovery.projects,
        advertised.discovery,
        advertised.lookups,
        new Map(),
        true,
      ).length,
      1,
    );
    assert.equal(
      planRepositoryAdvisories(
        advertised.discovery.projects,
        advertised.discovery,
        advertised.lookups,
        new Map(),
        false,
      ).length,
      0,
    );
    assert.equal(
      planRepositoryAdvisories(
        silent.discovery.projects,
        silent.discovery,
        silent.lookups,
        new Map(),
        true,
      ).length,
      0,
    );

    const pubDev = await discover(APP);
    const found = new Map<string, PackageLookup>();

    for (const entry of planLookups(pubDev, found)) {
      found.set(lookupKeyOf(entry.route), {
        listing: parseListing(listingWith('2026-01-01T00:00:00Z'), entry.route.name),
        status: 'found',
      });
    }

    const routes = planRepositoryAdvisories(pubDev.projects, pubDev, found, new Map(), true).map(
      (item) => item.route.host,
    );

    assert.deepEqual(routes, ['corp.example']);
  });

  it('makes no request for anything a record names: not an id, an alias, a link or an archive', async () => {
    const asked: string[] = [];
    const trap = await repositoryAt((request) => {
      asked.push(request.url ?? '');
    });
    const { origin, server } = await repositoryAt((request, response) => {
      if (request.url?.endsWith('/advisories')) {
        json(response, {
          advisories: [
            {
              affected: [
                { package: { ecosystem: 'Pub', name: 'private_pkg' }, versions: ['1.0.0'] },
              ],
              aliases: ['CVE-2099-0001', 'GHSA-aaaa-bbbb-cccc'],
              id: 'GHSA-xxxx-yyyy-zzzz',
              references: [{ type: 'ADVISORY', url: `${trap.origin}/advisory` }],
              summary: 'x',
            },
          ],
        });
      } else {
        json(response, {
          advisoriesUpdated: '2026-01-01T00:00:00Z',
          replacedBy: 'some_other_private_name',
          versions: [
            {
              archive_url: `${trap.origin}/archive.tar.gz`,
              pubspec: { homepage: `${trap.origin}/home` },
              version: '1.0.0',
            },
          ],
        });
      }
    });
    const osvAsked: string[] = [];
    const repositories = new PubRepositories(createFetchHttpClient('test'));
    const listing = await repositories.listing(`${origin}/`.replace(/\/$/u, ''), 'private_pkg');
    const result = await repositories.advisories(origin, 'private_pkg');

    assert.equal(result.advisories.length, 1);
    assert.deepEqual(listing.discontinued, undefined);
    assert.deepEqual(asked, []);
    assert.deepEqual(osvAsked, []);
    assert.ok(
      server.requests.every((request) => request.url.startsWith('/api/packages/private_pkg')),
    );
  });

  it('says it could not read an answer that is too large, not JSON, wrong in shape or not served, and clears nothing', async () => {
    const answers: [number, string, RegExp][] = [
      [200, 'not json', /could not be read/u],
      [200, '{"advisories": "no"}', /could not be read/u],
      [404, '<Error>NoSuchKey</Error>', /no advisories endpoint/u],
      [401, 'secret challenge text', /asks for a token/u],
      [500, '{}', /answered 500/u],
    ];

    for (const [status, text, message] of answers) {
      const { origin } = await repositoryAt((_request, response) => {
        response.writeHead(status);
        response.end(text);
      });
      const repositories = new PubRepositories(createFetchHttpClient('test'));

      await assert.rejects(
        repositories.advisories(origin, 'private_pkg'),
        message,
        `${String(status)} ${text}`,
      );
    }

    const { origin } = await repositoryAt((_request, response) => {
      response.writeHead(200, { 'content-length': String(64 * 1024 * 1024) });
      response.end('x');
    });

    await assert.rejects(
      new PubRepositories(createFetchHttpClient('test', { maxBytes: 1024 })).advisories(
        origin,
        'private_pkg',
      ),
      /larger than|could not be read/u,
    );
  });

  it('shows no text of a 401 challenge', async () => {
    const { origin } = await repositoryAt((_request, response) => {
      response.writeHead(401, {
        'www-authenticate': 'Bearer realm="pub", message="PLANTED-challenge-text"',
      });
      response.end();
    });
    const failure = await new PubRepositories(createFetchHttpClient('test'))
      .advisories(origin, 'private_pkg')
      .then(
        () => '',
        (error: unknown) => String(error),
      );

    assert.doesNotMatch(failure, /PLANTED/u);
  });

  it('reads at most 200 records, and says an answer with more or with one it cannot read is not the whole', async () => {
    const { origin } = await repositoryAt((_request, response) =>
      json(response, {
        advisories: [
          ...Array.from({ length: 250 }, (_, index) => ({
            affected: [],
            id: `GHSA-aaaa-bbbb-${String(index).padStart(4, '0')}`,
          })),
        ],
      }),
    );
    const many = await new PubRepositories(createFetchHttpClient('test')).advisories(
      origin,
      'private_pkg',
    );

    assert.equal(many.advisories.length, 200);
    assert.equal(many.incomplete, true);

    const odd = await repositoryAt((_request, response) =>
      json(response, {
        advisories: [{ id: '../../x' }, 7, null, { id: 'GHSA-aaaa-bbbb-cccc', affected: [] }],
      }),
    );
    const partial = await new PubRepositories(createFetchHttpClient('test')).advisories(
      odd.origin,
      'private_pkg',
    );

    assert.equal(partial.advisories.length, 1);
    assert.equal(partial.incomplete, true);
  });
});

describe('a secret planted in every place the checks read', () => {
  const SECRETS = {
    gitPassword: 'git-PLANTED',
    hostedPassword: 'hosted-hunter2',
    lockPassword: 'lock-S3CR3T',
    privatePath: 'private-folder-PLANTED',
  };
  const pattern = leakPattern(...Object.values(SECRETS));

  for (const trusted of [true, false]) {
    it(`reaches no request, query or row ${trusted ? 'trusted' : 'untrusted'}`, async () => {
      const discovery = await discover(
        {
          'app/pubspec.lock': lockOf({
            http: ['0.13.0', `https://user:${SECRETS.lockPassword}@mirror.example/pub`],
            private_pkg: ['1.0.0', `https://user:${SECRETS.hostedPassword}@corp.example/pub/`],
          }),
          'app/pubspec.yaml': [
            'name: app',
            'dependencies:',
            '  http: ^0.13.0',
            `  private_pkg: {hosted: "https://user:${SECRETS.hostedPassword}@corp.example/pub", version: ^1.0.0}`,
            `  from_git: {git: "https://user:${SECRETS.gitPassword}@git.example/x.git"}`,
            `  local: {path: "../${SECRETS.privatePath}"}`,
          ].join('\n'),
        },
        { trusted },
      );
      const requests: string[] = [];
      const repositories = new PubRepositories((url, options) => {
        requests.push(url, JSON.stringify(options ?? {}));
        return Promise.resolve({ json: () => Promise.resolve({}), status: 401 });
      });
      const lookups = new Map<string, PackageLookup>();

      await checkPackages(
        {
          isCurrent: () => true,
          listing: (route, signal) => repositories.listing(route.url, route.name, signal),
          lookups,
          onProgress: () => undefined,
          signal: new AbortController().signal,
        },
        planLookups(discovery, lookups),
      );

      const queries = planAudits(discovery.projects, discovery, new Map(), trusted);

      assertNoLeak(
        pattern,
        {
          lookups: [...lookups],
          projects: discovery.projects,
          queries,
          requests,
        },
        trusted ? 'trusted' : 'untrusted',
      );
    });
  }
});
