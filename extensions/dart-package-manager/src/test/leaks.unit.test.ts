import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { JSDOM } from 'jsdom';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import type { OsvQuery } from '../../../../src/family/extension/osvClient';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { receiveWebviewMessage } from '../../../../src/family/extension/webviewMessage';
import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import type { PackageLookup } from '../extension/installedPackages';
import { buildInstalledPackages } from '../extension/installedPackages';
import {
  auditPackages,
  checkPackages,
  checkRepositoryAdvisories,
  planAudits,
  planLookups,
  planRepositoryAdvisories,
} from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import { createPubRunner, redactingRunner } from '../extension/pubRunner';
import type { PubCredentials } from '../extension/pubTokens';
import { readPubCredentials, tokensFileOf } from '../extension/pubTokens';
import { PubRepositories } from '../extension/repository';
import { defaultRepositoryOf } from '../extension/routes';
import { buildSources } from '../extension/sources';
import { isWebviewToExtensionMessage } from '../shared/messages';
import type { PackageManagerState } from '../shared/model';
import { PackageManagerApp } from '../webview/app';
import { memoryFiles } from './support/files';

/**
 * Every place a secret can be planted for the Dart manager, each distinct, and every output it has
 * searched for all of them (as they are, in base64 and URI-encoded), with the workspace trusted and
 * not. A token goes in exactly one place, the `Authorization` header of a listing or advisories
 * request to the address its entry names, in a trusted workspace; that header is checked on its own
 * and taken out before the search. Every fake carries a word the CI secret scan knows is planted.
 */
const SECRETS = {
  envToken: 'PLANTED-S3CR3T-env-token',
  fileToken: 'PLANTED-S3CR3T-file-token',
  gitPassword: 'git-hunter2',
  hostedPassword: 'hosted-hunter2',
  lockPassword: 'lock-hunter2',
  privatePath: 'private-hunter2-folder',
  pubHostedPassword: 'env-hunter2',
};
const LEAK = leakPattern(...Object.values(SECRETS));
const ENV_NAME = 'CORP_PUB_TOKEN';
const HOME = '/home/someone';

/** The token file at each of pub's places, by the platform and environment that choose it. */
const PLACES = [
  { env: { HOME, XDG_CONFIG_HOME: '/xdg' }, platform: 'linux' },
  { env: { HOME }, platform: 'linux' },
  { env: { HOME: '/Users/someone' }, platform: 'darwin' },
  { env: { APPDATA: String.raw`C:\Users\someone\AppData\Roaming` }, platform: 'win32' },
] as const;

interface Sent {
  readonly authorization?: string;
  readonly url: string;
}

/** The outputs of one run, by name, so a test can search them and the self-check can spoil them. */
type Outputs = Record<string, unknown>;

