import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { receiveWebviewMessage } from '../../../../src/family/extension/webviewMessage';
import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { readGoEnvironment } from '../extension/goEnvironment';
import { buildSources, openProxyAccess } from '../extension/goSources';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { ModuleLookup } from '../extension/installedPackages';
import { describeModule } from '../extension/moduleDetails';
import { Osv } from '../extension/osv';
import { auditModules, foundLookup, planAudits } from '../extension/packageChecks';
import { ModuleProxy, parseProxyChain } from '../extension/moduleProxy';
import { discoverProjects } from '../extension/projects';
import { isWebviewToExtensionMessage } from '../shared/messages';
import { MemoryFiles } from './support/files';

/**
 * A recognisable secret, planted in every place a Go address or credential can be written: a
 * `GOPROXY` with a user name, a password and a token in its path and query (in the environment and in
 * the user's `go env` file), a `.netrc`, a folder a `replace` or a `use` names, a `go.sum` line, and
 * text that is not a `go.mod`, whose error a reader would quote. Then every output is searched.
 * A credential is sent only to the proxy it is for, in a trusted workspace; the test says so too.
 */
const SECRET = 'PLANTED-tok-S3CR3T-7c1e-xyzzy';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`);
const address = (host: string): string =>
  `https://deploy:${SECRET}@${host}/${SECRET}?token=${SECRET}`;

const FILES: Readonly<Record<string, string>> = {
  '/ws/go.work': `go 1.22\nuse (\n\t./app\n\t./broken\n\t./${SECRET}\n\t/${SECRET}\n)\nreplace example.test/shared => ./${SECRET}\n`,
  '/ws/app/go.mod': [
    'module example.test/app',
    'go 1.22',
    'require (',
    '\texample.test/alpha v1.0.0',
    '\texample.test/shared v1.0.0',
    '\texample.test/private v1.0.0',
    ')',
    `replace example.test/shared => ../${SECRET}/shared`,
    `replace example.test/alpha v1.0.0 => example.test/other v1.1.0`,
  ].join('\n'),
  '/ws/app/go.sum': `example.test/alpha v1.0.0 h1:${SECRET}=\nexample.test/alpha v1.0.0/go.mod h1:${SECRET}=\n`,
  // Not a go.mod, with the secret in the text an error would quote.
  '/ws/broken/go.mod': `module example.test/broken\nrequire "${address('index.example.test')}" v1.0.0\n`,
  '/ws/.netrc': `machine 127.0.0.1 login deploy password ${SECRET}\n`,
};

const USER_ENV = `GOPROXY=PLACEHOLDER\nGOPRIVATE=example.test/private\nGOAUTH=git /${SECRET}\n`;
const HOME = '/home/someone';

