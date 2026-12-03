import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { RegistryConfig } from '../extension/npmrc';
import { NpmRegistry, TrustRequiredError } from '../extension/registry';
import { loadRegistryConfig } from '../extension/registryConfig';
import { describeRegistrySources } from '../extension/registrySources';
import { appProject, workspace } from './support/workspace';

/**
 * A recognisable secret, planted everywhere a credential can come from in an `.npmrc` (a token, a
 * user name and password, a registry address, an environment variable), and then every output the
 * extension has is searched for it: what the view is told, every warning and message, and what an
 * object says when someone prints it. The approach is the Composer test's, with the same helper.
 */
const SECRET = 'PLANTED-tok-S3CR3T-9f2b-xyzzy';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`);
const basic = Buffer.from(`deploy:${SECRET}`).toString('base64');
const packument = { 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': {} } };

describe('a credential planted in .npmrc files', () => {
  const servers: LocalServer[] = [];
  let authed!: LocalServer;
  let bystander!: LocalServer;
  let redirecting!: LocalServer;

  const start = async (...args: Parameters<typeof serve>): Promise<LocalServer> => {
    const server = await serve(...args);
    servers.push(server);
    return server;
  };

  before(async () => {
    authed = await start((request, response) => {
      if (request.headers.authorization !== `Bearer ${SECRET}`) {
        response.writeHead(401, { 'content-type': 'text/plain' });
        // A registry may say anything in a refusal, including what it was sent.
        response.end(`refused ${String(request.headers.authorization)} for ${request.url ?? ''}`);
        return;
      }

      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(request.url?.includes('/-/npm/v1/') ? {} : packument));
    });
    bystander = await start((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(packument));
    });
    redirecting = await start((_request, response) => {
      response.writeHead(302, { location: `${bystander.origin}/left-pad` });
      response.end();
    });
  });

  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  const environment = { ENVTOK: SECRET };
  const files = (): Record<string, string> => ({
    '/home/ann/.npmrc': [
      `@priv:registry=${authed.origin}/`,
      `//${authed.host}/:_authToken=\${ENVTOK}`,
      `@redirect:registry=${redirecting.origin}/`,
      `//${redirecting.host}/:_authToken=${SECRET}`,
      `//basic.example.test/:_auth=${basic}`,
      '//pw.example.test/:username=deploy',
      `//pw.example.test/:_password=${Buffer.from(SECRET).toString('base64')}`,
      `@inpath:registry=https://path.example.test/${SECRET}/npm/`,
      `@inquery:registry=https://query.example.test/npm/?token=${SECRET}`,
      `@embedded:registry=https://deploy:${SECRET}@embedded.example.test/`,
    ].join('\n'),
    '/repo/.npmrc': [
      'registry=https://ws.example.test/',
      `//ws.example.test/:_authToken=${SECRET}`,
      '//other.example.test/:_authToken=${ENVTOK}',
      `registry=https://${SECRET}.example.test/`,
    ].join('\n'),
  });
  const sources = (trusted: boolean) =>
    ({ environment, trusted, userConfig: '/home/ann/.npmrc' }) as const;

  it('is used in a trusted workspace, for the host it names, and for no other', async () => {
    const { config } = await loadRegistryConfig(workspace(files()), [appProject], sources(true));
    const http = createFetchHttpClient('leak-test/1.0');
    const registry = new NpmRegistry(http, config);

    assert.equal((await registry.packument('@priv/left-pad')).versions.length, 1);
    assert.equal(
      authed.requests.every((request) => request.authorization === `Bearer ${SECRET}`),
      true,
    );
    assert.equal(
      bystander.requests.every((request) => request.authorization === undefined),
      true,
    );
  });

  it('is sent nowhere before the workspace is trusted, and a refusal asks for trust', async () => {
    const { config } = await loadRegistryConfig(workspace(files()), [appProject], sources(false));
    const registry = new NpmRegistry(createFetchHttpClient('leak-test/1.0'), config);
    const before = { authed: authed.requests.length, redirecting: redirecting.requests.length };

    await assert.rejects(registry.packument('@priv/left-pad'), TrustRequiredError);
    await assert.rejects(
      registry.audit(new Map([['@priv/left-pad', ['1.0.0']]])),
      TrustRequiredError,
    );
    await registry.packument('@redirect/left-pad').catch(() => undefined);

    const asked = [
      ...authed.requests.slice(before.authed),
      ...redirecting.requests.slice(before.redirecting),
    ];
    assert.equal(asked.length >= 3, true);
    assert.equal(
      asked.every((request) => request.authorization === undefined),
      true,
    );
  });

  it('is not sent to the host a redirect leads to, which is another host', async () => {
    const { config } = await loadRegistryConfig(workspace(files()), [appProject], sources(true));
    const registry = new NpmRegistry(createFetchHttpClient('leak-test/1.0'), config);
    const before = bystander.requests.length;

    await registry.packument('@redirect/left-pad');

    assert.equal(redirecting.requests.at(-1)?.authorization, `Bearer ${SECRET}`);
    assert.equal(bystander.requests.length > before, true);
    assert.equal(
      bystander.requests.every((request) => request.authorization === undefined),
      true,
    );
  });

  it('is not in anything the view is told, or any warning, in either trust state', async () => {
    for (const trusted of [true, false]) {
      const loaded = await loadRegistryConfig(workspace(files()), [appProject], sources(trusted));
      const rows = describeRegistrySources(loaded);

      assertNoLeak(LEAK, { rows, warnings: loaded.warnings }, `trusted: ${String(trusted)}`);
      // Where a registry is, said as its host.
      assert.equal(
        rows.some((row) => row.place === 'path.example.test'),
        true,
      );
    }
  });

  it('is not in the message of a refusal, or in what the registry said back', async () => {
    // Without the credential the server says what it was sent, and the error must not repeat it.
    const registry = new NpmRegistry(createFetchHttpClient('leak-test/1.0'), `${authed.origin}/`);
    const failure = await registry.packument('left-pad').catch((error: unknown) => error);

    assert.ok(failure instanceof Error);
    assertNoLeak(LEAK, { message: failure.message });
    assert.match(failure.message, /answered 401/u);
  });

  it('is not printed by the object that holds it, by any way of printing it', async () => {
    const { config } = await loadRegistryConfig(workspace(files()), [appProject], sources(true));

    assertNoLeak(LEAK, {
      inspected: inspect(config, { depth: 10, showHidden: true }),
      json: JSON.stringify(config),
      keys: Object.keys(config).concat(Object.getOwnPropertyNames(config)).join(','),
      signature: config.signature,
      string: String(config),
    });
    assert.equal(RegistryConfig.DEFAULT.signature === config.signature, false);
  });

  it('is not read from a workspace .npmrc through the environment, and says so', async () => {
    const loaded = await loadRegistryConfig(workspace(files()), [appProject], sources(true));

    assert.equal(loaded.config.authorizationFor('https://other.example.test/x'), undefined);
    assert.match(loaded.warnings.join('\n'), /^\.npmrc: .*_authToken was skipped/mu);
  });
});
