import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import { RepositoryClients } from '../extension/composerRepository';
import type { PackageLookup } from '../extension/lookups';
import { checkPackages, createAsk, planLookups } from '../extension/packageChecks';
import { Packagist } from '../extension/packagist';
import { discoverProjects } from '../extension/projects';
import { composeSources } from '../extension/sources';
import { readUserConfiguration } from '../extension/userConfiguration';
import { MemoryFiles } from './support/files';
import { composerRepository, json, metadata, serve } from './support/localRepository';
import type { LocalServer } from './support/localRepository';

/**
 * The family's before-trust rule (decided 2026-11-20): until the workspace is trusted a manager asks
 * as a stranger would. The user's own repositories are still asked, but no credential from the
 * global `auth.json` or `COMPOSER_AUTH` goes with the request, and a repository asked without the
 * credential it would have had is never believed when it says "not found": the name is not handed on
 * to a later repository or to Packagist.
 */
const SECRET = 'PLANTED-composer-S3CR3T-before-trust';
const basic = (password: string): string =>
  `Basic ${Buffer.from(`deploy:${password}`).toString('base64')}`;

/** A private repository that hides what it holds from a stranger: 404, not 401, without the header. */
function hiding(authorization: string, packages: Record<string, readonly string[]>) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    const url = request.url ?? '';

    if (url === '/packages.json') {
      json(response, { 'metadata-url': '/p2/%package%.json' });
      return;
    }

    const name = /^\/p2\/(.+)\.json$/u.exec(url)?.[1];
    const versions = name === undefined ? undefined : packages[name];

    if (request.headers.authorization === authorization && name && versions) {
      json(response, metadata(name, versions));
    } else {
      response.writeHead(404);
      response.end();
    }
  };
}

/**
 * A private repository that shows a stranger an empty list: 200 and no releases, not 404. When
 * `rootless`, a stranger's `packages.json` has no `metadata-url` either (another root for strangers,
 * or a version 1 repository).
 */
function emptyForStrangers(
  authorization: string,
  packages: Record<string, readonly string[]>,
  rootless = false,
) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    const url = request.url ?? '';
    const known = request.headers.authorization === authorization;

    if (url === '/packages.json') {
      json(
        response,
        known || !rootless ? { 'metadata-url': '/p2/%package%.json' } : { packages: {} },
      );
      return;
    }

    const name = /^\/p2\/(.+)\.json$/u.exec(url)?.[1] ?? '';
    json(response, metadata(name, known ? (packages[name] ?? []) : []));
  };
}