describe('a credential planted in go.mod, go.work, go.sum and Go’s own configuration', () => {
  let server: LocalServer;

  before(async () => {
    server = await serve((request, response) => {
      if ((request.url ?? '').endsWith('/@v/list')) {
        response.writeHead(200);
        response.end('v1.0.0\nv1.1.0\n');
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });

  after(async () => {
    await server.close();
  });

  beforeEach(() => {
    server.requests.length = 0;
  });

  /**
   * Every way a credential can reach a proxy, and every place it is planted: in a `GOPROXY` entry
   * (the environment or the user's own file) or in the user's `.netrc`, with the workspace trusted
   * or not. A secret is never in any output; whether it is sent is checked on its own.
   */
  for (const fromFile of [true, false]) {
    for (const via of ['userinfo', 'netrc'] as const) {
      for (const trusted of [true, false]) {
        it(`reaches no state, row, warning, log or printed object (GOPROXY from ${fromFile ? 'the user’s file' : 'the environment'}, a credential in ${via === 'netrc' ? 'the .netrc' : 'the entry'}, ${trusted ? 'trusted' : 'untrusted'})`, async () => {
          const proxyValue =
            via === 'userinfo' ? `http://deploy:${SECRET}@${server.host}` : server.origin;
          const files = new MemoryFiles(new Map(Object.entries(FILES)));
          const access = await openProxyAccess({
            env: {
              HOME,
              ...(fromFile
                ? {}
                : { GOAUTH: 'netrc', GOPRIVATE: 'example.test/private', GOPROXY: proxyValue }),
            },
            home: HOME,
            http: createFetchHttpClient('test/1.0'),
            platform: 'linux',
            readFile: (file) =>
              Promise.resolve(
                file === `${HOME}/.config/go/env`
                  ? fromFile
                    ? USER_ENV.replace('PLACEHOLDER', proxyValue).replace(
                        /GOAUTH=.*\n/u,
                        'GOAUTH=netrc\n',
                      )
                    : USER_ENV
                  : file === `${HOME}/.netrc` && via === 'netrc'
                    ? `machine ${server.host} login deploy password ${SECRET}\n`
                    : FILES[file],
              ),
            trusted,
          });
          const { proxy } = access;
          const discovery = await discoverProjects(files);
          const lookups = new Map<string, ModuleLookup>();
          const details: unknown[] = [];

          // Every module the view would ask about when it is opened, as the provider asks.
          for (const name of [
            'example.test/alpha',
            'example.test/shared',
            'example.test/private',
          ]) {
            try {
              const listing = await proxy.versions(name);

              lookups.set(
                name,
                await foundLookup(listing, () =>
                  proxy.moduleFile(name, listing.versions[0] ?? 'v1.0.0'),
                ),
              );
              details.push(
                describeModule(name, listing, { includePrerelease: false, inUse: ['v1.0.0'] }),
              );
            } catch (error) {
              details.push(String(error), error instanceof Error ? error.message : '');
              lookups.set(name, {
                message: error instanceof Error ? error.message : '',
                status: 'skipped',
              });
            }
          }

          const log: string[] = [];
          const shown: string[] = [];

          await receiveWebviewMessage(
            { id: 'example.test/alpha', requestId: 1, type: 'loadPackageDetails' },
            {
              handle: () =>
                Promise.reject(new Error(`failed for ${address('index.example.test')}`)),
              isValid: isWebviewToExtensionMessage,
              output: { appendLine: (line) => log.push(line) },
              showError: (text) => shown.push(text),
            },
          );

          const sources = buildSources(access.facts, discovery.projects);

          assert.ok(discovery.projects.length > 0);
          assert.ok(
            discovery.warnings.length > 0,
            'the invalid file and the outside folders are warned about',
          );
          assertNoLeak(LEAK, {
            details,
            log,
            packages: buildInstalledPackages(discovery.projects, lookups),
            factsAsJson: JSON.stringify(access.facts),
            printedAccess: inspect(access, { depth: 10, showHidden: true }),
            proxyAsJson: JSON.stringify(proxy),
            printedProxy: inspect(proxy, { depth: 10, showHidden: true }),
            projects: discovery.projects,
            shown,
            sources,
            warnings: discovery.warnings,
          });
          assert.ok(server.requests.length > 0, 'a proxy was asked');
          assert.ok(
            server.requests.every((request) => !request.url.includes('private')),
            'a private module is not asked of a proxy',
          );
          assert.equal(
            files.reads.includes('/ws/.netrc'),
            false,
            'a .netrc in the workspace is never read',
          );

          // The credential is sent to the proxy it is for when the workspace is trusted, and is
          // withheld otherwise.
          const expected = trusted
            ? `Basic ${Buffer.from(`deploy:${SECRET}`).toString('base64')}`
            : undefined;

          assert.ok(
            server.requests.every((request) => request.authorization === expected),
            `every request ${expected ? 'carries the credential' : 'carries none'}`,
          );
        });
      }
    }
  }

  it('uses no credential at all when GOAUTH names a program, which this view never runs', async () => {
    const access = await openProxyAccess({
      env: {
        GOAUTH: `/usr/bin/helper ${SECRET}`,
        HOME,
        GOPROXY: `http://deploy:${SECRET}@${server.host}`,
      },
      home: HOME,
      http: createFetchHttpClient('test/1.0'),
      platform: 'linux',
      readFile: (file) =>
        Promise.resolve(
          file === `${HOME}/.netrc`
            ? `machine ${server.host} login deploy password ${SECRET}\n`
            : undefined,
        ),
      trusted: true,
    });

    await access.proxy.versions('example.test/alpha');
    assert.ok(server.requests.length > 0);
    assert.ok(server.requests.every((request) => request.authorization === undefined));
    assertNoLeak(LEAK, {
      facts: JSON.stringify(access.facts),
      sources: JSON.stringify(buildSources(access.facts, [])),
    });
  });
});

describe('what is sent to the advisory database', () => {
  let osvServer: LocalServer;
  const bodies: string[] = [];

  before(async () => {
    osvServer = await serve((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        bodies.push(Buffer.concat(chunks).toString('utf8'));
        json(response, { results: [{}, {}, {}, {}, {}, {}] });
      });
    });
  });

  after(async () => {
    await osvServer.close();
  });

  it('is a module path and a version and nothing else, never a private, replaced or local module, and no credential', async () => {
    const files = new MemoryFiles(
      new Map(
        Object.entries({
          '/ws/go.mod': [
            'module example.test/app',
            'require (',
            '\texample.test/alpha v1.0.0',
            '\tprivate.example/secret v1.0.0',
            '\texample.test/replaced v1.0.0',
            '\texample.test/pseudo v0.0.0-20240102030405-abcdef123456',
            '\tmyapp/local v1.0.0',
            ')',
            `replace example.test/replaced => ../${SECRET}`,
          ].join('\n'),
        }),
      ),
    );
    const { projects } = await discoverProjects(files);
    const environment = await readGoEnvironment({
      env: { GOPRIVATE: 'private.example', GOPROXY: `${osvServer.origin}` },
      home: '/home/someone',
      platform: 'linux',
      readFile: () => Promise.resolve(undefined),
    });
    const proxy = new ModuleProxy(createFetchHttpClient('test/1.0'), {
      chain: parseProxyChain(environment.get('GOPROXY')),
      patterns: { noProxy: '', private: environment.get('GOPRIVATE') },
    });
    const osv = new Osv(createFetchHttpClient('test/1.0'), { base: osvServer.origin });
    const audits = new Map<string, AuditResult>();

    await auditModules(
      {
        advisory: (id, signal) => osv.advisory(id, signal),
        audits,
        isCurrent: () => true,
        onProgress: () => undefined,
        query: (batch, signal) => osv.query(batch, signal),
        signal: new AbortController().signal,
      },
      planAudits(projects, audits, (path) => proxy.isPrivate(path)),
    );

    assert.deepEqual(
      bodies.map((body): unknown => JSON.parse(body)),
      [
        {
          queries: [{ package: { ecosystem: 'Go', name: 'example.test/alpha' }, version: '1.0.0' }],
        },
      ],
    );
    assertNoLeak(LEAK, { audits: [...audits], bodies, requests: osvServer.requests });
    assert.ok(osvServer.requests.every((request) => request.authorization === undefined));
  });
});
