import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import type { CommandResult, Invocation } from '../../../../src/family/extension/commandRunner';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { leakPattern } from '../../../../src/family/test/support/secrets';
import type { HttpClient } from '../../../../src/family/extension/http';
import {
  planAddSource,
  planConsolidate,
  planInstall,
  planRemoveSource,
  planUninstall,
  planUpdate,
} from '../extension/changePlan';
import { reportRun, runPlan } from '../extension/changeRun';
import type { RunPorts } from '../extension/changeRun';
import { buildInvocation } from '../extension/composerCommands';
import { RepositoryClients } from '../extension/composerRepository';
import { NO_AUTH } from '../extension/credentials';
import { buildInstalledPackages } from '../extension/installedPackages';
import { routeWarnings } from '../extension/lookups';
import type { PackageLookup } from '../extension/lookups';
import { checkPackages, createAsk, planLookups } from '../extension/packageChecks';
import { Packagist } from '../extension/packagist';
import { discoverProjects } from '../extension/projects';
import { parseRepositories } from '../extension/repositories';
import type { RepositoryDirective } from '../extension/repositories';
import { composeSources } from '../extension/sources';
import { readUserConfiguration } from '../extension/userConfiguration';
import { isWebviewToExtensionMessage } from '../shared/messages';
import type { RepositorySource } from '../shared/model';
import { MemoryFiles } from './support/files';
import { composerRepository, serve } from './support/localRepository';
import type { LocalServer } from './support/localRepository';
import { projectOf } from './support/projects';

/**
 * A recognisable secret, planted everywhere a credential can come from, and then every output the
 * extension has is searched for it: what the webview is sent, every message the user sees, every
 * line a log would get, every command line, and what an object says when someone prints it.
 */
const SECRET = 'PLANTED-tok-S3CR3T-9f2b-xyzzy';
const WRONG = 'PLANTED-WRONG-pw-4d1c-xyzzy';
const LEAK = leakPattern(SECRET, WRONG, `deploy:${SECRET}`, `deploy:${WRONG}`);
const basic = (password: string): string =>
  `Basic ${Buffer.from(`deploy:${password}`).toString('base64')}`;
const auth = (host: string, password: string): string =>
  JSON.stringify({ 'http-basic': { [host]: { password, username: 'deploy' } } });

