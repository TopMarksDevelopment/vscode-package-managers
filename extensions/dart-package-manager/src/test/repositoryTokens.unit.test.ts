import assert from 'node:assert/strict';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { parsePubTokens, PubCredentials } from '../extension/pubTokens';
import { NotFoundError, PubRepositories } from '../extension/repository';

const TOKEN = 'PLANTED-S3CR3T-repository-token';
const LEAK = leakPattern(TOKEN);

const LISTING = {
  advisoriesUpdated: '2026-01-01T00:00:00Z',
  latest: { version: '1.0.0' },
  name: 'pkg',
  versions: [{ pubspec: { name: 'pkg' }, version: '1.0.0' }],
};

/**
 * The repository a token is stored for (on 127.0.0.1) and another host (`localhost`) that it may
 * try to send the request on to. Phase 3 left listings and advisories following redirects, since no
 * token was sent; wherever a token goes now, no redirect is followed.
 */
describe('a repository the user holds a token for', () => {
  let elsewhere: LocalServer;
  let repository: LocalServer;

  before(async () => {
    elsewhere = await serve((_request, response) => json(response, LISTING), 'localhost');
    repository = await serve((request, response) => {
      const url = request.url ?? '';

      if (url.startsWith('/pub/api/packages/moved')) {
        response.writeHead(302, { location: `${elsewhere.origin}${url}` });
        response.end();
      } else if (url === '/pub/api/packages/refused') {
        response.writeHead(401, {
          'www-authenticate': `Bearer realm="pub", message="no, and here is ${TOKEN}"`,
        });
        response.end();
      } else if (url === '/pub/api/packages/forbidden') {
        response.writeHead(403);
        response.end();
      } else if (url === '/pub/api/packages/pkg') {
        json(response, LISTING);
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });

  after(async () => {
    await repository.close();
    await elsewhere.close();
  });

  beforeEach(() => {
    repository.requests.length = 0;
    elsewhere.requests.length = 0;
  });

  const base = (): string => `${repository.origin}/pub/`;
  const withToken = (): PubRepositories => {
    const pub = new PubRepositories(createFetchHttpClient('test-agent'));

    pub.useCredentials({
      credentials: parsePubTokens(
        JSON.stringify({ hosted: [{ token: TOKEN, url: base() }], version: 1 }),
        {},
      ),
      trusted: true,
    });
    return pub;
  };

  it('sends the token to the listing and the advisories under its address', async () => {
    const pub = withToken();

    await pub.listing(base(), 'pkg');
    await pub.advisories(base(), 'pkg').catch(() => undefined);
    assert.deepEqual(
      repository.requests.map((request) => [request.url, request.authorization]),
      [
        ['/pub/api/packages/pkg', `Bearer ${TOKEN}`],
        ['/pub/api/packages/pkg/advisories', `Bearer ${TOKEN}`],
      ],
    );
  });

  it('follows no redirect with the token, for a listing or for advisories, and says so', async () => {
    const pub = withToken();
    const errors: string[] = [];

    for (const ask of [() => pub.listing(base(), 'moved'), () => pub.advisories(base(), 'moved')]) {
      await assert.rejects(ask(), (error: unknown) => {
        assert.ok(error instanceof Error && !(error instanceof NotFoundError));
        assert.match(error.message, /redirect/u);
        assert.match(error.message, /not followed/u);
        assert.doesNotMatch(error.message, /localhost/u, 'where it pointed is not said');
        errors.push(error.message);
        return true;
      });
    }

    assert.equal(elsewhere.requests.length, 0, 'nothing reached the other host');
    assert.equal(repository.requests.length, 2);
    assertNoLeak(LEAK, { errors });
  });

  it('still follows a redirect for a repository it sends no token to', async () => {
    const pub = new PubRepositories(createFetchHttpClient('test-agent'));
    const listing = await pub.listing(base(), 'moved');

    assert.equal(listing.latest, '1.0.0');
    assert.equal(elsewhere.requests.length, 1);
    assert.equal(elsewhere.requests[0]?.authorization, undefined);
  });

  it('marks a 401 or 403 as a token not accepted, never as not found, and shows no challenge', async () => {
    const pub = withToken();
    const errors: string[] = [];

    for (const name of ['refused', 'forbidden']) {
      await assert.rejects(pub.listing(base(), name), (error: unknown) => {
        assert.ok(error instanceof Error && !(error instanceof NotFoundError));
        assert.match(error.message, /did not accept the token/u);
        assert.doesNotMatch(error.message, /here is/u);
        errors.push(error.message);
        return true;
      });
    }

    assert.match(pub.accessProblem(base()) ?? '', /did not accept/u);
    assertNoLeak(LEAK, { errors, problem: pub.accessProblem(base()) });

    pub.expire();
    assert.equal(pub.accessProblem(base()), undefined, 'forgotten on Refresh and on trust');
  });

  it('reads no 404 as not found from a repository whose entry’s token is not sent', async () => {
    const pub = new PubRepositories(createFetchHttpClient('test-agent'));

    pub.useCredentials({
      credentials: parsePubTokens(
        JSON.stringify({ hosted: [{ env: 'UNSET_TOKEN_NAME', url: base() }], version: 1 }),
        {},
      ),
      trusted: true,
    });

    await assert.rejects(pub.listing(base(), 'missing'), (error: unknown) => {
      assert.ok(error instanceof Error && !(error instanceof NotFoundError));
      assert.match(error.message, /without/u);
      return true;
    });
    assert.equal(repository.requests[0]?.authorization, undefined);
  });

  it('reads no 404 as not found from a repository other than pub.dev asked untrusted', async () => {
    const pub = new PubRepositories(createFetchHttpClient('test-agent'));

    pub.useCredentials({ credentials: PubCredentials.none('notRead'), trusted: false });
    await assert.rejects(pub.listing(base(), 'missing'), (error: unknown) => {
      assert.ok(error instanceof Error && !(error instanceof NotFoundError));
      assert.match(error.message, /trusted/u);
      return true;
    });
    await assert.rejects(pub.listing(base(), 'refused'), /trusted/u);
  });

  it('sends no token in an untrusted workspace, even when it is handed one', async () => {
    const pub = new PubRepositories(createFetchHttpClient('test-agent'));

    pub.useCredentials({
      credentials: parsePubTokens(
        JSON.stringify({ hosted: [{ token: TOKEN, url: base() }], version: 1 }),
        {},
      ),
      trusted: false,
    });
    await pub.listing(base(), 'pkg');
    assert.equal(repository.requests[0]?.authorization, undefined);
  });

  it('keeps a listing by whether a token was sent, and forgets every listing when that changes', async () => {
    const pub = new PubRepositories(createFetchHttpClient('test-agent'));
    const tokens = parsePubTokens(
      JSON.stringify({ hosted: [{ token: TOKEN, url: base() }], version: 1 }),
      {},
    );

    assert.equal(
      pub.useCredentials({ credentials: PubCredentials.none('missing'), trusted: true }),
      true,
    );
    await pub.listing(base(), 'pkg');
    assert.equal(
      pub.useCredentials({ credentials: PubCredentials.none('missing'), trusted: true }),
      false,
    );
    await pub.listing(base(), 'pkg');
    assert.equal(repository.requests.length, 1, 'kept while nothing changed');

    assert.equal(pub.useCredentials({ credentials: tokens, trusted: true }), true);
    await pub.listing(base(), 'pkg');
    assert.equal(repository.requests.length, 2);
    assert.equal(repository.requests[1]?.authorization, `Bearer ${TOKEN}`);

    assert.equal(
      pub.useCredentials({ credentials: PubCredentials.none('notRead'), trusted: false }),
      true,
    );
    await pub.listing(base(), 'pkg').catch(() => undefined);
    assert.equal(repository.requests.length, 3);
    assert.equal(repository.requests[2]?.authorization, undefined);
  });
});
