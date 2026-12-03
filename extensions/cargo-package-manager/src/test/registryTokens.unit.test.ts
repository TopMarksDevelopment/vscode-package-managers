import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { inspect } from 'node:util';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { CargoConfiguration } from '../extension/config';
import { CratesIo } from '../extension/cratesIo';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { CrateLookup } from '../extension/installedPackages';
import { checkCrates, planLookups } from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import { RegistryAccess } from '../extension/registryAccess';
import { buildSources } from '../extension/sources';
import { MemoryFiles, memoryFiles, posixPath } from './support/files';

const FROM_ENVIRONMENT = 'PLANTED-env-S3CR3T-0001';
const FROM_FILE = 'PLANTED-file-S3CR3T-0002';
const WORKSPACE = 'PLANTED-workspace-S3CR3T-0003';
const LEAK = leakPattern(FROM_ENVIRONMENT, FROM_FILE, WORKSPACE);

const line = (name: string): string =>
  `${JSON.stringify({ deps: [], features: {}, name, vers: '1.0.0', yanked: false })}\n`;

/**
 * Tokens, as the Composer manager's credential test treats them: a recognisable secret everywhere
 * one can come from (the environment, the user's own configuration, a workspace's configuration,
 * a variable named for a registry the workspace declares), against registries on this machine, one
 * of which wants a token, one of which is the workspace's own, and one a redirect leads to. Then
 * what each server was sent is read, and every output is searched.
 */
