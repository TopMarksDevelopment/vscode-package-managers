import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import { receiveWebviewMessage } from '../../../../src/family/extension/webviewMessage';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { IndexLookups } from '../extension/indexes';
import type { PackageLookup } from '../extension/installedPackages';
import { buildInstalledPackages } from '../extension/installedPackages';
import { Osv } from '../extension/osv';
import { CREDENTIAL_SETTINGS, readCredentialSettings } from '../extension/ownSettings';
import { auditPackages, checkPackages, planAudits, planLookups } from '../extension/packageChecks';
import { describePackage } from '../extension/packageDetails';
import { discoverProjects } from '../extension/projects';
import { PyPi } from '../extension/pypi';
import { readUserConfiguration } from '../extension/userConfig';
import { isWebviewToExtensionMessage } from '../shared/messages';
import { MemoryFiles } from './support/files';

/**
 * A recognisable secret, planted in every place an address or a credential can be written: an index
 * address with a user name, a password and a token in its path and query, in the environment, in the
 * user's own `pip.conf` and `uv.toml`, and in each file of a workspace that can name one (a
 * `pyproject.toml`'s indexes, sources and direct references, a requirements file's options, both
 * locks, a `uv.toml`), and in text that is not TOML, whose error a reader would quote. Then every
 * package is looked up as the view looks it up, and every output is searched. A credential may go
 * to one place only: an index the user's own configuration declares, in a trusted workspace. Every
 * request the lookups make is recorded, and the test says which hosts got one.
 */
const SECRET = 'PLANTED-tok-S3CR3T-9d2f-plugh';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`);
const address = (host: string): string =>
  `https://deploy:${SECRET}@${host}/${SECRET}/simple/?token=${SECRET}`;
/** The same without the query, which is an address an index can be asked at. */
const askable = (host: string): string => `https://deploy:${SECRET}@${host}/simple/`;

const FILES: Readonly<Record<string, string>> = {
  '/ws/uvapp/pyproject.toml': [
    '[project]',
    'name = "uvapp"',
    'dependencies = [',
    '  "alpha>=1",',
    '  "pinned-thing>=1",',
    `  "direct @ ${address('files.example.test')}",`,
    `  "marked>=1 ; extra == '${SECRET.slice(0, 0)}x'",`,
    ']',
    '[tool.uv.sources]',
    'pinned-thing = { index = "corp" }',
    `marked = { index = "${address('named.example.test')}" }`,
    `alpha = { git = "${address('git.example.test')}" }`,
    '[[tool.uv.index]]',
    'name = "corp"',
    `url = "${address('corp.example.test')}"`,
  ].join('\n'),
  '/ws/uvapp/uv.lock': [
    'version = 1',
    '[[package]]',
    'name = "uvapp"',
    'version = "0.1.0"',
    'source = { virtual = "." }',
    'dependencies = [{ name = "pinned-thing" }, { name = "marked" }]',
    '[[package]]',
    'name = "pinned-thing"',
    'version = "1.0"',
    `source = { registry = "${address('corp.example.test')}" }`,
    '[[package]]',
    'name = "marked"',
    'version = "1.0"',
    `source = { registry = "${SECRET} is not an address" }`,
  ].join('\n'),
  '/ws/uvapp/uv.toml': `[[index]]\nurl = "${address('toml.example.test')}"\n`,
  '/ws/poetryapp/pyproject.toml': [
    '[project]',
    'name = "poetryapp"',
    'dependencies = ["beta (>=1)"]',
    '[tool.poetry]',
    '[[tool.poetry.source]]',
    'name = "corp"',
    `url = "${address('corp.example.test')}"`,
    '[tool.poetry.dependencies]',
    `gamma = { url = "${address('files.example.test')}" }`,
    `delta = { version = "^1", source = "${address('named.example.test')}" }`,
  ].join('\n'),
  '/ws/poetryapp/poetry.lock': [
    '[[package]]',
    'name = "beta"',
    'version = "1.0"',
    '[package.source]',
    'type = "legacy"',
    `url = "${address('corp.example.test')}"`,
    `reference = "${SECRET}"`,
    '[metadata]',
    'lock-version = "2.1"',
  ].join('\n'),
  '/ws/pipapp/requirements.txt': [
    `--index-url ${address('corp.example.test')}`,
    `--extra-index-url ${address('extra.example.test')}`,
    `--find-links /home/${SECRET}/wheels`,
    `--trusted-host ${SECRET}.example.test`,
    `-r ../${SECRET}/other.txt`,
    `-e git+${address('git.example.test')}#egg=thing`,
    `epsilon @ ${address('files.example.test')}`,
    'zeta==1.0',
    `eta==1.0 --hash=sha256:${SECRET}`,
  ].join('\n'),
  // Indexes that can be asked, each with a user name and password in its address to be dropped.
  '/ws/wsuv/pyproject.toml': [
    '[project]',
    'name = "wsuv"',
    'dependencies = ["theta>=1", "iota>=1"]',
    '[tool.uv.sources]',
    'iota = { index = "mine" }',
    '[[tool.uv.index]]',
    'name = "mine"',
    `url = "${askable('ws-uv.example.test')}"`,
  ].join('\n'),
  '/ws/wspoetry/pyproject.toml': [
    '[project]',
    'name = "wspoetry"',
    'dependencies = ["kappa (>=1)"]',
    '[tool.poetry]',
    '[[tool.poetry.source]]',
    'name = "mine"',
    `url = "${askable('ws-poetry.example.test')}"`,
  ].join('\n'),
  '/ws/wspip/requirements.txt': `--index-url ${askable('ws-pip.example.test')}\nlambda==1.0\n`,
  // A uv project with no index of its own, which the user's own uv configuration routes.
  '/ws/plainuv/pyproject.toml':
    '[project]\nname = "plainuv"\ndependencies = ["mu>=1"]\n[tool.uv]\n',
  // Free of indexes of its own, so its package is one PyPI may be asked about.
  '/ws/plain/requirements.txt': 'sample-project==1.3.0\n',
  // Not TOML, with the secret in the text an error would quote.
  '/ws/broken/pyproject.toml': `[project]\nname = "broken"\nurl = ${address('index.example.test')}\n`,
};