describe('before the workspace is trusted', () => {
  const servers: LocalServer[] = [];
  let hider!: LocalServer;
  let strict!: LocalServer;
  let bearer!: LocalServer;
  let empty!: LocalServer;
  let rootless!: LocalServer;
  const packagistAsked: string[] = [];

  before(async () => {
    const start = async (...args: Parameters<typeof serve>): Promise<LocalServer> => {
      const server = await serve(...args);
      servers.push(server);
      return server;
    };

    hider = await start(hiding(basic(SECRET), { 'acme/hidden': ['1.0.0'] }));
    strict = await start(
      composerRepository({ authorization: basic(SECRET), packages: { 'acme/strict': ['2.0.0'] } }),
    );
    bearer = await start(hiding(`Bearer ${SECRET}`, { 'acme/bearer': ['3.0.0'] }));
    empty = await start(emptyForStrangers(basic(SECRET), { 'corp/empty': ['5.0.0'] }));
    rootless = await start(emptyForStrangers(basic(SECRET), { 'intra/rootless': ['6.0.0'] }, true));
  });

  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  /** Packagist, which knows only the public package, and records every name it is asked for. */
  const packagistHttp: HttpClient = (url) => {
    packagistAsked.push(url);
    return Promise.resolve(
      url.includes('vendor/public')
        ? { json: () => Promise.resolve(metadata('vendor/public', ['4.0.0'])), status: 200 }
        : { json: () => Promise.resolve({}), status: 404 },
    );
  };

  async function run(trusted: boolean) {
    packagistAsked.length = 0;
    servers.forEach((server) => (server.requests.length = 0));
    const files = new MemoryFiles(
      new Map([
        [
          '/ws/app/composer.json',
          JSON.stringify({
            name: 'acme/app',
            require: {
              'acme/bearer': '^3.0',
              'acme/hidden': '^1.0',
              'vendor/public': '^4.0',
              'acme/strict': '^2.0',
              'corp/empty': '^5.0',
              'intra/rootless': '^6.0',
            },
          }),
        ],
      ]),
    );
    const user = await readUserConfiguration(
      {
        // COMPOSER_AUTH holds the bearer token, the global auth.json the passwords.
        COMPOSER_AUTH: JSON.stringify({ bearer: { [bearer.host]: SECRET } }),
        COMPOSER_HOME: '/home/composer',
      },
      'linux',
      {
        isDirectory: () => false,
        readFile: (path) =>
          Promise.resolve(
            path === '/home/composer/auth.json'
              ? JSON.stringify({
                  'http-basic': {
                    [hider.host]: { password: SECRET, username: 'deploy' },
                    [strict.host]: { password: SECRET, username: 'deploy' },
                    [empty.host]: { password: SECRET, username: 'deploy' },
                    [rootless.host]: { password: SECRET, username: 'deploy' },
                  },
                })
              : path === '/home/composer/config.json'
                ? JSON.stringify({
                    repositories: [
                      // Not canonical, so a miss in each goes on to the next and then Packagist.
                      // `only` keeps vendor/* off them: it goes to Packagist alone.
                      { canonical: false, only: ['acme/*'], type: 'composer', url: hider.origin },
                      { canonical: false, only: ['acme/*'], type: 'composer', url: strict.origin },
                      { canonical: false, only: ['acme/*'], type: 'composer', url: bearer.origin },
                      { only: ['corp/*'], type: 'composer', url: empty.origin },
                      { only: ['intra/*'], type: 'composer', url: rootless.origin },
                    ],
                  })
                : undefined,
          ),
      },
    );
    const discovery = await discoverProjects(files);
    const composed = await composeSources({
      declarations: discovery.declarations,
      files,
      projects: discovery.projects,
      trusted,
      user,
    });
    const lookups = new Map<string, PackageLookup>();
    const packagist = new Packagist(packagistHttp);
    const repositories = new RepositoryClients(createFetchHttpClient('trust-test/1.0'));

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
      planLookups(composed.projects, lookups, composed.byProject),
    );

    return { composed, lookups };
  }

  it('sends no credential from the global auth.json or COMPOSER_AUTH', async () => {
    await run(false);
    const sent = servers.flatMap((server) => server.requests);

    assert.equal(sent.length > 0, true);
    assert.deepEqual(
      sent.filter((request) => request.authorization !== undefined),
      [],
    );
  });

  it('does not take a 404, 401 or 403 from a repository asked without its credential for "not found"', async () => {
    const { lookups } = await run(false);

    for (const name of ['acme/hidden', 'acme/strict', 'acme/bearer']) {
      const lookup = lookups.get(name);

      assert.equal(lookup?.status, 'skipped', name);
      assert.match(lookup?.message ?? '', /Trust this workspace to look it up/u, name);
      assert.doesNotMatch(lookup?.message ?? '', /Not found/u, name);
    }
  });

  it('does not believe a 200 with no release, or a root without metadata-url, from a repository asked without its credential', async () => {
    const { lookups } = await run(false);

    for (const name of ['corp/empty', 'intra/rootless']) {
      const lookup = lookups.get(name);

      assert.equal(lookup?.status, 'skipped', name);
      assert.match(lookup?.message ?? '', /Trust this workspace to look it up/u, name);
    }

    assert.deepEqual(
      packagistAsked.filter((url) => url.includes('corp/') || url.includes('intra/')),
      [],
    );
  });

  it("says that the repository's own only or exclude keeps a public package off that route", async () => {
    const { lookups } = await run(false);

    assert.match(lookups.get('acme/hidden')?.message ?? '', /`only` or `exclude`/u);
  });

  it('hands no such name on to a later repository or to Packagist', async () => {
    await run(false);

    assert.deepEqual(
      packagistAsked.filter((url) => !url.includes('vendor/public')),
      [],
    );
    // acme/hidden stopped at the first repository, so the later two were never asked for it.
    assert.deepEqual(
      [...strict.requests, ...bearer.requests].filter((request) =>
        request.url.includes('acme/hidden'),
      ),
      [],
    );
  });

  it('still looks up on Packagist a package no repository with a withheld credential is asked for', async () => {
    const { lookups } = await run(false);

    assert.equal(lookups.get('vendor/public')?.status, 'found');
  });

  it('says on the Sources tab that the credential waits for trust', async () => {
    const { composed } = await run(false);
    const rows = composed.rows.filter((row) => row.scope === 'global');

    assert.equal(rows.length, 5);
    assert.equal(
      rows.every(
        (row) => !row.hasCredential && /until this workspace is trusted/u.test(row.reason ?? ''),
      ),
      true,
    );
  });

  it('sends each credential to its own host, and finds every package, once trusted', async () => {
    const { lookups } = await run(true);

    assert.equal(lookups.get('acme/hidden')?.status, 'found');
    assert.equal(lookups.get('acme/strict')?.status, 'found');
    assert.equal(lookups.get('acme/bearer')?.status, 'found');
    assert.equal(lookups.get('corp/empty')?.status, 'found');
    assert.equal(lookups.get('intra/rootless')?.status, 'found');
    assert.equal(
      bearer.requests.every((request) => request.authorization === `Bearer ${SECRET}`),
      true,
    );
  });
});