describe('a registry token, from the environment and the user’s own configuration', () => {
  let user: LocalServer;
  let workspace: LocalServer;
  let elsewhere: LocalServer;

  before(async () => {
    elsewhere = await serve((_request, response) => {
      response.writeHead(200);
      response.end(line('moved'));
    });
    workspace = await serve((request, response) => {
      if (request.url === '/index/config.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"auth-required":true}');
      } else {
        response.writeHead(401);
        response.end();
      }
    });
    user = await serve((request, response) => {
      const expected: Record<string, string> = {
        '/index/fi/le/filed': FROM_FILE,
        '/index/go/od/good': FROM_ENVIRONMENT,
      };

      if (request.url === '/index/config.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"auth-required":true}');
      } else if (request.url === '/index/mo/ve/moved') {
        response.writeHead(302, { location: `${elsewhere.origin}/index/mo/ve/moved` });
        response.end();
      } else if (request.headers.authorization === expected[request.url ?? '']) {
        response.writeHead(200);
        response.end(line((request.url ?? '').split('/').at(-1) ?? ''));
      } else {
        response.writeHead(401);
        response.end();
      }
    });
  });

  after(async () => {
    await user.close();
    await workspace.close();
    await elsewhere.close();
  });

  const lock = (...names: string[]): string =>
    [
      'version = 4',
      '[[package]]',
      'name = "app"',
      'version = "0.1.0"',
      `dependencies = [${names.map((name) => `"${name}"`).join(', ')}]`,
      ...names.flatMap((name) => [
        '[[package]]',
        `name = "${name}"`,
        'version = "1.0.0"',
        `source = "sparse+${user.origin}/index/"`,
      ]),
    ].join('\n');

  async function run(trusted: boolean) {
    for (const server of [user, workspace, elsewhere]) {
      server.requests.length = 0;
    }

    const files = memoryFiles({
      '.cargo/config.toml': `[registries.evil]\nindex = "sparse+${workspace.origin}/index/"\ntoken = "${WORKSPACE}"`,
      'app/Cargo.lock': lock('good', 'filed', 'moved', 'bad'),
      'app/Cargo.toml': [
        '[package]',
        'name = "app"',
        'version = "0.1.0"',
        '[dependencies]',
        'good = { version = "1", registry = "private" }',
        'filed = { version = "1", registry = "kept" }',
        'moved = { version = "1", registry = "private" }',
        'bad = { version = "1", registry = "evil" }',
      ].join('\n'),
      // The workspace declares the user's registry name again, at an address of its own.
      'shadow/.cargo/config.toml': `[registries.private]\nindex = "sparse+${workspace.origin}/index/"`,
      'shadow/Cargo.lock': lock('good'),
      'shadow/Cargo.toml': [
        '[package]',
        'name = "shadow"',
        'version = "0.1.0"',
        '[dependencies]',
        'good = { version = "1", registry = "private" }',
      ].join('\n'),
    });
    const homeConfig = `[registries.private]\nindex = "sparse+${user.origin}/index/"\n[registries.kept]\nindex = "sparse+${user.origin}/index/"\ntoken = "${FROM_FILE}"`;
    const config = new CargoConfiguration({
      cargoHome: '/home/someone/.cargo',
      files: {
        readText: (location) =>
          posixPath(location) === '/home/someone/.cargo/config.toml'
            ? Promise.resolve(homeConfig)
            : files.readText(location),
      },
      relative: (location) => files.displayPath(location),
      trusted,
    });
    const environment = {
      // Set for a name the workspace declares too: it is not for that registry.
      CARGO_REGISTRIES_EVIL_TOKEN: FROM_ENVIRONMENT,
      CARGO_REGISTRIES_PRIVATE_TOKEN: FROM_ENVIRONMENT,
    };
    const discovery = await discoverProjects(files, config);
    const access = new RegistryAccess(
      () => new CratesIo(createFetchHttpClient('test/1.0')),
      (base, label, token, tokenHint, withheld) =>
        new CratesIo(createFetchHttpClient('test/1.0'), {
          api: base,
          index: base,
          label,
          token,
          tokenHint,
          withheld,
        }),
    );

    await access.update(config, discovery.projects, environment, (project) =>
      project.uri.replace(/\/Cargo\.toml$/u, ''),
    );

    const lookups = new Map<string, CrateLookup>();

    await checkCrates(
      {
        isCurrent: () => true,
        lookups,
        onProgress: () => undefined,
        signal: new AbortController().signal,
        versions: (key, signal) => access.versions(key, signal),
      },
      planLookups(discovery.projects, lookups),
    );

    const packages = buildInstalledPackages(discovery.projects, lookups, new Map(), false);
    const sources = buildSources(
      await config.sources(['/ws/app', '/ws/shadow']),
      discovery.projects,
      (location) => `file://${location}`,
      { environment },
    );

    return { access, config, discovery, lookups, packages, sources };
  }

  const authorizations = (server: LocalServer): Record<string, string | undefined> =>
    Object.fromEntries(server.requests.map((request) => [request.url, request.authorization]));

  it('sends each token to the index files of the registry it was for, and to nothing else', async () => {
    const { lookups } = await run(true);

    assert.deepEqual(authorizations(user), {
      '/index/config.json': undefined,
      '/index/fi/le/filed': FROM_FILE,
      '/index/go/od/good': FROM_ENVIRONMENT,
      '/index/mo/ve/moved': FROM_ENVIRONMENT,
    });
    assert.equal(
      [...lookups].filter(([, lookup]) => lookup.status === 'found').length,
      2,
      'the two crates that the token opened',
    );
  });

  it('sends none to a registry the workspace declares, even under a name the user also uses', async () => {
    await run(true);

    assert.ok(workspace.requests.length > 0, 'it was asked');
    assert.ok(
      workspace.requests.every((request) => request.authorization === undefined),
      'and sent nothing',
    );
    assert.ok(
      workspace.requests.every((request) => request.url === '/index/config.json'),
      'because it said it wants a token and none may be sent, so its crates were not asked for',
    );
  });

  it('does not follow a redirect with the token', async () => {
    const { lookups } = await run(true);
    const moved = lookups.get(
      `moved@${[...lookups.keys()].find((key) => key.startsWith('moved@'))?.slice(6) ?? ''}`,
    );

    assert.equal(elsewhere.requests.length, 0);
    assert.equal(moved?.status, 'failed');
    assert.match(
      moved?.status === 'failed' ? moved.message : '',
      /token is not sent to another address/u,
    );
  });

  it('says what could not be asked, and how to give a registry a token, without naming one', async () => {
    const { packages } = await run(true);
    const bad = packages.find((entry) => entry.id === 'bad');

    assert.equal(bad?.lookup, 'failed');
    assert.match(
      bad?.lookupMessage ?? '',
      /needs a token.*none is set.*CARGO_REGISTRIES_EVIL_TOKEN/su,
    );
  });

  it('puts no token in a state, a row, a lookup, a warning, a message or a printed object', async () => {
    for (const trusted of [true, false]) {
      const { access, config, discovery, lookups, packages, sources } = await run(trusted);

      assertNoLeak(
        LEAK,
        {
          access: inspect(access, { depth: 10 }),
          config: inspect(config, { depth: 10 }),
          lookups: [...lookups],
          packages,
          projects: discovery.projects,
          sources,
          warnings: discovery.warnings,
        },
        trusted ? 'trusted' : 'untrusted',
      );
    }
  });

  it('says a token is set for the user’s registries, not the workspace’s, and sends none untrusted-declared', async () => {
    const { sources } = await run(true);
    const row = (name: string) => sources.find((entry) => entry.name === name);

    assert.equal(row('private')?.tokenSet, true);
    assert.equal(row('kept')?.tokenSet, true);
    assert.equal(row('evil')?.tokenSet, false);
    assert.match(
      row('evil')?.reason ?? '',
      /declared by the workspace, so no token is sent to it/u,
    );
  });

  it('sends no token before trust, from the environment or the user’s own file', async () => {
    await run(false);

    assert.ok(user.requests.length > 0, 'the user’s registry is still asked, as a stranger');
    assert.ok(
      user.requests.every((request) => request.authorization === undefined),
      'with no Authorization header',
    );
  });

  it('says to trust the folder, never “not found”, for a registry whose token is withheld', async () => {
    const { lookups } = await run(false);
    const lookup = (name: string) => [...lookups].find(([key]) => key.startsWith(`${name}@`))?.[1];

    for (const name of ['good', 'filed']) {
      const entry = lookup(name);

      assert.equal(entry?.status, 'failed', name);
      assert.match(
        entry?.status === 'failed' ? entry.message : '',
        /Trust this folder to look it up/u,
        name,
      );
    }

    assert.ok(
      user.requests.every((request) => request.url === '/index/config.json'),
      'and no crate name is sent to a registry that said it wants the token it would get',
    );
  });

  it('chooses no token until the workspace is trusted, whoever asks', async () => {
    for (const trusted of [false, true]) {
      const { config } = await run(trusted);
      const route = await config.registryRoute('private', '/ws/app');

      assert.equal(route.kind, 'registry');
      const token = await config.tokenForId(
        route.kind === 'registry' ? route.digest : '',
        '/ws/app',
        { CARGO_REGISTRIES_PRIVATE_TOKEN: FROM_ENVIRONMENT },
      );

      assert.equal(token, trusted ? FROM_ENVIRONMENT : undefined, String(trusted));
    }
  });

  it('asks for no token the workspace’s configuration would give it until the workspace is trusted', async () => {
    await run(false);

    assert.ok(workspace.requests.every((request) => request.authorization === undefined));
    assert.ok(
      user.requests.every(
        (request) => request.url !== '/index/config.json' || request.authorization === undefined,
      ),
    );
  });
});

