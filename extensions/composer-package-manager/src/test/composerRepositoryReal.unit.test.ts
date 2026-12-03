import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { ComposerLocator } from '../extension/composerExecutable';
import { RepositoryClients } from '../extension/composerRepository';
import { createComposerRunner } from '../extension/composerRunner';
import type { PackageLookup } from '../extension/lookups';
import { checkPackages, createAsk, planLookups } from '../extension/packageChecks';
import { Packagist } from '../extension/packagist';
import { discoverProjects } from '../extension/projects';
import { composeSources } from '../extension/sources';
import { composerHome, readUserConfiguration } from '../extension/userConfiguration';
import { vscodeUserFiles } from '../extension/userFiles';
import { filesFromDisk } from './support/files';
import { composerRepository, serve } from './support/localRepository';
import type { LocalServer } from './support/localRepository';
import { skipWithoutComposer } from './support/requireComposer';
import { assertComposerSaid, composerSaid } from './support/composerSaid';
import { composerEnvironment } from './support/composerEnvironment';

const QUIET = ['--no-interaction', '--no-ansi', '--no-progress'];
const PASSWORD = 'real-composer-pw-8e3a';
const WRONG = 'real-composer-wrong-1c9d';

/**
 * A real Composer and the manager, each asked the same question of a private repository served on
 * this machine with basic auth: where do the credentials come from, and in which order? Nothing
 * here needs the network, and the tests skip when Composer 2 is not installed. Composer's home and
 * cache are scratch folders, so the developer's own configuration is neither read nor changed.
 */
