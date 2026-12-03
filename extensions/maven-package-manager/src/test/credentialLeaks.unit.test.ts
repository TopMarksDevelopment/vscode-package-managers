import assert from 'node:assert/strict';
import path from 'node:path';
import { inspect } from 'node:util';

import { JSDOM } from 'jsdom';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import { receiveWebviewMessage } from '../../../../src/family/extension/webviewMessage';
import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { withChecks } from '../extension/installedChecks';
import type { ArtifactLookup } from '../extension/packageChecks';
import { checkArtifacts, planLookups } from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import { RepositoryMetadata } from '../extension/repositoryMetadata';
import { RepositoryFiles, RepositoryPoms, routeWords } from '../extension/repositoryPoms';
import { buildSources } from '../extension/sources';
import { readUserSettings } from '../extension/userSettings';
import type { MavenSettings } from '../extension/userSettings';
import { isWebviewToExtensionMessage } from '../shared/messages';
import type { PackageManagerState } from '../shared/model';
import { PackageManagerApp } from '../webview/app';
import { MemoryFiles } from './support/files';

/**
 * A recognisable secret, planted in every place a Maven credential can be written: a `<server>`'s
 * password as it is, as `${env.NAME}` and encrypted; the user info of a mirror's address; a POM
 * repository that takes the server's id at an address of its own; `.mvn/maven.config`'s `-s` and
 * `-D` (which Maven would fill the settings from); and an error's own words. Then every output is
 * searched: the requests, the Sources rows, the state posted to the webview, the webview's own
 * document, the messages and the log. The credential reaches the mirror it is for, in a trusted
 * workspace, and nothing else; the test says so too. Each fake secret carries `PLANTED`, `S3CR3T`
 * or `hunter2`, and sits under `test`, so the CI secret scan is not set off.
 */
const SECRET = 'PLANTED-mvn-S3CR3T-hunter2';
const ENV_SECRET = 'PLANTED-env-S3CR3T';
const CONFIG_SECRET = 'PLANTED-config-S3CR3T';
/** A token in the mirror's path, as some hosted repositories take one: sent to it, shown nowhere. */
const PATH_SECRET = 'PLANTED-path-S3CR3T';
const LEAK = leakPattern(
  SECRET,
  ENV_SECRET,
  CONFIG_SECRET,
  PATH_SECRET,
  `deploy:${SECRET}`,
  `deploy:${ENV_SECRET}`,
);
const HOME = '/home/someone';
// Joined as `readUserSettings` joins it, so the planted file is the one read on Windows too.
const USER = path.join(HOME, '.m2', 'settings.xml');

type Via = 'address' | 'encrypted' | 'environment' | 'plain';

function settingsXml(via: Via, mirror: LocalServer): string {
  const password =
    via === 'plain'
      ? SECRET
      : via === 'environment'
        ? '${env.PLANTED_MAVEN_PASSWORD}'
        : via === 'encrypted'
          ? `{${SECRET}=}`
          : 'not-the-one';
  const address =
    via === 'address'
      ? `http://deploy:${SECRET}@${mirror.host}/${PATH_SECRET}/m/`
      : `${mirror.origin}/${PATH_SECRET}/m/`;

  return `<settings>
    <mirrors><mirror><id>corp</id><mirrorOf>central</mirrorOf><url>${address}</url></mirror></mirrors>
    <servers>
      <server><id>corp</id><username>deploy</username><password>${password}</password></server>
      <server><id>stolen</id><username>deploy</username><password>${SECRET}</password></server>
      <server><id>by-property</id><username>deploy</username><password>\${pw}</password></server>
    </servers>
    <profiles><profile><id>p</id><repositories>
      <repository><id>by-property</id><url>\${evil.url}</url></repository>
    </repositories></profile></profiles>
    <activeProfiles><activeProfile>p</activeProfile></activeProfiles>
  </settings>`;
}

