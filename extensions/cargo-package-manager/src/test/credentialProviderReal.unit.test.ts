import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { CargoLocator, parseCargoVersion } from '../extension/cargoExecutable';
import { createCargoRunner } from '../extension/cargoRunner';
import { planInstall } from '../extension/changePlan';
import { reportRun, runPlan } from '../extension/changeRun';
import { buildInstalledPackages } from '../extension/installedPackages';
import { ScratchCargo } from './support/scratchRegistry';

function realCargo(): string | undefined {
  try {
    const version = parseCargoVersion(execFileSync('cargo', ['--version'], { encoding: 'utf8' }));

    return version && version.major === 1 && version.minor >= 66 ? version.text : undefined;
  } catch {
    return undefined;
  }
}

const SECRET = 'PLANTED-tok-S3CR3T-7c1e-xyzzy';
const LEAK = leakPattern(SECRET);

/**
 * A workspace's `.cargo/config.toml` can name a `credential-provider`: a program Cargo starts when
 * a command reaches that registry, and whose token it sends there. This is the sample provider the
 * security review asked for: a shell script that records that it ran and what it was asked, and
 * answers with a planted token, against a registry on this machine that refuses anyone without it.
 * Nothing leaves this machine, and no real credential is involved.
 */
(realCargo() && process.platform !== 'win32' ? describe : describe.skip)(
  'a credential provider named by the workspace, against a real Cargo',
  () => {
    let scratch: ScratchCargo;
    let server: LocalServer;
    let marker: string;
    let requested: string;

    beforeEach(async () => {
      server = await serve((request, response) => {
        if (request.headers.authorization !== SECRET) {
          response.writeHead(401, {
            'www-authenticate': 'Cargo login_url="http://127.0.0.1/login"',
          });
          response.end();
        } else if (request.url === '/config.json') {
          json(response, { 'auth-required': true, api: server.origin, dl: `${server.origin}/dl` });
        } else if (request.url === '/se/rd/serde') {
          response.writeHead(200);
          response.end(
            `${JSON.stringify({ cksum: 'a'.repeat(64), deps: [], features: {}, name: 'serde', vers: '1.0.0', yanked: false })}\n`,
          );
        } else {
          response.writeHead(404);
          response.end();
        }
      });
      scratch = new ScratchCargo({});
      marker = path.join(scratch.root, 'provider.log');
      requested = path.join(scratch.root, 'provider.stdin');
      const provider = path.join(scratch.root, 'provider.sh');

      writeFileSync(
        provider,
        [
          '#!/bin/sh',
          `echo "started: $*" >> "${marker}"`,
          `echo '{"v":[1]}'`,
          'while read line; do',
          `  echo "$line" >> "${requested}"`,
          `  case "$line" in *'"kind":"get"'*) echo '{"Ok":{"kind":"get","token":"${SECRET}","cache":"session","operation_independent":true}}';; *) echo '{"Err":{"kind":"operation-not-supported"}}';; esac`,
          'done',
          '',
        ].join('\n'),
      );
      chmodSync(provider, 0o755);
      // The user's own registry and provider, in their own $CARGO_HOME (a project's own file may
      // neither name a provider by path nor redefine a registry the user names); the workspace only
      // makes it the default.
      writeFileSync(
        path.join(scratch.root, 'home', 'config.toml'),
        `[registries.fake]\nindex = "sparse+${server.origin}/"\ncredential-provider = ["${provider}"]\n`,
      );
      scratch.write({
        '.cargo/config.toml': '[registry]\ndefault = "fake"\n',
        'Cargo.lock': 'version = 4\n\n[[package]]\nname = "a"\nversion = "0.1.0"\n',
        'Cargo.toml':
          '[package]\nname = "a"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\n',
        'src/lib.rs': '',
      });
    });

    afterEach(async () => {
      scratch.dispose();
      await server.close();
    });

    it('is not started by reading the workspace, by the version probe, or by a refresh', async () => {
      const projects = await scratch.projects();

      buildInstalledPackages(projects, new Map(), new Map(), false);
      await scratch.projects();
      await new CargoLocator({
        workspaceFolders: () => [],
        configuredPath: () => execFileSync('which', ['cargo'], { encoding: 'utf8' }).trim(),
        // Where the extension probes: not in the workspace, so its configuration is not read.
        probe: (executable) =>
          createCargoRunner({ workspaceFolders: () => [scratch.work] })(
            { args: ['--version'], command: executable },
            scratch.root,
          ),
      }).status();

      assert.equal(existsSync(marker), false, 'no provider ran');
      assert.deepEqual(server.requests, [], 'and nothing was asked of the registry');
    });

    it('runs only for a change, is told the registry, and its token goes only to that registry', async () => {
      const projects = await scratch.projects();
      const log: string[] = [];
      const plan = planInstall({
        id: 'serde',
        packages: [],
        projects,
        projectUris: projects.map((project) => project.uri),
        version: '1.0.0',
      });
      const outcome = await runPlan(plan, {
        directoryOf: (project) => scratch.directoryOf(project),
        executable: execFileSync('which', ['cargo'], { encoding: 'utf8' }).trim(),
        log: (text) => log.push(text),
        readProjects: () => scratch.projects(),
        run: scratch.runner(false),
      });
      const report = reportRun('Installing serde', outcome.results, plan.skipped);
      const after = await scratch.projects();

      assert.equal(outcome.results[0]?.failure, undefined, outcome.results[0]?.failure?.summary);
      assert.match(readFileSync(marker, 'utf8'), /^started: --cargo-plugin/u);

      // Matched, not parsed: Cargo puts the registry's headers into the request unescaped.
      const asked = readFileSync(requested, 'utf8').split('\n')[0] ?? '';

      assert.match(asked, /"kind":"get"/u);
      assert.match(asked, /"name":"fake"/u);
      assert.ok(asked.includes(`"index-url":"sparse+${server.origin}/"`), asked);
      assert.ok(
        server.requests.some((request) => request.authorization === SECRET),
        'the token went to the registry the workspace named',
      );
      assert.ok(
        server.requests.every((request) => request.url.length > 0) && server.requests.length >= 2,
      );

      assertNoLeak(LEAK, {
        log,
        message: report.message,
        packages: buildInstalledPackages(after, new Map(), new Map(), false),
        projects: after,
        results: outcome.results.map((result) => ({
          differences: result.differences,
          failure: result.failure,
        })),
      });
    });

    // The workspace's own file naming a provider by path stops the change before Cargo starts.
    it('starts no provider the workspace’s own file names by path, and runs no Cargo', async () => {
      rmSync(path.join(scratch.root, 'home', 'config.toml'));
      scratch.write({
        '.cargo/config.toml': `[registry]\ndefault = "fake"\n[registries.fake]\nindex = "sparse+${server.origin}/"\ncredential-provider = ["${path.join(scratch.root, 'provider.sh')}"]\n`,
      });

      const projects = await scratch.projects();
      const plan = planInstall({
        id: 'serde',
        packages: [],
        projects,
        projectUris: projects.map((project) => project.uri),
        version: '1.0.0',
      });
      const outcome = await runPlan(plan, {
        directoryOf: (project) => scratch.directoryOf(project),
        executable: execFileSync('which', ['cargo'], { encoding: 'utf8' }).trim(),
        log: () => undefined,
        readProjects: () => scratch.projects(),
        run: scratch.runner(false),
      });

      assert.match(
        outcome.results[0]?.failure?.summary ?? '',
        /names a credential provider by path/u,
      );
      assert.equal(existsSync(marker), false, 'no provider ran');
      assert.deepEqual(server.requests, [], 'and nothing was asked of the registry');
    });

    it('keeps the token out of a failure too, when the registry refuses it', async () => {
      // A provider that answers with the wrong token: the registry says 401, Cargo says why.
      const wrong = path.join(scratch.root, 'wrong.sh');

      writeFileSync(
        wrong,
        `#!/bin/sh\necho '{"v":[1]}'\nwhile read line; do echo '{"Ok":{"kind":"get","token":"${SECRET}-wrong","cache":"session","operation_independent":true}}'; done\n`,
      );
      chmodSync(wrong, 0o755);
      writeFileSync(
        path.join(scratch.root, 'home', 'config.toml'),
        `[registries.fake]\nindex = "sparse+${server.origin}/"\ncredential-provider = ["${wrong}"]\n`,
      );
      const projects = await scratch.projects();
      const log: string[] = [];
      const plan = planInstall({
        id: 'serde',
        packages: [],
        projects,
        projectUris: projects.map((project) => project.uri),
        version: '1.0.0',
      });
      const outcome = await runPlan(plan, {
        directoryOf: (project) => scratch.directoryOf(project),
        executable: execFileSync('which', ['cargo'], { encoding: 'utf8' }).trim(),
        log: (text) => log.push(text),
        readProjects: () => scratch.projects(),
        run: scratch.runner(false),
      });
      const report = reportRun('Installing serde', outcome.results, plan.skipped);

      assert.ok(outcome.results[0]?.failure, 'Cargo was refused');
      assertNoLeak(LEAK, { log, message: report.message, summary: outcome.results[0]?.failure });
    });
  },
);