describe('a private repository, against a real Composer', function () {
  this.timeout(120_000);

  let executable = '';
  let root = '';
  let server!: LocalServer;
  let environment: NodeJS.ProcessEnv = {};
  let template = '';
  let copies = 0;

  const runner = (extra: NodeJS.ProcessEnv = {}): ReturnType<typeof createComposerRunner> =>
    createComposerRunner({
      environment: () => ({ ...environment, ...extra }),
      workspaceFolders: () => [],
    });

  const basicAuth = (password: string): string =>
    JSON.stringify({ 'http-basic': { [server.host]: { password, username: 'deploy' } } });

  /** A project whose only repository is the private one; Composer has no other way to find the package. */
  function writeProject(directory: string): void {
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      path.join(directory, 'composer.json'),
      JSON.stringify({
        config: { 'secure-http': false },
        name: 'acme/app',
        repositories: [{ type: 'composer', url: server.origin }, { 'packagist.org': false }],
        require: { 'acme/private': '^1.0' },
      }),
    );
  }

  before(async function () {
    root = mkdtempSync(path.join(tmpdir(), 'top marks private composer '));
    environment = composerEnvironment(root);

    const status = await new ComposerLocator({
      workspaceFolders: () => [],
      configuredPath: () => undefined,
      environment: () => environment,
      probe: (found) =>
        runner()({ args: ['--version', '--no-ansi', '--no-interaction'], command: found }, root),
    }).status();

    if (!status.available) {
      skipWithoutComposer(this);
    }

    executable = status.available ? status.executable : '';
    server = await serve(
      composerRepository({
        authorization: `Basic ${Buffer.from(`deploy:${PASSWORD}`).toString('base64')}`,
        packages: { 'acme/private': ['1.2.0', '1.0.0'] },
      }),
    );
    template = path.join(root, 'template');
    writeProject(path.join(template, 'ws', 'app'));
  });

  after(async () => {
    await server?.close();
    rmSync(root, { force: true, recursive: true });
  });

  function copyOfTemplate(): { app: string; ws: string } {
    copies += 1;
    const base = path.join(root, `copy-${copies}`);
    cpSync(template, base, { recursive: true });
    return { app: path.join(base, 'ws', 'app'), ws: path.join(base, 'ws') };
  }

  /** What the manager makes of the same project, with the user's files and environment given. */
  async function lookUp(ws: string, env: NodeJS.ProcessEnv): Promise<PackageLookup | undefined> {
    const files = filesFromDisk(ws);
    const discovery = await discoverProjects(files);
    const composed = await composeSources({
      declarations: discovery.declarations,
      files,
      projects: discovery.projects,
      trusted: true,
      user: await readUserConfiguration(env, process.platform, vscodeUserFiles),
    });
    const lookups = new Map<string, PackageLookup>();
    const packagist = new Packagist(() =>
      Promise.resolve({ json: () => Promise.resolve({}), status: 404 }),
    );
    const repositories = new RepositoryClients(createFetchHttpClient('real-composer-test/1.0'));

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

    return lookups.get('acme/private');
  }

  /** Locks without installing, which is all that needs the repository's metadata. */
  const resolve = (
    app: string,
    extra: NodeJS.ProcessEnv = {},
  ): Promise<{ code: number; output: string }> =>
    runner(extra)({ args: ['update', '--no-install', ...QUIET], command: executable }, app);

  const lockedHighest = (app: string): string | undefined =>
    (
      JSON.parse(readFileSync(path.join(app, 'composer.lock'), 'utf8')) as {
        packages: { name: string; version: string }[];
      }
    ).packages.find((entry) => entry.name === 'acme/private')?.version;

  it('is found with the project’s auth.json, and is the release Composer locks', async () => {
    const { app, ws } = copyOfTemplate();
    writeFileSync(path.join(app, 'auth.json'), basicAuth(PASSWORD));

    const lookup = await lookUp(ws, environment);
    const composer = await resolve(app);

    assert.equal(lookup?.status, 'found');
    assert.equal(lookup?.releases[0]?.version, '1.2.0');
    assert.equal(composer.code, 0, composerSaid(composer.output));
    assert.equal(lockedHighest(app), '1.2.0');
  });

  it('agrees with Composer that the project’s auth.json beats the global one', async () => {
    const { app, ws } = copyOfTemplate();
    const home = path.join(root, `home-${copies}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, 'auth.json'), basicAuth(WRONG));
    writeFileSync(path.join(app, 'auth.json'), basicAuth(PASSWORD));
    const env = { ...environment, COMPOSER_HOME: home };

    const lookup = await lookUp(ws, env);
    const composer = await resolve(app, { COMPOSER_HOME: home });

    assert.equal(lookup?.status, 'found');
    assert.equal(composer.code, 0, composerSaid(composer.output));
  });

  it('agrees with Composer that COMPOSER_AUTH beats the project’s auth.json, and that a wrong one is refused', async () => {
    const { app, ws } = copyOfTemplate();
    writeFileSync(path.join(app, 'auth.json'), basicAuth(PASSWORD));
    const env = { ...environment, COMPOSER_AUTH: basicAuth(WRONG) };

    const lookup = await lookUp(ws, env);
    const composer = await resolve(app, { COMPOSER_AUTH: basicAuth(WRONG) });

    assert.equal(lookup?.status, 'failed');
    assert.match(lookup?.message ?? '', /refused the credential set for its host \(HTTP 401\)/u);
    assert.notEqual(composer.code, 0);
    assertComposerSaid(composer.output, /401/u);
    assert.doesNotMatch(`${lookup?.message ?? ''}`, new RegExp(`${WRONG}|${PASSWORD}`, 'u'));
  });

  it('says the repository needs a credential when none is set, and is not reported as missing', async () => {
    const { ws } = copyOfTemplate();

    const lookup = await lookUp(ws, environment);

    assert.equal(lookup?.status, 'failed');
    assert.match(lookup?.message ?? '', /needs a credential and none is set/u);
  });

  describe('where Composer keeps its home', () => {
    const homeOf = async (extra: NodeJS.ProcessEnv): Promise<string> => {
      const result = await runner(extra)(
        {
          args: ['config', '--global', 'home', '--no-interaction', '--no-ansi'],
          command: executable,
        },
        root,
      );

      assert.equal(result.code, 0, composerSaid(result.output));
      // The path is the last line, but Composer 2.7 on PHP 8.4 and later prints deprecation notices
      // of its own code around it, and the runner gives standard output and error as one text.
      return (
        result.output
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(
            (line) => line !== '' && !/^(?:PHP\s+)?(?:Deprecated|Deprecation Notice):/iu.test(line),
          )
          .at(-1) ?? ''
      );
    };
    const normal = (value: string | undefined): string | undefined => value?.replaceAll('\\', '/');

    it('is COMPOSER_HOME when that is set', async () => {
      const home = path.join(root, 'elsewhere');
      mkdirSync(home, { recursive: true });

      assert.equal(
        normal(composerHome({ ...environment, COMPOSER_HOME: home }, process.platform, existsSync)),
        normal(await homeOf({ COMPOSER_HOME: home })),
      );
    });

    it('is where the system keeps it when COMPOSER_HOME is not set', async () => {
      const env = { ...environment };
      delete env.COMPOSER_HOME;
      const asked = await homeOf({ COMPOSER_HOME: '' });

      assert.equal(normal(composerHome(env, process.platform, existsSync)), normal(asked));
    });
  });
});