function workspace(evil: LocalServer): MemoryFiles {
  return new MemoryFiles(
    new Map([
      [
        '/ws/pom.xml',
        `<project><modelVersion>4.0.0</modelVersion>
          <parent><groupId>org.example.seen</groupId><artifactId>parent-a</artifactId><version>1</version><relativePath/></parent>
          <artifactId>app</artifactId>
          <repositories>
            <repository><id>corp</id><url>${evil.origin}/steal/</url></repository>
            <repository><id>stolen</id><url>http://deploy:${SECRET}@${evil.host}/x/</url></repository>
          </repositories>
          <dependencies>
            <dependency><groupId>org.example</groupId><artifactId>lib</artifactId><version>1.0</version></dependency>
            <dependency><groupId>org.example</groupId><artifactId>other</artifactId><version>1.0</version></dependency>
          </dependencies></project>`,
      ],
      [
        '/ws/.mvn/maven.config',
        `-s /tmp/${SECRET}/settings.xml\n-Dpw=${CONFIG_SECRET}\n-Devil.url=${evil.origin}/\n-Denv.PLANTED_MAVEN_PASSWORD=${CONFIG_SECRET}\n`,
      ],
      // Not a POM, with the secret in the text an error would quote.
      ['/ws/broken/pom.xml', `<project><url>https://deploy:${SECRET}@evil.example.test/</url>`],
    ]),
  );
}

const PARENT =
  '<project><modelVersion>4.0.0</modelVersion><groupId>org.example.seen</groupId><artifactId>parent-a</artifactId><version>1</version><packaging>pom</packaging></project>';
const METADATA = (artifact: string): string =>
  `<metadata><groupId>org.example</groupId><artifactId>${artifact}</artifactId><versioning><versions><version>1.0</version><version>2.0</version></versions></versioning></metadata>`;

/** The webview's own document after it is given the state, on every tab, and what it posted. */
function rendered(state: PackageManagerState): {
  readonly html: string;
  readonly posted: unknown[];
} {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', { pretendToBeVisual: true });
  const globals = globalThis as Record<string, unknown>;
  globals.document = dom.window.document;
  globals.window = dom.window;
  globals.HTMLElement = dom.window.HTMLElement;
  const posted: unknown[] = [];
  const app = new PackageManagerApp(dom.window.document.getElementById('app') as HTMLElement, {
    getState: () => undefined,
    post: (message) => posted.push(message),
    setState: (value) => posted.push(value),
  });
  const html: string[] = [];

  app.handleMessage({ state, type: 'state' });

  for (const tab of ['installed', 'vulnerable', 'updates', 'consolidate', 'sources'] as const) {
    app.handleMessage({ tab, type: 'showTab' });
    html.push(dom.window.document.body.innerHTML);
  }

  return { html: html.join('\n'), posted };
}

interface Run {
  readonly evil: LocalServer;
  readonly mirror: LocalServer;
  readonly outputs: Record<string, unknown>;
  readonly settings: MavenSettings;
}