const USER_FILES: Readonly<Record<string, string>> = {
  '/home/someone/.config/pip/pip.conf': `[global]\nindex-url = ${askable('pip.example.test')}\nextra-index-url = ${askable('pip-extra.example.test')}\n`,
  '/home/someone/.config/uv/uv.toml': `[[index]]\nname = "mine"\nurl = "${askable('uv.example.test')}"\ndefault = true\n`,
};

const ENVIRONMENT = {
  PIP_EXTRA_INDEX_URL: askable('pip-env-extra.example.test'),
  PIP_INDEX_URL: askable('pip-env.example.test'),
  // Named, with its credential in the variables uv reads for that name.
  UV_DEFAULT_INDEX: 'mine=https://uv-env.example.test/simple/',
  UV_INDEX: `other=${askable('uv-env-other.example.test')}`,
  UV_INDEX_MINE_PASSWORD: SECRET,
  UV_INDEX_MINE_USERNAME: 'deploy',
  // No index of the user's has this name; a workspace file's `corp` must not receive it.
  UV_INDEX_CORP_PASSWORD: SECRET,
  UV_INDEX_CORP_USERNAME: 'deploy',
};

/** The hosts the user's own configuration declares, which alone may be sent the credential. */
const OWN_HOSTS = {
  environment: [
    'pip-env-extra.example.test',
    'pip-env.example.test',
    'uv-env-other.example.test',
    'uv-env.example.test',
  ],
  files: ['pip-extra.example.test', 'pip.example.test', 'uv.example.test'],
  neither: [],
} as const;
const BASIC = `Basic ${Buffer.from(`deploy:${SECRET}`).toString('base64')}`;

