import assert from 'node:assert/strict';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import { RepositoryClients } from '../extension/composerRepository';
import { NO_AUTH } from '../extension/credentials';
import type { PackageLookup } from '../extension/lookups';
import { checkPackages, createAsk, planLookups, pruneLookups } from '../extension/packageChecks';
import { Packagist } from '../extension/packagist';
import { discoverProjects } from '../extension/projects';
import { composeSources } from '../extension/sources';
import { MemoryFiles } from './support/files';
import { composerRepository, serve } from './support/localRepository';
import type { LocalServer } from './support/localRepository';

/**
 * What the manager does after a change to a project's repositories, with the manifests as Composer
 * leaves them: the host reads them again, and only the packages whose route changed are asked
 * again. Packagist is a fake that records what it is asked; the private repository is a real server
 * on this machine, so what it is asked is what a repository would see.
 */
describe('after a repository is added to a project or removed from it', () => {
  let server!: LocalServer;
  let packagistRequests: string[] = [];

  before(async () => {
    server = await serve(composerRepository({ packages: { 'acme/private': ['1.2.0'] } }));
  });

  after(async () => {
    await server.close();
  });

  beforeEach(() => {
    packagistRequests = [];
    server.requests.length = 0;
  });

  const KNOWN_TO_PACKAGIST = new Set(['acme/open', 'acme/other', 'acme/shared']);
  const packagistHttp: HttpClient = (url) => {
    packagistRequests.push(url);
    const name = /\/p2\/(.+)\.json$/u.exec(url)?.[1] ?? '';

    if (url.includes('/api/security-advisories/')) {
      return Promise.resolve({ json: () => Promise.resolve({ advisories: {} }), status: 200 });
    }

    return KNOWN_TO_PACKAGIST.has(name)
      ? Promise.resolve({
          json: () => Promise.resolve({ packages: { [name]: [{ version: '1.0.0' }] } }),
          status: 200,
        })
      : Promise.resolve({ json: () => Promise.resolve({}), status: 404 });
  };

  const manifest = (value: Record<string, unknown>): string => JSON.stringify(value);

  /** The workspace as the files say, which is all the host ever goes by. */
  async function read(files: Record<string, string>) {
    const workspace = new MemoryFiles(new Map(Object.entries(files)));
    const discovery = await discoverProjects(workspace);
    const composed = await composeSources({
      declarations: discovery.declarations,
      files: workspace,
      projects: discovery.projects,
      trusted: true,
      user: { environmentAuth: NO_AUTH, globalAuth: NO_AUTH, repositories: [], warnings: [] },
    });

    return composed;
  }

  /** One refresh: what is asked is what `planLookups` says is stale, then the answers are kept. */
  async function refresh(
    files: Record<string, string>,
    lookups: Map<string, PackageLookup>,
  ): Promise<string[]> {
    const composed = await read(files);
    const packagist = new Packagist(packagistHttp);
    const repositories = new RepositoryClients(createFetchHttpClient('source-change-test/1.0'));

    pruneLookups(composed.projects, lookups);
    const pending = planLookups(composed.projects, lookups, composed.byProject);

    await checkPackages(
      {
        ask: createAsk({
          credentials: (uri) => composed.byProject.get(uri)?.credentials,
          packagist: () => packagist,
          repositories: () => repositories,
        }),
        isCurrent: () => true,
        lookups,
        onProgress: () => undefined,
        packagist,
        projects: composed.projects,
        signal: new AbortController().signal,
      },
      pending,
    );

    return pending.map((entry) => entry.name).sort();
  }

  /** The packages Packagist and the private repository were asked about since the last reset. */
  const asked = (): string[] =>
    [...packagistRequests, ...server.requests.map((request) => request.url)]
      .flatMap((url) => /\/p2\/(.+)\.json$/u.exec(url)?.[1] ?? [])
      .sort();

  const LIB = manifest({ name: 'lib', require: { 'acme/shared': '^1.0' } });

  it('asks again about a package found through a repository that is then removed, and about no other', async () => {
    const lookups = new Map<string, PackageLookup>();
    const withRepository = {
      '/ws/app/composer.json': manifest({
        name: 'app',
        repositories: {
          private: { only: ['acme/private'], type: 'composer', url: server.origin },
        },
        require: { 'acme/other': '^1.0', 'acme/private': '^1.0' },
      }),
      '/ws/lib/composer.json': LIB,
    };

    assert.deepEqual(await refresh(withRepository, lookups), [
      'acme/other',
      'acme/private',
      'acme/shared',
    ]);
    assert.equal(lookups.get('acme/private')?.status, 'found');
    assert.deepEqual(lookups.get('acme/private')?.from, ['private']);
    assert.equal(lookups.get('acme/other')?.status, 'found');

    packagistRequests = [];
    server.requests.length = 0;

    // Composer's `config --unset repositories.private` leaves no `repositories` at all.
    const removed = {
      ...withRepository,
      '/ws/app/composer.json': manifest({
        name: 'app',
        require: { 'acme/other': '^1.0', 'acme/private': '^1.0' },
      }),
    };

    assert.deepEqual(await refresh(removed, lookups), ['acme/private']);
    assert.equal(lookups.get('acme/private')?.status, 'notFound');
    assert.deepEqual(lookups.get('acme/private')?.releases, []);
    assert.equal(lookups.get('acme/other')?.status, 'found');
    assert.deepEqual(asked(), ['acme/private']);
    assert.deepEqual(server.requests, []);
  });

  it('asks again about the packages of the project it was added to, now that a repository may hold them, and about no other project’s', async () => {
    const lookups = new Map<string, PackageLookup>();
    const before = {
      '/ws/app/composer.json': manifest({
        name: 'app',
        require: { 'acme/open': '^1.0', 'acme/private': '^1.0' },
      }),
      '/ws/lib/composer.json': LIB,
    };

    assert.deepEqual(await refresh(before, lookups), ['acme/open', 'acme/private', 'acme/shared']);
    assert.equal(lookups.get('acme/private')?.status, 'notFound');

    packagistRequests = [];

    // What `composer config repositories.acme-private composer <url>` writes: a named list entry.
    const added = {
      ...before,
      '/ws/app/composer.json': manifest({
        name: 'app',
        repositories: [{ name: 'acme-private', type: 'composer', url: server.origin }],
        require: { 'acme/open': '^1.0', 'acme/private': '^1.0' },
      }),
    };

    assert.deepEqual(await refresh(added, lookups), ['acme/open', 'acme/private']);
    assert.equal(lookups.get('acme/private')?.status, 'found');
    assert.deepEqual(lookups.get('acme/private')?.from, ['acme-private']);
    assert.equal(lookups.get('acme/shared')?.status, 'found');
    assert.equal(
      asked().includes('acme/shared'),
      false,
      'the other project’s package was not asked about',
    );
  });

  it('asks about nothing when a change leaves every route as it was', async () => {
    const lookups = new Map<string, PackageLookup>();
    const files = {
      '/ws/app/composer.json': manifest({
        name: 'app',
        repositories: { private: { only: ['acme/private'], type: 'composer', url: server.origin } },
        require: { 'acme/other': '^1.0' },
      }),
    };

    await refresh(files, lookups);
    packagistRequests = [];

    // The id is spelled the way Composer files it now; the repository, and so every route, is the same.
    assert.deepEqual(
      await refresh(
        {
          '/ws/app/composer.json': manifest({
            name: 'app',
            repositories: [
              { name: 'private', only: ['acme/private'], type: 'composer', url: server.origin },
            ],
            require: { 'acme/other': '^1.0' },
          }),
        },
        lookups,
      ),
      [],
    );
    assert.deepEqual(packagistRequests, []);
  });
});
