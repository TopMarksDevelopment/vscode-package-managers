import assert from 'node:assert/strict';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import {
  redirectTo,
  scriptedTransport,
} from '../../../../src/family/test/support/scriptedTransport';
import {
  RepositoryClients,
  RepositoryError,
  UnsupportedRepositoryError,
} from '../extension/composerRepository';
import { Credentials, parseAuth } from '../extension/credentials';
import { composerRepository, json, serve } from './support/localRepository';
import type { LocalServer } from './support/localRepository';

const SECRET = 'tok-S3CR3T-9f2b';
const basic = (user: string, password: string): string =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const authFor = (host: string, password = SECRET): Credentials =>
  Credentials.from(parseAuth({ 'http-basic': { [host]: { password, username: 'deploy' } } }));

const http = createFetchHttpClient('composer-repository-test/1.0');
const versions = (releases: readonly { readonly version: string }[] | undefined): string[] =>
  (releases ?? []).map((release) => release.version);

describe('RepositoryClients against a repository on this machine', () => {
  const servers: LocalServer[] = [];
  const start = async (...args: Parameters<typeof serve>): Promise<LocalServer> => {
    const server = await serve(...args);
    servers.push(server);
    return server;
  };

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it('reads packages.json for the metadata address, then one request for each package', async () => {
    const server = await start(
      composerRepository({ packages: { 'acme/one': ['1.1.0', '1.0.0'] } }),
    );
    const clients = new RepositoryClients(http);

    const releases = await clients.lookUp(server.origin, Credentials.none, 'acme/one');
    await clients.lookUp(server.origin, Credentials.none, 'acme/one');

    assert.deepEqual(versions(releases), ['1.1.0', '1.0.0']);
    assert.deepEqual(
      server.requests.map((request) => request.url),
      ['/packages.json', '/p2/acme/one.json'],
    );
  });

  it('says a package the repository does not have is not there, and not that it failed', async () => {
    const server = await start(composerRepository({ packages: {} }));

    assert.equal(
      await new RepositoryClients(http).lookUp(server.origin, Credentials.none, 'acme/nope'),
      undefined,
    );
  });

  it('sends the credential for the host it names, and the repository answers it', async () => {
    const server = await start(
      composerRepository({
        authorization: basic('deploy', SECRET),
        packages: { 'acme/one': ['1.0.0'] },
      }),
    );
    const clients = new RepositoryClients(http);

    assert.deepEqual(
      versions(await clients.lookUp(server.origin, authFor(server.host), 'acme/one')),
      ['1.0.0'],
    );
    assert.deepEqual(
      new Set(server.requests.map((request) => request.authorization)),
      new Set([basic('deploy', SECRET)]),
    );
  });

  it('sends no credential to a host the credential does not name, even on the same machine', async () => {
    const server = await start(composerRepository({ packages: { 'acme/one': ['1.0.0'] } }));
    const [, port] = server.host.split(':');

    await new RepositoryClients(http).lookUp(
      server.origin,
      authFor(`localhost:${port ?? ''}`),
      'acme/one',
    );

    assert.equal(server.requests.length > 0, true);
    assert.deepEqual(
      server.requests.map((request) => request.authorization),
      server.requests.map(() => undefined),
    );
  });

  it('says a repository needs a credential when it answers 401 and none is set, without its address', async () => {
    const server = await start(
      composerRepository({ authorization: basic('deploy', SECRET), packages: {} }),
    );

    const failure = await new RepositoryClients(http)
      .lookUp(server.origin, Credentials.none, 'acme/one')
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    assert.ok(failure instanceof RepositoryError);
    assert.match(
      failure.message,
      /needs a credential and none is set for its host in auth\.json or COMPOSER_AUTH \(HTTP 401\)/u,
    );
    assert.doesNotMatch(failure.message, new RegExp(`127\\.0\\.0\\.1|${server.host}`, 'u'));
  });

  it('says the credential was refused when it answers 401 to one, without repeating it', async () => {
    const server = await start(
      composerRepository({ authorization: basic('deploy', SECRET), packages: {} }),
    );

    const failure = await new RepositoryClients(http)
      .lookUp(server.origin, authFor(server.host, 'WRONG-PASSWORD'), 'acme/one')
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    assert.ok(failure instanceof RepositoryError);
    assert.match(failure.message, /refused the credential set for its host \(HTTP 401\)/u);
    assert.doesNotMatch(failure.message, /WRONG-PASSWORD|deploy|127\.0\.0\.1/u);
  });

  it('does not keep a failure, so the next request tries again', async () => {
    let healthy = false;
    const server = await start((request, response) => {
      if (!healthy) {
        response.writeHead(503);
        response.end();
        return;
      }

      composerRepository({ packages: { 'acme/one': ['1.0.0'] } })(request, response);
    });
    const clients = new RepositoryClients(http);

    await assert.rejects(clients.lookUp(server.origin, Credentials.none, 'acme/one'), /HTTP 503/u);
    healthy = true;
    assert.deepEqual(versions(await clients.lookUp(server.origin, Credentials.none, 'acme/one')), [
      '1.0.0',
    ]);
  });

  it('tells a repository that is not a v2 one, which it cannot read, from one that failed', async () => {
    const server = await start((_request, response) =>
      json(response, { 'provider-includes': { 'p/provider-%hash%.json': { sha256: 'x' } } }),
    );

    await assert.rejects(
      new RepositoryClients(http).lookUp(server.origin, Credentials.none, 'acme/one'),
      UnsupportedRepositoryError,
    );
  });

  it('says what went wrong without the address when the repository cannot be reached', async () => {
    const server = await start(() => undefined);
    const origin = server.origin;

    await server.close();
    servers.splice(0);

    const failure = await new RepositoryClients(http)
      .lookUp(origin, Credentials.none, 'acme/one')
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    assert.ok(failure instanceof RepositoryError);
    assert.match(failure.message, /^could not be reached \(/u);
    assert.doesNotMatch(failure.message, /127\.0\.0\.1|http/u);
  });

  it('says a reply that is not JSON is that, and does not quote it', async () => {
    const server = await start((_request, response) => {
      response.writeHead(200);
      response.end(`<html>${SECRET}</html>`);
    });

    const failure = await new RepositoryClients(http)
      .lookUp(server.origin, Credentials.none, 'acme/one')
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    assert.ok(failure instanceof RepositoryError);
    assert.equal(failure.message, 'answered with something that is not JSON');
  });

  it('asks a package name only if it is one, so nothing else becomes part of an address', async () => {
    const server = await start(composerRepository({ packages: {} }));

    await assert.rejects(
      new RepositoryClients(http).lookUp(server.origin, Credentials.none, '../../etc/passwd'),
      /not a package name/u,
    );
    assert.deepEqual(server.requests, []);
  });

  describe('when the repository redirects', () => {
    it('follows a redirect on the same host with the credential, deciding again for that address', async () => {
      const server = await start((request, response) => {
        if (request.url === '/packages.json') {
          response.writeHead(302, { location: '/moved/packages.json' });
          response.end();
          return;
        }

        if (request.url === '/moved/packages.json') {
          json(response, { 'metadata-url': '/p2/%package%.json' });
          return;
        }

        composerRepository({
          authorization: basic('deploy', SECRET),
          packages: { 'acme/one': ['1.0.0'] },
        })(request, response);
      });

      const releases = await new RepositoryClients(http).lookUp(
        server.origin,
        authFor(server.host),
        'acme/one',
      );

      assert.deepEqual(versions(releases), ['1.0.0']);
      assert.equal(
        server.requests.every((request) => request.authorization === basic('deploy', SECRET)),
        true,
      );
    });

    it('never sends the credential to another host a redirect leads to', async () => {
      const elsewhere = await start((_request, response) =>
        json(response, { 'metadata-url': '/p2/%package%.json' }),
      );
      const [, otherPort] = elsewhere.host.split(':');
      const origin = await start((_request, response) => {
        response.writeHead(302, { location: `http://127.0.0.1:${otherPort ?? ''}/packages.json` });
        response.end();
      });

      await new RepositoryClients(http)
        .lookUp(origin.origin, authFor(origin.host), 'acme/one')
        .catch(() => undefined);

      assert.equal(origin.requests[0]?.authorization, basic('deploy', SECRET));
      assert.equal(elsewhere.requests.length > 0, true);
      assert.deepEqual(
        elsewhere.requests.map((request) => request.authorization),
        elsewhere.requests.map(() => undefined),
      );
    });

    it('does not follow a redirect to a place it will not ask, such as http on another machine', async () => {
      const server = await start((_request, response) => {
        response.writeHead(302, { location: 'http://repo.example.test/packages.json' });
        response.end();
      });

      await assert.rejects(
        new RepositoryClients(http).lookUp(server.origin, authFor(server.host), 'acme/one'),
        /not https, or http to this machine/u,
      );
      assert.equal(server.requests.length, 1);
    });

    it('does not follow a redirect nearer than the repository was, by any spelling', async () => {
      for (const target of [
        'http://localhost:2375/containers/json',
        'https://127.0.0.2/packages.json',
        'https://[::ffff:127.0.0.1]/packages.json',
        'https://rebind.example.test/packages.json',
        'https://169.254.169.254/latest/meta-data/',
      ]) {
        const transport = scriptedTransport(
          {
            'https://repo.example.test/packages.json': redirectTo(
              'https://repo.example.test/hop.json',
            ),
            'https://repo.example.test/hop.json': redirectTo(target),
          },
          { 'rebind.example.test': 'thisMachine' },
        );

        await assert.rejects(
          new RepositoryClients(createFetchHttpClient('test/1.0', {}, transport)).lookUp(
            'https://repo.example.test',
            Credentials.none,
            'acme/one',
          ),
          /redirected to (this machine|a private network), which it was not sent to/u,
          target,
        );
        assert.deepEqual(
          transport.requests.map((request) => request.url),
          ['https://repo.example.test/packages.json', 'https://repo.example.test/hop.json'],
          target,
        );
      }
    });

    it('never asks a metadata address nearer than the repository was, as it names it in its body', async () => {
      for (const template of [
        'http://127.0.0.1:2375/PLANTED/%package%.json',
        'https://localhost/PLANTED/%package%.json',
        'https://10.0.0.5/PLANTED/%package%.json',
        'https://rebind.example.test/PLANTED/%package%.json',
      ]) {
        const transport = scriptedTransport(
          {
            'https://repo.example.test/packages.json': {
              body: JSON.stringify({ 'metadata-url': template }),
              status: 200,
            },
          },
          { 'rebind.example.test': 'thisMachine' },
        );

        await assert.rejects(
          new RepositoryClients(createFetchHttpClient('test/1.0', {}, transport)).lookUp(
            'https://repo.example.test',
            Credentials.none,
            'acme/one',
          ),
          /(this machine|a private network), which it was not sent to/u,
          template,
        );
        assert.deepEqual(
          transport.requests.map((request) => request.url),
          ['https://repo.example.test/packages.json'],
          template,
        );
      }
    });

    it('binds the metadata address to the farthest the root’s own redirects went', async () => {
      const transport = scriptedTransport({
        'https://10.0.0.5/packages.json': redirectTo('https://cdn.example.test/packages.json'),
        'https://cdn.example.test/packages.json': {
          body: JSON.stringify({ 'metadata-url': 'https://10.0.0.5/p2/%package%.json' }),
          status: 200,
        },
      });

      await assert.rejects(
        new RepositoryClients(createFetchHttpClient('test/1.0', {}, transport)).lookUp(
          'https://10.0.0.5',
          Credentials.none,
          'acme/one',
        ),
        /a private network, which it was not sent to/u,
      );
      assert.equal(transport.requests.length, 2);
    });

    it('still asks a metadata address on this machine from a repository on it', async () => {
      const transport = scriptedTransport({
        'http://localhost:4873/packages.json': {
          body: JSON.stringify({ 'metadata-url': 'http://127.0.0.1:4873/p2/%package%.json' }),
          status: 200,
        },
        'http://127.0.0.1:4873/p2/acme/one.json': {
          body: JSON.stringify({ packages: { 'acme/one': [{ version: '1.0.0' }] } }),
          status: 200,
        },
      });
      const releases = await new RepositoryClients(
        createFetchHttpClient('test/1.0', {}, transport),
      ).lookUp('http://localhost:4873', Credentials.none, 'acme/one');

      assert.deepEqual(versions(releases), ['1.0.0']);
    });

    it('gives up on a redirect that never ends', async () => {
      const server = await start((_request, response) => {
        response.writeHead(302, { location: '/packages.json' });
        response.end();
      });

      await assert.rejects(
        new RepositoryClients(http).lookUp(server.origin, Credentials.none, 'acme/one'),
        /redirected more than it will follow/u,
      );
    });
  });
});

describe('RepositoryClients and the addresses it will use', () => {
  const asked: { readonly headers: Record<string, string> | undefined; readonly url: string }[] =
    [];
  const recording: HttpClient = (url, options) => {
    asked.push({ headers: options?.headers as Record<string, string> | undefined, url });
    return Promise.resolve({
      json: () => Promise.resolve({ 'metadata-url': '/p2/%package%.json' }),
      status: 200,
    });
  };

  afterEach(() => {
    asked.length = 0;
  });

  it('never asks plain HTTP to another machine, with or without a credential', async () => {
    await assert.rejects(
      new RepositoryClients(recording).lookUp(
        'http://repo.example.test',
        authFor('repo.example.test'),
        'acme/one',
      ),
      /not https, or http to this machine/u,
    );
    assert.deepEqual(asked, []);
  });

  it('resolves a metadata address that is a full address, or relative to the repository folder', async () => {
    const urls: string[] = [];
    const capturing: HttpClient = (url) => {
      urls.push(url);
      return Promise.resolve({
        json: () =>
          Promise.resolve(
            url.endsWith('packages.json')
              ? {
                  'metadata-url': url.includes('relative')
                    ? 'p2/%package%.json'
                    : 'https://meta.example.test/%package%.json',
                }
              : { packages: { 'acme/one': [{ version: '1.0.0' }] } },
          ),
        status: 200,
      });
    };

    await new RepositoryClients(capturing).lookUp(
      'https://full.example.test',
      Credentials.none,
      'acme/one',
    );
    await new RepositoryClients(capturing).lookUp(
      'https://repo.example.test/relative/',
      Credentials.none,
      'acme/one',
    );

    assert.deepEqual(urls, [
      'https://full.example.test/packages.json',
      'https://meta.example.test/acme/one.json',
      'https://repo.example.test/relative/packages.json',
      'https://repo.example.test/relative/p2/acme/one.json',
    ]);
  });

  it('uses the packages.json a repository address names, and adds it to one that does not', async () => {
    const urls: string[] = [];
    const capturing: HttpClient = (url) => {
      urls.push(url);
      return Promise.resolve({
        json: () => Promise.resolve({ 'metadata-url': '/p2/%package%.json' }),
        status: url.endsWith('packages.json') ? 200 : 404,
      });
    };

    await new RepositoryClients(capturing).lookUp(
      'https://a.example.test/composer/packages.json',
      Credentials.none,
      'acme/one',
    );
    await new RepositoryClients(capturing).lookUp(
      'https://b.example.test/composer',
      Credentials.none,
      'acme/one',
    );

    assert.deepEqual(
      urls.filter((url) => url.endsWith('packages.json')),
      [
        'https://a.example.test/composer/packages.json',
        'https://b.example.test/composer/packages.json',
      ],
    );
  });
});