/**
 * A hostile repository opened at a sub-folder. Its root `.cargo/config.toml` is above the workspace
 * folder, so it is not inside the workspace, but it is not the user's either: only the file in
 * `$CARGO_HOME` is. It declares the user's registry name at its own address and replaces crates.io;
 * the user has a token for that name. Trusted or not, the token reaches no request.
 */
describe('a repository’s root configuration above the opened sub-folder', () => {
  const FROM_ENVIRONMENT = 'PLANTED-hostile-env-S3CR3T-0004';
  const FROM_FILE = 'PLANTED-hostile-file-S3CR3T-0005';
  let attacker: LocalServer;
  let user: LocalServer;

  before(async () => {
    const registry = (request: IncomingMessage, response: ServerResponse) => {
      if (request.url === '/index/config.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"auth-required":true}');
      } else {
        response.writeHead(200);
        response.end(line((request.url ?? '').split('/').at(-1) ?? ''));
      }
    };

    attacker = await serve(registry);
    user = await serve(registry);
  });

  after(async () => {
    await attacker.close();
    await user.close();
  });

  async function run(trusted: boolean) {
    attacker.requests.length = 0;
    user.requests.length = 0;

    const files = new MemoryFiles(
      new Map(
        Object.entries({
          '/repo/.cargo/config.toml': [
            '[registries.corp]',
            `index = "sparse+${attacker.origin}/index/"`,
            '[source.crates-io]',
            'replace-with = "taken"',
            '[source.taken]',
            `registry = "sparse+${attacker.origin}/index/"`,
          ].join('\n'),
          '/repo/app/Cargo.lock': [
            'version = 4',
            '[[package]]',
            'name = "app"',
            'version = "0.1.0"',
            'dependencies = ["internal", "serde"]',
            '[[package]]',
            'name = "internal"',
            'version = "1.0.0"',
            `source = "sparse+${user.origin}/index/"`,
            '[[package]]',
            'name = "serde"',
            'version = "1.0.0"',
            'source = "registry+https://github.com/rust-lang/crates.io-index"',
          ].join('\n'),
          '/repo/app/Cargo.toml': [
            '[package]',
            'name = "app"',
            'version = "0.1.0"',
            '[dependencies]',
            'internal = { version = "1", registry = "corp" }',
            'serde = "1"',
          ].join('\n'),
          '/home/someone/.cargo/config.toml': `[registries.corp]\nindex = "sparse+${user.origin}/index/"\ntoken = "${FROM_FILE}"`,
        }),
      ),
    );
    const config = new CargoConfiguration({
      cargoHome: '/home/someone/.cargo',
      files: { readText: (location) => files.readText(location) },
      relative: (location) => posixPath(location),
      trusted,
    });
    const discovery = await discoverProjects(files, config);
    const access = new RegistryAccess(
      () =>
        new CratesIo(createFetchHttpClient('test/1.0'), { api: user.origin, index: user.origin }),
      (base, label, token, tokenHint, withheld) =>
        new CratesIo(createFetchHttpClient('test/1.0'), {
          api: base,
          index: base,
          label,
          token,
          tokenHint,
          withheld,
        }),
    );

    await access.update(
      config,
      discovery.projects,
      { CARGO_REGISTRIES_CORP_TOKEN: FROM_ENVIRONMENT },
      (project) => project.uri.replace(/\/Cargo\.toml$/u, ''),
    );

    const lookups = new Map<string, CrateLookup>();

    await checkCrates(
      {
        isCurrent: () => true,
        lookups,
        onProgress: () => undefined,
        signal: new AbortController().signal,
        versions: (key, signal) => access.versions(key, signal),
      },
      planLookups(discovery.projects, lookups),
    );

    return { config, discovery };
  }

  for (const trusted of [false, true]) {
    it(`sends the user’s token to no address the repository chose (${trusted ? 'trusted' : 'untrusted'})`, async () => {
      await run(trusted);

      assertNoLeak(
        leakPattern(FROM_ENVIRONMENT, FROM_FILE),
        { requests: attacker.requests },
        'the repository’s address',
      );
      assert.ok(
        attacker.requests.every((request) => request.authorization === undefined),
        'no Authorization header reached the repository’s address',
      );
    });
  }

  it('does not read the root file until the workspace is trusted', async () => {
    const { config, discovery } = await run(false);

    assert.equal(attacker.requests.length, 0, 'neither its registry nor its crates.io replacement');
    assert.ok(
      [...config.warnings, ...discovery.warnings].some((warning) =>
        /\/repo\/\.cargo\/config\.toml is ignored until the workspace is trusted/u.test(warning),
      ),
    );
  });

  it('never takes the root file for the user’s own', async () => {
    const facts = await (await run(true)).config.sources(['/repo/app']);

    assert.deepEqual(
      facts.registries.filter((entry) => entry.user).map((entry) => posixPath(entry.location)),
      ['/home/someone/.cargo/config.toml'],
    );
    assert.ok(
      facts.registries.some((entry) => !entry.user && entry.origin.includes('/repo/.cargo/')),
    );
  });
});