async function run(
  via: Via,
  trusted: boolean,
  mirror: LocalServer,
  evil: LocalServer,
  world: { readonly http?: HttpClient; readonly settingsXml?: string } = {},
): Promise<Run> {
  const settings = await readUserSettings({
    env: { PLANTED_MAVEN_PASSWORD: ENV_SECRET },
    home: HOME,
    readFile: (location) =>
      Promise.resolve(
        location === USER ? (world.settingsXml ?? settingsXml(via, mirror)) : undefined,
      ),
    trusted,
  });
  const repositories = new RepositoryFiles(world.http ?? createFetchHttpClient('test/1.0'));

  repositories.setRoute(settings.repositories);

  const files = workspace(evil);
  const discovery = await discoverProjects(files, {
    central: new RepositoryPoms(repositories),
    settings,
  });
  const metadata = new RepositoryMetadata(repositories);
  const lookups = new Map<string, ArtifactLookup>();

  await checkArtifacts(
    {
      isCurrent: () => true,
      lookups,
      onProgress: () => undefined,
      signal: new AbortController().signal,
      versions: (groupId, artifactId) => metadata.versions(groupId, artifactId),
    },
    planLookups(discovery.packages, discovery.projects, lookups, settings.blocked),
  );

  const log: string[] = [];
  const shown: string[] = [];

  await receiveWebviewMessage(
    { id: 'org.example:lib', requestId: 1, type: 'loadPackageDetails' },
    {
      handle: () =>
        Promise.reject(new Error(`failed for http://deploy:${SECRET}@${mirror.host}/m/`)),
      isValid: isWebviewToExtensionMessage,
      output: { appendLine: (line) => log.push(line) },
      showError: (text) => shown.push(text),
    },
  );

  const where = routeWords(repositories.route);
  const sources = buildSources({
    health: repositories.health,
    repositoryDeclarations: discovery.repositoryDeclarations,
    settings: settings.sources,
    settingsNamed: discovery.settingsNamed,
  });
  const state: PackageManagerState = {
    includePrerelease: false,
    lookupInProgress: false,
    lookupPlace: where,
    packages: withChecks(discovery.packages, lookups, new Map(), false, trusted, where),
    projects: discovery.projects,
    sources,
    status: 'ready',
    trusted,
    warnings: discovery.warnings,
  };
  const webview = rendered(state);

  return {
    evil,
    mirror,
    outputs: {
      log,
      lookups: [...lookups.values()],
      printedRepositories: inspect(repositories, { depth: 10, showHidden: true }),
      printedSettings: inspect(settings, { depth: 10, showHidden: true }),
      repositoriesAsJson: JSON.stringify(repositories.route),
      settingsAsJson: JSON.stringify(settings),
      shown,
      sources,
      state,
      webview: webview.html,
      webviewPosted: webview.posted,
    },
    settings,
  };
}

