import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { ModuleProxy, parseProxyChain } from '../extension/moduleProxy';
import type { ProxyCredentials } from '../extension/moduleProxy';
import { parseNetrc } from '../../../../src/family/extension/netrc';

const SECRET = 'PLANTED-proxy-pw-5d2f';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`, 'deploy');
const basic = (login: string, password: string): string =>
  `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
const NONE = { noProxy: '', private: '' };

describe('a credential to a proxy', () => {
  let proxy: LocalServer;
  let other: LocalServer;
  let redirect: 'cross' | 'none' = 'none';

  before(async () => {
    other = await serve((_request, response) => {
      response.writeHead(200);
      response.end('v1.0.0\n');
    });
    proxy = await serve((request, response) => {
      if (redirect === 'cross') {
        response.writeHead(302, { location: `${other.origin}${request.url ?? ''}` });
        response.end();
      } else if (request.url?.includes('/locked/')) {
        response.writeHead(request.headers.authorization === basic('deploy', SECRET) ? 200 : 401);
        response.end('v1.0.0\n');
      } else if ((request.url ?? '').endsWith('/@v/list')) {
        response.writeHead(200);
        response.end('v1.0.0\nv1.1.0\n');
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });

  after(async () => {
    await proxy.close();
    await other.close();
  });

  beforeEach(() => {
    redirect = 'none';
    proxy.requests.length = 0;
    other.requests.length = 0;
  });

  const http = createFetchHttpClient('test');
  const asking = (entry: string, credentials?: ProxyCredentials, trusted = true): ModuleProxy =>
    new ModuleProxy(http, { chain: parseProxyChain(entry, credentials), patterns: NONE, trusted });
  const netrc = (machine: string): ProxyCredentials => ({
    netrc: parseNetrc(`machine ${machine} login deploy password ${SECRET}`),
    userinfo: false,
  });
  const userinfo: ProxyCredentials = { netrc: parseNetrc(''), userinfo: true };

  it('sends the .netrc entry of the host and port as Basic authentication', async () => {
    await asking(proxy.origin, netrc(proxy.host)).versions('example.test/locked/mod');

    assert.ok(proxy.requests.length > 0);
    assert.ok(proxy.requests.every((request) => request.authorization === basic('deploy', SECRET)));
  });

  it('sends none when the .netrc entry names the host without the port it is asked on', async () => {
    const [host] = proxy.host.split(':');

    await assert.rejects(
      asking(proxy.origin, netrc(host ?? '')).versions('example.test/locked/mod'),
      /answered 401/u,
    );
    assert.ok(proxy.requests.every((request) => request.authorization === undefined));
  });

  it('sends the user name and password written in an entry of GOPROXY, never keeping the address whole', async () => {
    const entry = `http://deploy:${SECRET}@${proxy.host}`;
    const chain = parseProxyChain(entry, userinfo);

    await new ModuleProxy(http, { chain, patterns: NONE }).versions('example.test/locked/mod');
    assert.ok(proxy.requests.every((request) => request.authorization === basic('deploy', SECRET)));
    assertNoLeak(LEAK, {
      inspected: inspect(chain, { depth: 8, showHidden: true }),
      json: JSON.stringify(chain),
      string: String(chain),
    });
  });

  it('decodes a percent-encoded password, and refuses one that cannot be a header value', async () => {
    const encoded = parseProxyChain(`http://deploy:p%40ss@${proxy.host}`, userinfo);
    const bad = parseProxyChain(`http://deploy:bad%0Dvalue@${proxy.host}`, userinfo);
    const broken = parseProxyChain(`http://deploy:%E0%A4%A@${proxy.host}`, userinfo);

    await new ModuleProxy(http, { chain: encoded, patterns: NONE }).versions('example.test/m');
    assert.equal(proxy.requests[0]?.authorization, basic('deploy', 'p@ss'));
    // Go would send it, so the proxy is asked as a stranger whose 404 is not believed (GO-1).
    for (const chain of [bad, broken]) {
      const entry = chain.entries[0];

      assert.match(entry?.kind === 'proxy' ? (entry.withheld ?? '') : '', /one header value/u);
      assertNoLeak(LEAK, { chain: JSON.stringify(chain) });
    }
  });

  it('sends no credential at all when none is allowed: a workspace that is not trusted asks as the public', async () => {
    await asking(`http://deploy:${SECRET}@${proxy.host}`).versions('example.test/m');
    await assert.rejects(
      asking(proxy.origin, undefined, false).versions('example.test/locked/mod'),
      /sent only once you trust this workspace/u,
    );
    assert.ok(proxy.requests.length > 0);
    assert.ok(proxy.requests.every((request) => request.authorization === undefined));
  });

  it('never sends a credential over http to another machine, or to an address with a query', () => {
    const chain = parseProxyChain(
      [
        `http://deploy:${SECRET}@remote.example.com`,
        `https://deploy:${SECRET}@remote.example.com/x?token=${SECRET}`,
      ].join(','),
      userinfo,
    );

    assert.deepEqual(
      chain.entries.map((entry) => entry.kind),
      ['unusable', 'unusable'],
    );
    assertNoLeak(LEAK, { chain: JSON.stringify(chain) });
  });

  it('does not follow a redirect with a credential, and says so without saying where it pointed', async () => {
    redirect = 'cross';

    await assert.rejects(
      asking(proxy.origin, netrc(proxy.host)).versions('example.test/m'),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : '';

        assert.match(message, /redirected the request, and the credential was not sent on/u);
        assert.doesNotMatch(message, new RegExp(other.host.replaceAll('.', '\\.'), 'u'));
        return true;
      },
    );
    assert.equal(other.requests.length, 0, 'the other server was never asked');
  });

  it('ends the lookup at a refused redirect, and does not go on to the next proxy after |', async () => {
    redirect = 'cross';

    await assert.rejects(
      asking(`${proxy.origin}|${other.origin}`, netrc(proxy.host)).versions(
        'corp.example/internal/billing',
      ),
      /redirected the request, and the credential was not sent on/u,
    );
    assert.equal(other.requests.length, 0, 'the next proxy was never asked for the path');
  });

  it('follows a redirect when there is no credential, as Go does', async () => {
    redirect = 'cross';

    const listing = await asking(proxy.origin).versions('example.test/m');

    assert.ok(listing.versions.includes('v1.0.0'));
    assert.ok(other.requests.length > 0);
    assert.ok(other.requests.every((request) => request.authorization === undefined));
  });

  it('says a refused credential was not accepted, without repeating it', async () => {
    const wrong: ProxyCredentials = {
      netrc: parseNetrc(`machine ${proxy.host} login deploy password not-the-${SECRET}`),
      userinfo: false,
    };

    await assert.rejects(
      asking(proxy.origin, wrong).versions('example.test/locked/mod'),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : '';

        assert.match(message, /did not accept the credential from your \.netrc/u);
        assertNoLeak(LEAK, { message });
        return true;
      },
    );
  });

  it('says what to do about a 401 when no credential is set', async () => {
    await assert.rejects(
      asking(proxy.origin).versions('example.test/locked/mod'),
      /Go reads one from a machine line for 127\.0\.0\.1:\d+ in your \.netrc/u,
    );
  });

  it('keeps the credential out of what is thrown, printed or shown, whichever way it failed', async () => {
    const failures: string[] = [];

    for (const entry of [
      `http://deploy:${SECRET}@127.0.0.1:1`,
      `http://deploy:${SECRET}@${proxy.host}`,
    ]) {
      try {
        await new ModuleProxy(http, {
          chain: parseProxyChain(entry, userinfo),
          patterns: NONE,
        }).versions('example.test/locked/nothing');
      } catch (error) {
        failures.push(error instanceof Error ? `${error.message}\n${String(error.stack)}` : '');
      }
    }

    assert.ok(failures.length > 0);
    assertNoLeak(LEAK, { failures });
  });
});