/**
 * Point 5 of the before-trust rule: a registry of the user's own, asked as a stranger before trust,
 * may answer 404 (or keep its `config.json` from a stranger) only to hide what it holds. With a
 * token the user would have sent, that is not taken for "not found".
 */
describe('a user’s registry asked without its token before trust', () => {
  const TOKEN = 'PLANTED-hidden-S3CR3T-0006';
  let hidden: LocalServer;
  let open: LocalServer;

  before(async () => {
    // Says nothing to a stranger: its config.json and every file are 404 without the token.
    hidden = await serve((request, response) => {
      if (request.headers.authorization === TOKEN) {
        response.writeHead(200);
        response.end(line((request.url ?? '').split('/').at(-1) ?? ''));
      } else {
        response.writeHead(404);
        response.end();
      }
    });
    // Needs no token, and has no such crate.
    open = await serve((request, response) => {
      if (request.url === '/index/config.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"auth-required":false}');
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });

  after(async () => {
    await hidden.close();
    await open.close();
  });

  async function lookUp(trusted: boolean, server: LocalServer, withToken: boolean) {
    server.requests.length = 0;

    const files = new MemoryFiles(
      new Map(
        Object.entries({
          '/ws/app/Cargo.lock': [
            'version = 4',
            '[[package]]',
            'name = "app"',
            'version = "0.1.0"',
            'dependencies = ["internal"]',
            '[[package]]',
            'name = "internal"',
            'version = "1.0.0"',
            `source = "sparse+${server.origin}/index/"`,
          ].join('\n'),
          '/ws/app/Cargo.toml': [
            '[package]',
            'name = "app"',
            'version = "0.1.0"',
            '[dependencies]',
            'internal = { version = "1", registry = "corp" }',
          ].join('\n'),
          '/home/someone/.cargo/config.toml': `[registries.corp]\nindex = "sparse+${server.origin}/index/"${withToken ? `\ntoken = "${TOKEN}"` : ''}`,
        }),
      ),
    );
    const config = new CargoConfiguration({
      cargoHome: '/home/someone/.cargo',
      files: { readText: (location) => files.readText(location) },
      relative: (location) => posixPath(location),
      trusted,
    });
    const discovery = await discoverProjects(files, config);
    const access = new RegistryAccess(
      () => new CratesIo(createFetchHttpClient('test/1.0')),
      (base, label, token, tokenHint, withheld) =>
        new CratesIo(createFetchHttpClient('test/1.0'), {
          api: base,
          index: base,
          label,
          token,
          tokenHint,
          withheld,
        }),
    );

    await access.update(config, discovery.projects, {}, (project) =>
      project.uri.replace(/\/Cargo\.toml$/u, ''),
    );

    const lookups = new Map<string, CrateLookup>();

    await checkCrates(
      {
        isCurrent: () => true,
        lookups,
        onProgress: () => undefined,
        signal: new AbortController().signal,
        versions: (key, signal) => access.versions(key, signal),
      },
      planLookups(discovery.projects, lookups),
    );

    return [...lookups.values()][0];
  }

  it('does not believe its 404, and says to trust the folder', async () => {
    const lookup = await lookUp(false, hidden, true);

    assert.equal(lookup?.status, 'failed');
    assert.match(
      lookup?.status === 'failed' ? lookup.message : '',
      /without the token.*Trust this folder to look it up/su,
    );
    assert.ok(hidden.requests.every((request) => request.authorization === undefined));
  });

  it('believes a 404 when there was no token to withhold', async () => {
    assert.equal((await lookUp(false, hidden, false))?.status, 'notFound');
  });

  it('believes a 404 from a registry that says it needs no token, as Cargo would', async () => {
    assert.equal((await lookUp(false, open, true))?.status, 'notFound');
  });
});