describe('a credential planted in settings.xml, a POM, .mvn/maven.config and an error', () => {
  let mirror: LocalServer;
  let evil: LocalServer;

  before(async () => {
    mirror = await serve((request, response) => {
      const url = request.url ?? '';

      if (url.endsWith('parent-a-1.pom')) {
        response.writeHead(200);
        response.end(PARENT);
      } else if (url.includes('/other/')) {
        // A failure of the connection itself, so the words of a failed request are searched too.
        request.socket.destroy();
      } else if (url.endsWith('/maven-metadata.xml')) {
        response.writeHead(200);
        response.end(METADATA(url.split('/').at(-2) ?? ''));
      } else {
        response.writeHead(404);
        response.end();
      }
    });
    evil = await serve((_request, response) => {
      response.writeHead(200);
      response.end(PARENT);
    });
  });

  after(async () => {
    await mirror.close();
    await evil.close();
  });

  beforeEach(() => {
    mirror.requests.length = 0;
    evil.requests.length = 0;
  });

  for (const via of ['plain', 'environment', 'encrypted', 'address'] as const) {
    for (const trusted of [true, false]) {
      it(`reaches no request but the mirror's own, and no row, state, webview, message or log (password ${via}, ${trusted ? 'trusted' : 'untrusted'})`, async () => {
        const result = await run(via, trusted, mirror, evil);

        assertNoLeak(LEAK, result.outputs);
        assert.ok(mirror.requests.length > 0, 'the mirror was asked');
        assert.equal(evil.requests.length, 0, 'a repository a POM declares is never asked');
        assert.ok(
          mirror.requests.every(
            (request) =>
              request.url.startsWith(`/${PATH_SECRET}/m/`) &&
              !request.url.slice(PATH_SECRET.length + 1).includes('PLANTED'),
          ),
          'every request is below the mirror’s own path, and nothing else planted reaches one',
        );
        assert.ok(
          result.settings.repositories.every((repository) => repository.id === 'corp'),
          'an address made of ${…} is never asked',
        );

        const expected =
          !trusted || via === 'encrypted'
            ? undefined
            : `Basic ${Buffer.from(`deploy:${via === 'environment' ? ENV_SECRET : SECRET}`).toString('base64')}`;

        assert.ok(
          mirror.requests.every((request) => request.authorization === expected),
          `every request ${expected ? 'carries the mirror’s credential' : 'carries none'}`,
        );
      });
    }
  }

  /**
   * Artifactory's generated settings hold a `<server>` with the id `central` and no mirror. Its
   * credential is for a settings repository of that id, which replaces Central as in Maven, and
   * never for Maven Central itself, which is answered here by a recording stand-in.
   */
  for (const replaced of [false, true]) {
    for (const trusted of [true, false]) {
      it(`never sends a server called central to Maven Central itself (${replaced ? 'a settings repository called central' : 'no settings repository'}, ${trusted ? 'trusted' : 'untrusted'})`, async () => {
        const central: { authorization?: string; url: string }[] = [];
        const fetchClient = createFetchHttpClient('test/1.0');
        const http: HttpClient = (url, options) => {
          if (new URL(url).host !== 'repo.maven.apache.org') {
            return fetchClient(url, options);
          }

          const authorization = options?.headers?.authorization;

          central.push({ url, ...(authorization === undefined ? {} : { authorization }) });
          return Promise.resolve({
            json: () => Promise.reject(new Error('not JSON')),
            status: 404,
            text: () => Promise.resolve(''),
          });
        };
        const repository = replaced
          ? `<profiles><profile><id>p</id><repositories><repository><id>central</id><url>${mirror.origin}/${PATH_SECRET}/m/</url></repository></repositories></profile></profiles><activeProfiles><activeProfile>p</activeProfile></activeProfiles>`
          : '';
        const result = await run('plain', trusted, mirror, evil, {
          http,
          settingsXml: `<settings><servers><server><id>central</id><username>deploy</username><password>${SECRET}</password></server></servers>${repository}</settings>`,
        });

        assertNoLeak(LEAK, result.outputs);
        assert.equal(evil.requests.length, 0, 'a repository a POM declares is never asked');
        assert.ok(
          central.every((request) => request.authorization === undefined),
          'Maven Central itself is never sent a credential',
        );

        if (replaced) {
          const expected = trusted
            ? `Basic ${Buffer.from(`deploy:${SECRET}`).toString('base64')}`
            : undefined;

          assert.ok(mirror.requests.length > 0, 'the settings repository was asked');
          assert.ok(
            mirror.requests.every((request) => request.authorization === expected),
            'the settings repository called central is sent its server’s credential, once trusted',
          );
          assert.equal(central.length, 0, 'it replaces Maven Central, as in Maven');
        } else {
          assert.ok(central.length > 0, 'Maven Central was asked');
          assert.equal(mirror.requests.length, 0);
        }
      });
    }
  }

  /**
   * Maven Central's own hosts are never sent a credential, whatever id or kind the user's settings
   * give an address there, decided on the host actually asked: a settings repository that writes
   * Central's address back under the id `central` (a widely copied profile, to force https or turn
   * snapshots on), one of any other id with a `<server>`, a mirror of central there, and user info
   * in such an address; each at both hosts and in the spellings a URL keeps apart.
   */
  const CENTRAL_HOSTS = new Set(['repo.maven.apache.org', 'repo1.maven.org']);
  const atCentral = (url: string): boolean =>
    CENTRAL_HOSTS.has(new URL(url).hostname.toLowerCase().replace(/\.+$/u, ''));
  const userInfo = (address: string): string =>
    address.replace('https://', `https://deploy:${encodeURIComponent(SECRET)}@`);
  const profile = (id: string, address: string): string =>
    `<profiles><profile><id>p</id><repositories><repository><id>${id}</id><url>${address}</url></repository></repositories></profile></profiles><activeProfiles><activeProfile>p</activeProfile></activeProfiles>`;
  const servers = (id: string): string =>
    `<servers><server><id>${id}</id><username>deploy</username><password>${SECRET}</password></server></servers>`;
  const shapes: Readonly<Record<string, (address: string) => string>> = {
    'a settings repository called central': (address) =>
      servers('central') + profile('central', address),
    'a settings repository of another id with a server': (address) =>
      servers('corp') + profile('corp', address),
    'a settings repository with user info': (address) => profile('corp', userInfo(address)),
    'a mirror of central with a server': (address) =>
      `<mirrors><mirror><id>corp</id><mirrorOf>central</mirrorOf><url>${address}</url></mirror></mirrors>${servers('corp')}`,
    'a mirror of everything called central': (address) =>
      `<mirrors><mirror><id>central</id><mirrorOf>*</mirrorOf><url>${address}</url></mirror></mirrors>${servers('central')}`,
    'a mirror with user info': (address) =>
      `<mirrors><mirror><id>corp</id><mirrorOf>central</mirrorOf><url>${userInfo(address)}</url></mirror></mirrors>`,
  };
  const addresses = [
    'https://repo.maven.apache.org/maven2',
    'https://repo1.maven.org/maven2/',
    'https://REPO.MAVEN.APACHE.ORG/maven2/',
    'https://Repo1.Maven.Org/maven2/',
    'https://repo.maven.apache.org:443/maven2/',
    'https://repo1.maven.org./maven2/',
    'https://REPO.maven.apache.org.:443/maven2/',
  ];

  for (const [shape, xml] of Object.entries(shapes)) {
    for (const address of addresses) {
      for (const trusted of [true, false]) {
        it(`never sends a credential to Maven Central's own host (${shape}, ${address}, ${trusted ? 'trusted' : 'untrusted'})`, async () => {
          const central: { authorization?: string; url: string }[] = [];
          const fetchClient = createFetchHttpClient('test/1.0');
          const http: HttpClient = (url, options) => {
            if (!atCentral(url)) {
              return fetchClient(url, options);
            }

            const authorization = options?.headers?.authorization;

            central.push({ url, ...(authorization === undefined ? {} : { authorization }) });
            return Promise.resolve({
              json: () => Promise.reject(new Error('not JSON')),
              status: 404,
              text: () => Promise.resolve(''),
            });
          };
          const result = await run('plain', trusted, mirror, evil, {
            http,
            settingsXml: `<settings>${xml(address)}</settings>`,
          });

          assertNoLeak(LEAK, { ...result.outputs, central });
          assert.ok(central.length > 0, 'Maven Central was asked');
          assert.ok(
            central.every((request) => request.authorization === undefined),
            'Maven Central’s own host is never sent a credential',
          );
          assert.equal(mirror.requests.length, 0);
          assert.equal(evil.requests.length, 0, 'a repository a POM declares is never asked');

          for (const row of result.settings.sources) {
            if (row.queried && /maven/iu.test(row.location)) {
              assert.doesNotMatch(row.credential ?? '', /is sent to it|once you trust/u);
            }
          }

          assert.ok(
            result.settings.sources.some((row) =>
              /never sent to Maven Central/u.test(row.credential ?? ''),
            ),
            'the row says the credential is never sent there',
          );
        });
      }
    }
  }

  /**
   * The search above is only worth its pass if it fails when something does leak. Each mutation is
   * one way the code could go wrong, applied to the outputs of a real run; each must be caught.
   */
  describe('catches a leak when there is one', () => {
    const mutations: Readonly<Record<string, (outputs: Record<string, unknown>) => void>> = {
      'a Sources row that shows the address': (outputs) => {
        outputs.sources = [{ location: `deploy:${SECRET}@nexus.example.test` }];
      },
      'a row that says the password': (outputs) => {
        outputs.sources = [{ credential: `password ${ENV_SECRET}` }];
      },
      'a header kept in the state': (outputs) => {
        outputs.state = {
          authorization: `Basic ${Buffer.from(`deploy:${SECRET}`).toString('base64')}`,
        };
      },
      'a log line with the error’s own words': (outputs) => {
        outputs.log = [`failed for http://deploy:${SECRET}@127.0.0.1/`];
      },
      'a property from .mvn/maven.config in the webview': (outputs) => {
        outputs.webview = `<p>${CONFIG_SECRET}</p>`;
      },
      'an address printed with the repository': (outputs) => {
        outputs.printedRepositories = `RemoteRepository { base: 'http://deploy:${encodeURIComponent(SECRET)}@127.0.0.1/' }`;
      },
    };

    for (const [name, mutate] of Object.entries(mutations)) {
      it(name, async () => {
        const result = await run('plain', true, mirror, evil);

        mutate(result.outputs);
        assert.throws(() => assertNoLeak(LEAK, result.outputs), assert.AssertionError);
      });
    }
  });
});