describe('a credential planted in the workspace’s files and the user’s own configuration', () => {
  let server: LocalServer;

  before(async () => {
    server = await serve((request, response) => {
      if (request.url === '/simple/sample-project/') {
        json(response, {
          files: [
            { filename: 'sample_project-1.3.0-py3-none-any.whl', yanked: 'withdrawn' },
            { filename: 'sample_project-1.4.0-py3-none-any.whl' },
          ],
        });
      } else if (request.url === '/pypi/sample-project/json') {
        json(response, {
          info: {
            home_page: address('home.example.test'),
            project_urls: { Source: address('code.example.test') },
            summary: 'A sample',
          },
        });
      } else {
        response.writeHead(500).end(`a body that repeats ${address('echo.example.test')}`);
      }
    });
  });

  after(async () => {
    await server.close();
  });

  for (const where of ['files', 'environment', 'neither'] as const) {
    for (const trusted of [true, false]) {
      it(`reaches no state, warning, log, request or printed object (user configuration: ${where}; trusted: ${String(trusted)})`, async () => {
        const files = new MemoryFiles(new Map(Object.entries(FILES)));
        const user = await readUserConfiguration({
          env: where === 'environment' ? ENVIRONMENT : {},
          home: '/home/someone',
          platform: 'linux',
          readFile: (fsPath) => Promise.resolve(where === 'files' ? USER_FILES[fsPath] : undefined),
        });
        const discovery = await discoverProjects(files, { trusted, user });
        const pypi = new PyPi(createFetchHttpClient('top-marks-python-package-manager/test'), {
          json: `${server.origin}/pypi`,
          simple: `${server.origin}/simple/`,
        });
        const lookups = new Map<string, PackageLookup>();
        const logged: string[] = [];
        const errors: string[] = [];
        const before = server.requests.length;
        // Every index but PyPI is one of the planted hosts: each request is recorded and answered
        // with an error whose body repeats a planted address.
        const sent: { authorization: string | undefined; host: string; url: string }[] = [];
        const recording: HttpClient = (url, options) => {
          sent.push({
            authorization: options?.headers?.authorization,
            host: new URL(url).host,
            url,
          });

          // One index fails with a body that repeats a planted address; the rest have no such
          // package, so every index of a route is reached.
          return Promise.resolve({
            json: () => Promise.reject(new Error(address('json.example.test'))),
            status: new URL(url).host.startsWith('ws-poetry') ? 500 : 404,
            text: () => Promise.resolve(address('echo.example.test')),
          });
        };
        const asker = new IndexLookups(recording, pypi);

        // What the view does for every package it may ask about, and what it says of one that fails.
        await checkPackages(
          {
            isCurrent: () => true,
            lookups,
            onProgress: () => undefined,
            signal: new AbortController().signal,
            versions: (key, signal) => asker.versions(discovery.indexes, key, signal),
          },
          planLookups(discovery.projects, lookups),
        );

        for (const lookup of lookups.values()) {
          if (lookup.status === 'failed') {
            errors.push(lookup.message);
          }
        }

        const packages = buildInstalledPackages(discovery.projects, lookups);
        const sample = lookups.get('sample-project');
        const details = describePackage(
          'sample-project',
          'sample-project',
          sample?.status === 'found' ? sample.versions : [],
          await pypi.info('sample-project').catch(() => undefined),
        );

        // A message the host refuses is logged; its text must be masked on the way.
        await receiveWebviewMessage(
          { type: 'openFile', uri: address('message.example.test') },
          {
            handle: () =>
              Promise.reject(new Error(`could not open ${address('thrown.example.test')}`)),
            isValid: isWebviewToExtensionMessage,
            output: { appendLine: (line: string) => logged.push(line) },
            showError: (text: string) => errors.push(text),
          },
        );

        const requests = server.requests.slice(before);
        const sources = discovery.indexes.sources(discovery.projects);
        const own: readonly string[] = OWN_HOSTS[where];

        assertNoLeak(
          LEAK,
          {
            details,
            errors,
            logged,
            packages,
            printedIndexes: inspect(discovery.indexes, { depth: 10, showHidden: true }),
            serialisedIndexes: JSON.stringify(discovery.indexes),
            sources,
            printedDiscovery: inspect(discovery, { depth: 10 }),
            printedPackages: inspect(packages, { depth: 10 }),
            projects: discovery.projects,
            requests,
            warnings: discovery.warnings,
          },
          `${where}, trusted ${String(trusted)}`,
        );
        // PyPI is never sent a credential, whoever is asked beside it.
        assert.ok(requests.every((request) => request.authorization === undefined));
        assert.ok(discovery.projects.length >= 8);

        // The credential goes to the user's own indexes, in a trusted workspace, and nowhere else;
        // what a workspace file wrote into an address goes nowhere at all.
        for (const request of sent) {
          const mine = own.includes(request.host);

          assert.equal(
            request.authorization,
            trusted && mine ? BASIC : undefined,
            `${request.host}, trusted ${String(trusted)}`,
          );

          if (!mine) {
            assertNoLeak(LEAK, { url: request.url }, request.host);
          }
        }

        const askedHosts = [...new Set(sent.map((request) => request.host))].sort();

        assert.deepEqual(
          askedHosts,
          [
            // Untrusted, the user's extra uv index is asked without its credential, so its "no such
            // package" is no answer and the index after it is never asked for the name.
            ...own.filter((host) => trusted || host !== 'uv-env.example.test'),
            ...(trusted
              ? ['ws-pip.example.test', 'ws-poetry.example.test', 'ws-uv.example.test']
              : []),
          ].sort(),
          'only the indexes that can be asked are, and a workspace’s only when trusted',
        );
        assert.deepEqual(
          sources
            .filter((row) => row.credentialSet)
            .map((row) => row.place)
            .sort(),
          trusted ? [...own].sort() : [],
        );
      });
    }
  }

  // The settings that widen where a credential goes: each planted where the setting reads it, and
  // then only the hosts the user listed may be sent it, for the indexes a workspace file declares.
  const OWN_FILES: Readonly<Record<string, string>> = {
    '/home/someone/.config/pypoetry/auth.toml': `[http-basic.mine]\nusername = "deploy"\npassword = "${SECRET}"\n[http-basic.corp]\nusername = "deploy"\npassword = "${SECRET}"\n`,
    '/home/someone/.netrc': [
      'ws-uv.example.test',
      'ws-pip.example.test',
      'ws-poetry.example.test',
      'corp.example.test',
      'pypi.org',
      '127.0.0.1',
    ]
      .map((host) => `machine ${host} login deploy password ${SECRET}`)
      .concat(`default login deploy password ${SECRET}`)
      .join('\n'),
  };
  const NAMED_ENVIRONMENT = {
    POETRY_HTTP_BASIC_CORP_PASSWORD: SECRET,
    POETRY_HTTP_BASIC_CORP_USERNAME: 'deploy',
    UV_INDEX_CORP_PASSWORD: SECRET,
    UV_INDEX_CORP_USERNAME: 'deploy',
    UV_INDEX_MINE_PASSWORD: SECRET,
    UV_INDEX_MINE_USERNAME: 'deploy',
  };

  for (const listed of [
    [],
    ['ws-poetry.example.test'],
    ['ws-uv.example.test', 'ws-pip.example.test'],
    // Not hosts, so they trust nothing: a wildcard, an address, and a host that only ends alike.
    ['*.example.test', 'https://ws-uv.example.test/simple/', 'uv.example.test', 'example.test'],
  ]) {
    for (const trusted of [true, false]) {
      it(`goes only to the hosts the user listed, from .netrc, auth.toml and the variables (listed: ${listed.join(' ') || 'none'}; trusted: ${String(trusted)})`, async () => {
        const settings = readCredentialSettings((key) => ({
          globalValue: key === CREDENTIAL_SETTINGS.trustedHosts ? listed : true,
          // A workspace that lists every planted host for itself, to no effect.
          workspaceValue: ['ws-uv.example.test', 'ws-pip.example.test', 'ws-poetry.example.test'],
        }));
        const user = await readUserConfiguration({
          env: NAMED_ENVIRONMENT,
          home: '/home/someone',
          optional: {
            keyring: settings.keyring,
            namedCredentials: settings.trustedHosts.size > 0,
            netrc: settings.netrc,
          },
          platform: 'linux',
          readFile: (fsPath) => Promise.resolve(OWN_FILES[fsPath]),
        });
        const discovery = await discoverProjects(new MemoryFiles(new Map(Object.entries(FILES))), {
          trusted,
          trustedHosts: settings.trustedHosts,
          user,
        });
        const pypi = new PyPi(createFetchHttpClient('top-marks-python-package-manager/test'), {
          json: `${server.origin}/pypi`,
          simple: `${server.origin}/simple/`,
        });
        const before = server.requests.length;
        const sent: { authorization: string | undefined; host: string; url: string }[] = [];
        const recording: HttpClient = (url, options) => {
          sent.push({
            authorization: options?.headers?.authorization,
            host: new URL(url).host,
            url,
          });

          return Promise.resolve({
            json: () => Promise.reject(new Error(address('json.example.test'))),
            status: 404,
            text: () => Promise.resolve(address('echo.example.test')),
          });
        };
        const asker = new IndexLookups(recording, pypi);
        const lookups = new Map<string, PackageLookup>();

        await checkPackages(
          {
            isCurrent: () => true,
            lookups,
            onProgress: () => undefined,
            signal: new AbortController().signal,
            versions: (key, signal) => asker.versions(discovery.indexes, key, signal),
          },
          planLookups(discovery.projects, lookups),
        );

        const packages = buildInstalledPackages(discovery.projects, lookups);
        const sources = discovery.indexes.sources(discovery.projects);
        const context = `listed ${listed.join(' ')}, trusted ${String(trusted)}`;

        assertNoLeak(
          LEAK,
          {
            errors: [...lookups.values()].flatMap((lookup) =>
              lookup.status === 'failed' ? [lookup.message] : [],
            ),
            packages,
            printedDiscovery: inspect(discovery, { depth: 10, showHidden: true }),
            printedUser: inspect(user, { depth: 10, showHidden: true }),
            projects: discovery.projects,
            serialisedIndexes: JSON.stringify(discovery.indexes),
            serialisedUser: JSON.stringify(user),
            sources,
            warnings: discovery.warnings,
          },
          context,
        );
        // PyPI is never sent a credential, though the .netrc has an entry for its host and for
        // the host that stands in for it here.
        assert.ok(server.requests.slice(before).length > 0);
        assert.ok(
          server.requests.slice(before).every((request) => request.authorization === undefined),
        );

        const mine: readonly string[] = listed.filter((host) => host.startsWith('ws-'));

        for (const request of sent) {
          assert.equal(
            request.authorization,
            trusted && mine.includes(request.host) ? BASIC : undefined,
            `${request.host}: ${context}`,
          );
          assertNoLeak(LEAK, { url: request.url }, request.host);
        }

        // Each listed host was in fact asked, with the credential, when the workspace is trusted;
        // untrusted, nothing a workspace file declares is asked at all.
        assert.deepEqual(
          [...new Set(sent.filter((request) => request.authorization).map((r) => r.host))].sort(),
          trusted ? [...mine].filter((host) => !host.startsWith('https')).sort() : [],
          context,
        );
        assert.deepEqual(
          sources
            .filter((row) => row.credentialSet)
            .map((row) => row.place)
            .sort(),
          trusted ? [...mine].sort() : [],
          context,
        );

        if (!trusted) {
          assert.deepEqual(sent, [], context);
        }
      });
    }
  }

  it('sends OSV only the names PyPI may be asked for, only in a trusted workspace, and no credential', async () => {
    const questions: unknown[] = [];
    const osvServer = await serve((request, response) => {
      const chunks: Buffer[] = [];

      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        questions.push(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
        json(response, { results: [{}] });
      });
    });

    try {
      for (const trusted of [true, false]) {
        const files = new MemoryFiles(new Map(Object.entries(FILES)));
        const user = await readUserConfiguration({
          env: {},
          home: '/home/someone',
          platform: 'linux',
          readFile: () => Promise.resolve(undefined),
        });
        const { projects } = await discoverProjects(files, { trusted, user });
        const osv = new Osv(createFetchHttpClient('top-marks-python-package-manager/test'), {
          base: osvServer.origin,
        });
        const audits = new Map<string, AuditResult>();

        // The view asks OSV only when the workspace is trusted.
        if (trusted) {
          await auditPackages(
            {
              advisory: (id, signal) => osv.advisory(id, signal),
              audits,
              isCurrent: () => true,
              onProgress: () => undefined,
              query: (batch, signal) => osv.query(batch, signal),
              signal: new AbortController().signal,
            },
            planAudits(projects, audits),
          );
        }

        const packages = buildInstalledPackages(projects, new Map(), { audits, trusted });

        assertNoLeak(
          LEAK,
          { audits: [...audits], packages, questions },
          `trusted ${String(trusted)}`,
        );
      }

      assert.deepEqual(questions, [
        { queries: [{ package: { ecosystem: 'PyPI', name: 'sample-project' }, version: '1.3.0' }] },
      ]);
      assert.ok(osvServer.requests.every((request) => request.authorization === undefined));
    } finally {
      await osvServer.close();
    }
  });

  it('names to PyPI only what a project’s own tool would ask PyPI for', async () => {
    const toPyPi = async (
      env: Readonly<Record<string, string>>,
      trusted: boolean,
    ): Promise<string[]> => {
      const files = new MemoryFiles(new Map(Object.entries(FILES)));
      const user = await readUserConfiguration({
        env,
        home: '/home/someone',
        platform: 'linux',
        readFile: () => Promise.resolve(undefined),
      });
      const { projects } = await discoverProjects(files, { trusted, user });

      // A lookup key is the package, then the indexes it is asked of when they are not PyPI alone.
      return planLookups(projects, new Map()).filter((key) =>
        (key.split('@')[1] ?? 'pypi').split(/[>,]/u).includes('pypi'),
      );
    };

    // Trusted: uv falls back to PyPI after the project's own index, as uv does; a package pinned to
    // an index, one Poetry asks its own source for, and one pip is given another index for, do not.
    assert.deepEqual(await toPyPi({}, true), ['mu', 'sample-project', 'theta@i5>pypi']);
    // Untrusted: nothing a workspace file routes is asked of anyone.
    assert.deepEqual(await toPyPi({}, false), ['mu', 'sample-project']);
    // The user's own default index stands in for PyPI, for the tools that read it.
    assert.deepEqual(await toPyPi(ENVIRONMENT, true), []);
    assert.deepEqual(await toPyPi(ENVIRONMENT, false), []);
  });
});