describe('a secret planted in every place the Dart manager reads one', () => {
  let repository: LocalServer;
  let elsewhere: LocalServer;

  before(async () => {
    elsewhere = await serve((_request, response) => json(response, { versions: [] }), 'localhost');
    repository = await serve((request, response) => {
      const url = request.url ?? '';
      const listing = {
        advisoriesUpdated: '2026-01-01T00:00:00Z',
        latest: { version: '1.1.0' },
        versions: [
          { pubspec: { description: 'A package' }, version: '1.0.0' },
          { pubspec: {}, version: '1.1.0' },
        ],
      };

      if (url.endsWith('/advisories')) {
        json(response, { advisories: [] });
      } else if (url.endsWith('/moved')) {
        response.writeHead(302, { location: `${elsewhere.origin}${url}` });
        response.end();
      } else if (url.endsWith('/refused')) {
        // A hostile repository echoes the token it was sent wherever it can.
        response.writeHead(401, {
          'www-authenticate': `Bearer realm="pub", message="${request.headers.authorization ?? ''}"`,
        });
        response.end(request.headers.authorization ?? '');
      } else if (url.startsWith('/pub/api/packages/') || url.startsWith('/env/api/packages/')) {
        json(response, listing);
      } else {
        response.writeHead(404);
        response.end(`no such thing; you sent ${request.headers.authorization ?? 'nothing'}`);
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

  const tokensFile = (): string =>
    JSON.stringify({
      hosted: [
        { token: SECRETS.fileToken, url: `${repository.origin}/pub` },
        { env: ENV_NAME, url: `${repository.origin}/env/` },
        // Entries a repository may try to be matched by: none is the address a pubspec names.
        { token: SECRETS.fileToken, url: `${repository.origin}/PUB/` },
        { token: SECRETS.fileToken, url: 'https://pub.dev' },
      ],
      version: 1,
    });

  const workspace = (): ReturnType<typeof memoryFiles> =>
    memoryFiles({
      'app/pubspec.yaml': [
        'name: app',
        'dependencies:',
        '  http: ^1.0.0',
        `  private: {hosted: "${repository.origin}/pub", version: ^1.0.0}`,
        `  moved: {hosted: "${repository.origin}/pub", version: ^1.0.0}`,
        `  refused: {hosted: "${repository.origin}/pub", version: ^1.0.0}`,
        `  envpkg: {hosted: "${repository.origin}/env", version: ^1.0.0}`,
        `  sneaky: {hosted: "${repository.origin}/pub/x", version: ^1.0.0}`,
        `  userinfo: {hosted: "http://user:${SECRETS.hostedPassword}@${repository.host}/pub", version: ^1.0.0}`,
        `  from_git: {git: "https://user:${SECRETS.gitPassword}@git.example/x.git"}`,
        `  local: {path: "../${SECRETS.privatePath}"}`,
      ].join('\n'),
      'app/pubspec.lock': [
        'packages:',
        '  http:',
        '    dependency: "direct main"',
        `    description: {name: http, sha256: "00", url: "https://user:${SECRETS.lockPassword}@mirror.example"}`,
        '    source: hosted',
        '    version: "1.0.0"',
        '  private:',
        '    dependency: "direct main"',
        `    description: {name: private, sha256: "00", url: "${repository.origin}/pub/"}`,
        '    source: hosted',
        '    version: "1.0.0"',
      ].join('\n'),
    });

  /** Runs everything the view does with what it reads, and collects every output it has. */
  async function run(options: {
    readonly environment: Readonly<Record<string, string>>;
    readonly place: (typeof PLACES)[number];
    readonly trusted: boolean;
  }): Promise<{ outputs: Outputs; reads: string[]; sent: Sent[] }> {
    const { place, trusted } = options;
    const env = { ...place.env, ...options.environment, [ENV_NAME]: SECRETS.envToken };
    const tokenPath = tokensFileOf(place.platform, place.env);
    const reads: string[] = [];
    const credentials: PubCredentials = await readPubCredentials({
      env,
      platform: place.platform,
      readFile: (file) => {
        reads.push(file);
        return Promise.resolve(
          tokenPath.kind === 'path' && file === tokenPath.path ? tokensFile() : undefined,
        );
      },
      trusted,
    });
    const sent: Sent[] = [];
    const fetchClient = createFetchHttpClient('test-agent');
    // pub.dev is never really asked: its answers are made here, and recorded like any other.
    const http: HttpClient = (url, init) => {
      const authorization = init?.headers?.authorization;

      sent.push({ url, ...(authorization ? { authorization } : {}) });
      return url.startsWith('https://pub.dev/')
        ? Promise.resolve({ json: () => Promise.resolve({ versions: [] }), status: 404 })
        : fetchClient(url, init);
    };
    const repositories = new PubRepositories(http);

    repositories.useCredentials({ credentials, trusted });

    const defaultRoute = defaultRepositoryOf(env);
    const discovery = await discoverProjects(workspace(), { defaultRoute, trusted });
    const lookups = new Map<string, PackageLookup>();
    const audits = new Map<string, AuditResult>();
    const queries: OsvQuery[][] = [];
    const signal = new AbortController().signal;
    const common = { isCurrent: () => true, onProgress: () => undefined, signal };

    await checkPackages(
      {
        ...common,
        listing: (route, abort) => repositories.listing(route.url, route.name, abort),
        lookups,
      },
      planLookups(discovery, lookups),
    );
    await auditPackages(
      {
        ...common,
        advisory: () => Promise.reject(new Error('not asked')),
        audits,
        query: (batch) => {
          queries.push([...batch]);
          return Promise.resolve(batch.map(() => ({ ids: [] })));
        },
      },
      planAudits(discovery.projects, discovery, audits, trusted),
    );
    await checkRepositoryAdvisories(
      {
        ...common,
        advisories: (route, abort) => repositories.advisories(route.url, route.name, abort),
        audits,
      },
      planRepositoryAdvisories(discovery.projects, discovery, lookups, audits, trusted),
    );

    const packages = buildInstalledPackages(discovery.projects, lookups, {
      audits,
      declarations: discovery.declarations,
      hostedSources: discovery.hostedSources,
      trusted,
    });
    const sources = buildSources({
      accessProblem: (url) => repositories.accessProblem(url),
      credentials,
      defaultRoute,
      discovery,
      trusted,
    });
    const state: PackageManagerState = {
      defaultRepository: defaultRoute.summary,
      includePrerelease: false,
      lookupInProgress: false,
      packages,
      projects: discovery.projects,
      sources,
      status: 'ready',
      trusted,
      warnings: [
        ...discovery.warnings,
        ...(defaultRoute.kind === 'refused' ? [defaultRoute.reason] : []),
      ],
    };

    // The output channel, as the provider writes it: through the redaction of the user's tokens.
    const log: string[] = [];
    const shown: string[] = [];
    const appendLine = (text: string): void => {
      log.push(credentials.redact(text));
    };

    // An error whose text holds an address with a password, and, once a token can have been sent
    // and echoed back by the repository it went to, the tokens too.
    await receiveWebviewMessage(
      { id: 'private', requestId: 1, type: 'loadPackageDetails' },
      {
        handle: () =>
          Promise.reject(
            new Error(
              `failed: ${trusted ? `${SECRETS.fileToken} ${SECRETS.envToken} ` : ''}https://user:${SECRETS.hostedPassword}@corp.example/pub`,
            ),
          ),
        isValid: isWebviewToExtensionMessage,
        output: { appendLine },
        showError: (text) => shown.push(text),
      },
    );

    // pub's output during a change, from a real process that prints what a hostile repository and
    // a refused PUB_HOSTED_URL would make pub print, through the runner the provider uses. Nothing
    // is run in an untrusted workspace.
    const pub = redactingRunner(
      createPubRunner({
        workspaceFolders: () => [],
        environment: () => env,
        platform: process.platform,
      }),
      (text) => credentials.redact(text),
    );
    const change = !trusted
      ? { code: 0, output: '' }
      : await pub(
          {
            args: [
              '-e',
              `console.log(${JSON.stringify(`Authentication error: ${SECRETS.fileToken} ${SECRETS.envToken} Bearer ${SECRETS.fileToken}`)}); console.log('Invalid PUB_HOSTED_URL="' + (process.env.PUB_HOSTED_URL ?? '') + '"')`,
            ],
            command: process.execPath,
          },
          process.cwd(),
        );

    appendLine(change.output);

    for (const [name, lookup] of lookups) {
      appendLine(`${name}: ${lookup.status === 'found' ? 'found' : toErrorMessage(lookup)}`);
    }

    return {
      outputs: {
        errors: [...lookups.values()],
        log,
        messages: { state, type: 'state' },
        packages,
        pubOutput: change.output,
        credentialsAsJson: JSON.stringify(credentials),
        printedCredentials: inspect(credentials, { depth: 10, showHidden: true }),
        tokensAsJson: [...discovery.routes.values()]
          .flat()
          .map((route) => JSON.stringify(credentials.tokenFor(route.url) ?? null)),
        printedRepositories: inspect(repositories, { depth: 10, showHidden: true }),
        projects: discovery.projects,
        queries,
        requests: sent.map(({ url }) => url),
        shown,
        sources,
        webview: renderedWebview(state),
      },
      reads,
      sent,
    };
  }

  for (const trusted of [true, false]) {
    for (const [about, environment] of [
      ['no PUB_HOSTED_URL', {}],
      [
        'a PUB_HOSTED_URL with a password',
        { PUB_HOSTED_URL: `https://user:${SECRETS.pubHostedPassword}@mirror.example/pub` },
      ],
      [
        'a PUB_HOSTED_URL with no scheme',
        { PUB_HOSTED_URL: `mirror.example/${SECRETS.pubHostedPassword}` },
      ],
      ['a PUB_HOSTED_URL that is the token’s repository', { PUB_HOSTED_URL: 'REPOSITORY/pub' }],
    ] as const) {
      for (const place of trusted ? PLACES : PLACES.slice(0, 1)) {
        it(`leaks nothing ${trusted ? 'trusted' : 'untrusted'}, with ${about}, the token file on ${place.platform}${'XDG_CONFIG_HOME' in place.env ? ' (XDG)' : ''}`, async () => {
          const resolved = Object.fromEntries(
            Object.entries(environment).map(([key, value]) => [
              key,
              value.replace('REPOSITORY', repository.origin),
            ]),
          );
          const { outputs, reads, sent } = await run({ environment: resolved, place, trusted });

          assertNoLeak(LEAK, outputs, `${trusted ? 'trusted' : 'untrusted'}, ${about}`);
          assert.ok(
            elsewhere.requests.every((request) => request.authorization === undefined),
            'nothing reached another host with a token',
          );

          if (!trusted) {
            assert.deepEqual(reads, [], 'the token file is not opened untrusted');
            assert.ok(
              sent.every((request) => request.authorization === undefined),
              'no token is sent untrusted',
            );
            return;
          }

          assert.equal(elsewhere.requests.length, 0, 'no redirect was followed with a token');

          // The one place a token goes: its own repository's listing and advisories, exactly.
          const withToken = sent.filter((request) => request.authorization !== undefined);

          assert.ok(withToken.length > 0, 'a token was sent');

          for (const request of withToken) {
            const expected = request.url.startsWith(`${repository.origin}/pub/api/packages/`)
              ? `Bearer ${SECRETS.fileToken}`
              : request.url.startsWith(`${repository.origin}/env/api/packages/`)
                ? `Bearer ${SECRETS.envToken}`
                : // The user's own entry for pub.dev: its listings only, as pub would send it.
                  /^https:\/\/pub\.dev\/api\/packages\/[a-z0-9_]+(?:\/advisories)?$/u.test(
                      request.url,
                    )
                  ? `Bearer ${SECRETS.fileToken}`
                  : 'not to be sent';

            assert.equal(request.authorization, expected, request.url);
            assert.doesNotMatch(
              request.url,
              /\/pub\/x\//u,
              'never to an address under the entry’s',
            );
          }

          assert.ok(
            sent.every(
              (request) =>
                !/\/score$|package-name-completion-data/u.test(request.url) ||
                !request.authorization,
            ),
            'pub.dev’s score and names never carry a token',
          );
        });
      }
    }
  }

  it('catches a leak in every output it searches (the test’s own mutations)', async () => {
    const { outputs } = await run({ environment: {}, place: PLACES[0], trusted: true });

    for (const name of Object.keys(outputs)) {
      for (const secret of Object.values(SECRETS)) {
        for (const form of [
          secret,
          Buffer.from(secret).toString('base64'),
          encodeURIComponent(secret),
        ]) {
          const spoiled = { ...outputs, [name]: [outputs[name], `…${form}…`] };

          assert.throws(() => assertNoLeak(LEAK, spoiled), `${name} with ${form}`);
        }
      }
    }
  });
});

/** The state as the webview draws it, on Installed and on Sources, as one HTML text. */
function renderedWebview(state: PackageManagerState): string {
  const pages: string[] = [];

  for (const tab of ['installed', 'sources'] as const) {
    const dom = new JSDOM('<!doctype html><div id="app"></div>', { pretendToBeVisual: true });
    const globals = globalThis as Record<string, unknown>;

    globals.document = dom.window.document;
    globals.window = dom.window;
    globals.HTMLElement = dom.window.HTMLElement;

    const app = new PackageManagerApp(
      dom.window.document.getElementById('app') as HTMLElement,
      {
        getState: () => ({ projectFilter: '', query: '', tab }),
        post: () => undefined,
        setState: () => undefined,
      },
      { searchDelayMs: 0 },
    );

    app.handleMessage({ state, type: 'state' });
    pages.push(dom.window.document.body.innerHTML);
  }

  return pages.join('\n');
}