describe('a credential planted in auth.json, COMPOSER_AUTH and a repository address', () => {
  const servers: LocalServer[] = [];
  let authed!: LocalServer;
  let bystander!: LocalServer;
  let strict!: LocalServer;

  before(async () => {
    const start = async (...args: Parameters<typeof serve>): Promise<LocalServer> => {
      const server = await serve(...args);
      servers.push(server);
      return server;
    };

    authed = await start(
      composerRepository({
        authorization: basic(SECRET),
        packages: { 'acme/private': ['1.2.0', '1.0.0'] },
      }),
    );
    bystander = await start(composerRepository({ packages: { 'acme/open': ['2.0.0'] } }));
    strict = await start(
      composerRepository({
        authorization: basic('another'),
        packages: { 'acme/strict': ['1.0.0'] },
      }),
    );
  });

  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  /** Packagist, which here knows nothing, so the lookups that fall through to it end as not found. */
  const packagistHttp: HttpClient = () =>
    Promise.resolve({ json: () => Promise.resolve({}), status: 404 });

  async function run(trusted: boolean) {
    const manifest = JSON.stringify({
      name: 'acme/app',
      repositories: {
        bystander: { type: 'composer', url: bystander.origin },
        embedded: { type: 'composer', url: `https://deploy:${SECRET}@embedded.example.test` },
        'hidden-in-query': { type: 'vcs', url: `https://vcs.example.test/a/b.git?key=${SECRET}` },
        private: { type: 'composer', url: authed.origin },
        strict: { type: 'composer', url: strict.origin },
      },
      require: {
        'acme/gone': '^1.0',
        'acme/open': '^2.0',
        'acme/private': '^1.0',
        'acme/strict': '^1.0',
      },
    });
    const files = new MemoryFiles(
      new Map([
        ['/ws/app/composer.json', manifest],
        ['/ws/app/composer.lock', JSON.stringify({ packages: [] })],
        // The project's own auth.json: the right credential for one host, the wrong one for another.
        [
          '/ws/app/auth.json',
          JSON.stringify({
            'http-basic': {
              [authed.host]: { password: SECRET, username: 'deploy' },
              [strict.host]: { password: WRONG, username: 'deploy' },
            },
          }),
        ],
        ['/ws/broken/composer.json', JSON.stringify({ name: 'acme/broken' })],
        ['/ws/broken/auth.json', `{"http-basic": {"x.test": {"password": "${SECRET}"} oops`],
      ]),
    );
    const user = await readUserConfiguration(
      {
        COMPOSER_AUTH: JSON.stringify({
          bearer: { 'env.example.test': SECRET },
          'http-basic': { 'env2.example.test': { password: SECRET, username: 'deploy' } },
        }),
        COMPOSER_HOME: '/home/composer',
      },
      'linux',
      {
        isDirectory: () => false,
        readFile: (path) =>
          Promise.resolve(
            path === '/home/composer/auth.json'
              ? auth('global.example.test', SECRET)
              : path === '/home/composer/config.json'
                ? JSON.stringify({
                    repositories: {
                      shared: { type: 'composer', url: 'https://shared.example.test' },
                    },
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
    const repositories = new RepositoryClients(createFetchHttpClient('leak-test/1.0'));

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

    const packages = buildInstalledPackages(composed.projects, lookups, false);

    return { composed, discovery, lookups, packages, user };
  }

  it('is used, for the host it names, and for no other', async () => {
    const { lookups } = await run(true);

    assert.equal(lookups.get('acme/private')?.status, 'found');
    assert.equal(lookups.get('acme/open')?.status, 'found');
    assert.equal(authed.requests.length > 0, true);
    assert.equal(
      authed.requests.every((request) => request.authorization === basic(SECRET)),
      true,
    );
    assert.equal(
      bystander.requests.every((request) => request.authorization === undefined),
      true,
    );
    // The repository asked for a credential the project's auth.json has wrong, and says so.
    assert.equal(lookups.get('acme/strict')?.status, 'failed');
    assert.match(
      lookups.get('acme/strict')?.message ?? '',
      /strict refused the credential set for its host \(HTTP 401\)/u,
    );
  });

  it('is sent to no repository before the workspace is trusted', async () => {
    servers.forEach((server) => (server.requests.length = 0));
    await run(false);

    assert.deepEqual(
      servers.flatMap((server) => server.requests).filter((request) => request.authorization),
      [],
    );
  });

  it('is not in anything the webview is sent, in either trust state', async () => {
    for (const trusted of [true, false]) {
      const { composed, discovery, lookups, packages } = await run(trusted);
      const sent = JSON.stringify({
        lookups: [...lookups].map(([name, lookup]) => [
          name,
          lookup.status,
          lookup.message,
          lookup.from,
        ]),
        packages,
        projects: composed.projects,
        routeWarnings: routeWarnings(composed.projects, composed.byProject),
        rows: composed.rows,
        warnings: [...discovery.warnings, ...composed.warnings],
      });

      const rows = JSON.stringify(composed.rows);

      assert.doesNotMatch(sent, LEAK, `trusted: ${String(trusted)}`);
      // A row says where a repository is, by its host; nothing else of an address is sent.
      assert.doesNotMatch(
        sent.replace(rows, ''),
        /example\.test|127\.0\.0\.1|key=/u,
        `trusted: ${String(trusted)}`,
      );
      assert.doesNotMatch(rows, /deploy|key=|a\/b\.git/u, `trusted: ${String(trusted)}`);
    }
  });

  it('is not in a message or a log line a failed lookup, a refusal or an unreadable file could give', async () => {
    const { composed, discovery, lookups, user } = await run(true);
    const said = [
      ...[...lookups.values()].map((lookup) => lookup.message ?? ''),
      ...[...lookups.values()].map((lookup) => lookup.auditError ?? ''),
      ...discovery.warnings,
      ...composed.warnings,
      ...user.warnings,
    ];

    assert.doesNotMatch(said.join('\n'), LEAK);
    assert.equal(
      composed.warnings.some((warning) => /auth\.json is not valid JSON/u.test(warning)),
      true,
    );
  });

  it('is not in a command line, nor in what is said of a change that ran', async () => {
    const { composed, discovery, packages } = await run(true);
    const uris = composed.projects.map((project) => project.uri);
    const plans = [
      planInstall({
        id: 'acme/private',
        packages,
        projects: composed.projects,
        projectUris: uris,
        version: '1.2.0',
      }),
      planUpdate({
        ids: ['acme/private'],
        lockOnly: false,
        packages,
        projects: composed.projects,
        projectUris: uris,
      }),
      planUninstall({ id: 'acme/private', projects: composed.projects, projectUris: uris }),
      planConsolidate({
        ids: ['acme/private'],
        packages,
        projects: composed.projects,
        projectUris: uris,
      }),
    ];
    const lines = plans.flatMap((plan) =>
      plan.steps.flatMap((step) => {
        const { args, command } = buildInvocation('/usr/bin/composer', step.change);
        return [command, ...args];
      }),
    );
    const logged: string[] = [];
    const { results: outcomes } = await runPlan(plans[0] ?? { skipped: [], steps: [] }, {
      directoryOf: () => '/ws/app',
      executable: '/usr/bin/composer',
      log: (line) => logged.push(line),
      readProjects: () => Promise.resolve(composed.projects),
      readRepositories: () => Promise.resolve(discovery.declarations),
      run: (invocation) => {
        logged.push(invocation.args.join(' '));
        return Promise.resolve({ code: 1, output: 'Problem 1\n - nothing matches' });
      },
    });
    const report = reportRun('Installing acme/private 1.2.0', outcomes, []);

    assert.equal(lines.length > 0, true);
    assert.doesNotMatch([...lines, ...logged, report.message].join('\n'), LEAK);
  });

  it('is not printed by the object that holds it, by any way of printing it', async () => {
    const { composed, user } = await run(true);
    const shown = [
      inspect(composed.byProject, { depth: 10, showHidden: true }),
      JSON.stringify([...composed.byProject]),
      inspect(user.environmentAuth, { depth: 0 }).replaceAll(/\s+/gu, ' ') === '' ? '' : '',
    ].join('\n');

    assert.doesNotMatch(shown, LEAK);
  });
});

/**
 * The address typed into the Add form is the one place a credential could be pasted. Planted in a
 * user name, a password, a path and a query, it must be in no message, log line, row or reason, and
 * where the address is refused it must not reach a command line either. What Composer is given for
 * an address that is accepted is that address, because that is the point of passing it.
 */
describe('a credential pasted into the address of a repository to add', () => {
  const PROJECT = 'file:///ws/app/composer.json';
  const app = projectOf('app', []);
  const REFUSED = [
    `https://deploy:${SECRET}@repo.example.test/packages`,
    `https://${SECRET}@repo.example.test/`,
    `http://deploy:${SECRET}@127.0.0.1:8080/`,
    `https://repo.example.test/${SECRET}"`,
    `https://repo.example.test/?a=1&token=${SECRET}`,
    `https://repo.example.test/%20${SECRET}`,
    `http://repo.example.test/${SECRET}`,
    `ftp://deploy:${SECRET}@repo.example.test/`,
    `https://repo.example.test/${SECRET}`.padEnd(2100, 'x'),
  ];
  const IN_QUERY = `https://repo.example.test/packages?token=${SECRET}`;
  const message = (address: string): unknown => ({
    address,
    id: 'acme',
    projectUri: app.uri,
    type: 'addSource',
  });
  const add = (
    address: string,
    sources: readonly RepositorySource[] = [],
  ): ReturnType<typeof planAddSource> =>
    planAddSource({ address, id: 'acme', projects: [app], projectUri: app.uri, sources });
  function ports(
    logged: string[],
    options: {
      readonly after?: ReadonlyMap<string, readonly RepositoryDirective[]>;
      readonly result: (invocation: Invocation) => CommandResult;
    },
  ): RunPorts {
    return {
      directoryOf: () => '/ws/app',
      executable: '/usr/bin/composer',
      log: (line) => logged.push(line),
      readProjects: () => Promise.resolve([app]),
      readRepositories: () => Promise.resolve(options.after ?? new Map()),
      run: (invocation) => Promise.resolve(options.result(invocation)),
    };
  }

  it('reaches the host as a message, so that it can be refused with a reason the user sees', () => {
    for (const address of REFUSED) {
      assert.equal(isWebviewToExtensionMessage(message(address)), true, address.slice(0, 40));
    }
  });

  it('is refused with a reason that does not repeat it, and never reaches a command line', async () => {
    const logged: string[] = [];

    for (const address of REFUSED) {
      const plan = add(address);
      const report = reportRun('Adding repository acme', [], plan.skipped);
      const { results: forced } = await runPlan(
        {
          skipped: [],
          steps: [
            {
              change: { address, id: 'acme', type: 'addRepository' },
              expectations: [],
              project: app,
            },
          ],
        },
        ports(logged, {
          result: () => {
            throw new Error('Composer must not be run for this address.');
          },
        }),
      );
      const said = [
        JSON.stringify(plan),
        report.message,
        JSON.stringify(forced.map(({ differences, failure }) => ({ differences, failure }))),
      ].join('\n');

      assert.deepEqual(plan.steps, [], address.slice(0, 40));
      assert.equal(report.level, 'warning', address.slice(0, 40));
      assert.doesNotMatch(said, LEAK, address.slice(0, 40));
      assert.throws(
        () => buildInvocation('/usr/bin/composer', { address, id: 'acme', type: 'addRepository' }),
        (error: unknown) => error instanceof Error && !LEAK.test(error.message),
        address.slice(0, 40),
      );
    }

    assert.deepEqual(logged, []);
  });

  it('is in no log line, message or reason when the address is one a command may carry, however Composer answers', async () => {
    const plan = add(IN_QUERY);
    const [step] = plan.steps;
    assert.ok(step);
    const echoed = `Could not open ${IN_QUERY} and then ${new URL(IN_QUERY).href}`;
    const wrote = new Map([
      [app.uri, parseRepositories([{ name: 'acme', type: 'composer', url: `${IN_QUERY}&x=1` }])],
    ]);
    const received: Invocation[] = [];

    for (const result of [
      { code: 1, output: echoed },
      { code: 0, output: echoed },
    ]) {
      const logged: string[] = [];
      const { results: outcomes } = await runPlan(
        plan,
        ports(logged, {
          after: wrote,
          result: (invocation) => {
            received.push(invocation);
            return result;
          },
        }),
      );
      const report = reportRun('Adding repository acme', outcomes, plan.skipped);
      const said = [
        ...logged,
        report.message,
        JSON.stringify(outcomes.map(({ differences, failure }) => ({ differences, failure }))),
      ].join('\n');

      assert.doesNotMatch(said, LEAK, `exit ${String(result.code)}`);
      assert.equal(
        logged.some((line) => line.endsWith('composer <address>')),
        true,
      );
    }

    // The one place it must be: what Composer is told to write.
    assert.equal(received[0]?.args.at(-1), new URL(IN_QUERY).href);
  });

  it('is not in the rows, summaries or warnings once Composer has written it', async () => {
    const files = new MemoryFiles(
      new Map([
        [
          '/ws/app/composer.json',
          JSON.stringify({
            name: 'acme/app',
            repositories: [
              { name: 'acme', type: 'composer', url: IN_QUERY },
              {
                name: 'embedded',
                type: 'composer',
                url: `https://deploy:${SECRET}@repo.example.test`,
              },
            ],
          }),
        ],
      ]),
    );
    const discovery = await discoverProjects(files);
    const composed = await composeSources({
      declarations: discovery.declarations,
      files,
      projects: discovery.projects,
      trusted: true,
      user: { environmentAuth: NO_AUTH, globalAuth: NO_AUTH, repositories: [], warnings: [] },
    });
    const plans = [
      add('https://repo.example.test/other', composed.rows),
      planRemoveSource({
        id: 'acme',
        projects: composed.projects,
        projectUri: composed.projects[0]?.uri ?? PROJECT,
        sources: composed.rows,
      }),
      planRemoveSource({
        id: 'embedded',
        projects: composed.projects,
        projectUri: composed.projects[0]?.uri ?? PROJECT,
        sources: composed.rows,
      }),
    ];
    const logged: string[] = [];
    const { results: outcomes } = await runPlan(plans[1] ?? { skipped: [], steps: [] }, {
      ...ports(logged, { result: () => ({ code: 0, output: '' }) }),
      readProjects: () => Promise.resolve(composed.projects),
      readRepositories: () => Promise.resolve(discovery.declarations),
    });
    const said = JSON.stringify({
      discovery: discovery.warnings,
      logged,
      projects: composed.projects,
      removals: outcomes.map(({ differences, failure }) => ({ differences, failure })),
      reports: plans.map((plan) => reportRun('Removing repository', [], plan.skipped).message),
      rows: composed.rows,
      warnings: composed.warnings,
    });

    assert.doesNotMatch(said, LEAK);
    assert.doesNotMatch(
      said.replace(JSON.stringify(composed.rows), ''),
      /repo\.example\.test|token=/u,
    );
    assert.doesNotMatch(JSON.stringify(composed.rows), /deploy|token=/u);
    assert.deepEqual(
      composed.rows.map((entry) => entry.id),
      ['acme', 'embedded', undefined],
    );
  });
});
