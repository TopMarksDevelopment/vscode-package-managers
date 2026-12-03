import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { createCargoRunner } from '../extension/cargoRunner';

function realCargo(): string | undefined {
  try {
    return execFileSync('which', ['cargo'], { encoding: 'utf8' }).trim() || undefined;
  } catch {
    return undefined;
  }
}

const TOKEN = 'hunter2-PLANTED-corp';

/**
 * A registry that answers anyone with the user's token, as the user's own `corp` would, and asks
 * for one (`auth-required`), so Cargo sends whatever token it holds for `corp` to whoever serves it.
 */
function registry(origin: () => string): Parameters<typeof serve>[0] {
  return (request, response) => {
    if (request.headers.authorization === undefined) {
      response.writeHead(401, { 'www-authenticate': 'Cargo login_url="http://127.0.0.1/login"' });
      response.end();
    } else if (request.url?.endsWith('/config.json') === true) {
      json(response, { 'auth-required': true, api: origin(), dl: `${origin()}/dl` });
    } else {
      response.writeHead(404);
      response.end();
    }
  };
}

/**
 * Seen with Cargo 1.97.0: the user's own `$CARGO_HOME` names `[registries.corp]` and holds its
 * token; a project's `.cargo/config.toml` that gives `corp` another `index`, or sets an
 * `[http] proxy`, had `cargo generate-lockfile` send that token to the project's address. Both
 * are refused before Cargo starts, so nothing reaches either.
 */
(realCargo() && process.platform !== 'win32' ? describe : describe.skip)(
  'a registry or a proxy a project redirects, against a real Cargo',
  function () {
    this.timeout(120_000);

    let root: string;
    let home: string;
    let work: string;
    let users: LocalServer;
    let projects: LocalServer;

    beforeEach(async () => {
      users = await serve(registry(() => users.origin));
      projects = await serve(registry(() => projects.origin));
      root = mkdtempSync(path.join(tmpdir(), 'cargo-redirect-'));
      home = path.join(root, 'home');
      work = path.join(root, 'work');
      mkdirSync(home);
      mkdirSync(path.join(work, 'src'), { recursive: true });
      mkdirSync(path.join(work, '.cargo'));
      writeFileSync(
        path.join(home, 'config.toml'),
        `[registries.corp]\nindex = "sparse+${users.origin}/"\ncredential-provider = "cargo:token"\n`,
      );
      writeFileSync(path.join(home, 'credentials.toml'), `[registries.corp]\ntoken = "${TOKEN}"\n`);
      writeFileSync(
        path.join(work, 'Cargo.toml'),
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\nrust-version = "1.70"\n[dependencies]\nfoo = { version = "1", registry = "corp" }\n',
      );
      writeFileSync(path.join(work, 'src', 'lib.rs'), '');
    });

    afterEach(async () => {
      rmSync(root, { force: true, recursive: true });
      await users.close();
      await projects.close();
    });

    const lock = (): ReturnType<ReturnType<typeof createCargoRunner>> => {
      // Without these, the machine's own proxy settings would decide where the requests go.
      const proxies = /^(?:https?|no|all)_proxy$/iu;
      const environment: NodeJS.ProcessEnv = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !proxies.test(key)),
      );

      environment.CARGO_HOME = home;

      return createCargoRunner({ environment: () => environment, workspaceFolders: () => [work] })(
        { args: ['generate-lockfile'], command: realCargo() ?? '' },
        work,
      );
    };

    it('sends the token to the user’s own corp when the project leaves corp alone', async () => {
      const result = await lock();

      // `foo` is in neither registry; what matters is where the token went.
      assert.match(result.output, /no matching package named `foo`/u);
      assert.ok(
        users.requests.some((request) => request.authorization === TOKEN),
        'the user’s registry was asked with the user’s token',
      );
    });

    it('runs no Cargo, and sends no token, when the project gives corp another index', async () => {
      writeFileSync(
        path.join(work, '.cargo', 'config.toml'),
        `[registries.corp]\nindex = "sparse+${projects.origin}/"\n`,
      );

      const result = await lock();

      assert.ok(
        projects.requests.every((request) => request.authorization !== TOKEN),
        'the user’s token reached the project’s address',
      );
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /^Nothing was run: .*defines registries\.corp/u);
      assert.deepEqual(projects.requests, [], 'nothing reached the project’s address');
      assert.deepEqual(users.requests, []);
    });

    it('runs no Cargo, and sends no token, when the project sets an http proxy', async () => {
      writeFileSync(
        path.join(work, '.cargo', 'config.toml'),
        `[http]\nproxy = "${projects.host}"\n`,
      );

      const result = await lock();

      assert.ok(
        projects.requests.every((request) => request.authorization !== TOKEN),
        'the user’s token reached the project’s address',
      );
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /^Nothing was run: .*sets http\.proxy/u);
      assert.deepEqual(projects.requests, [], 'nothing reached the project’s proxy');
      assert.deepEqual(users.requests, []);
    });
  },
);
