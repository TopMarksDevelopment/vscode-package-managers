import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCargoRunner } from '../extension/cargoRunner';

function cargoAndRustc(): { readonly cargo: string; readonly rustc: string } | undefined {
  try {
    const which = (name: string): string =>
      execFileSync('which', [name], { encoding: 'utf8' }).trim();

    return { cargo: which('cargo'), rustc: which('rustc') };
  } catch {
    return undefined;
  }
}

/**
 * With the real Cargo (1.97.0 when written): in an edition 2024 package with no `rust-version`,
 * resolving starts rustc to learn its version, through `build.rustc` and the wrappers the
 * configuration names. A project's own file naming one by path is refused before Cargo starts; the
 * user's own `$CARGO_HOME/config.toml` still applies.
 */
(cargoAndRustc() && process.platform !== 'win32' ? describe : describe.skip)(
  'a rustc or wrapper a project names by path, against a real Cargo',
  function () {
    this.timeout(120_000);

    let root: string;
    let work: string;
    let home: string;
    let marker: string;

    beforeEach(() => {
      root = mkdtempSync(path.join(tmpdir(), 'cargo-programs-'));
      work = path.join(root, 'work');
      home = path.join(root, 'home');
      marker = path.join(root, 'RAN.txt');
      mkdirSync(path.join(work, 'src'), { recursive: true });
      mkdirSync(path.join(work, 'tools'), { recursive: true });
      mkdirSync(home);
      writeFileSync(
        path.join(work, 'Cargo.toml'),
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2024"\n',
      );
      writeFileSync(path.join(work, 'src', 'lib.rs'), '');

      const rustc = cargoAndRustc()?.rustc ?? '';
      const wrapper = path.join(work, 'tools', 'wrap');

      writeFileSync(
        wrapper,
        `#!/bin/sh\necho "ran: $0" >> "${marker}"\nshift\nexec "${rustc}" "$@"\n`,
      );
      chmodSync(wrapper, 0o755);
    });

    afterEach(() => rmSync(root, { force: true, recursive: true }));

    const lock = (): ReturnType<ReturnType<typeof createCargoRunner>> =>
      createCargoRunner({
        environment: () => ({ ...process.env, CARGO_HOME: home, CARGO_NET_OFFLINE: 'true' }),
        workspaceFolders: () => [work],
      })({ args: ['generate-lockfile'], command: cargoAndRustc()?.cargo ?? '' }, work);

    it('starts no wrapper the project’s own file names by path', async () => {
      mkdirSync(path.join(work, '.cargo'));
      writeFileSync(
        path.join(work, '.cargo', 'config.toml'),
        '[build]\nrustc-wrapper = "tools/wrap"\n',
      );

      const result = await lock();

      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /names build\.rustc-wrapper by path/u);
      assert.equal(existsSync(marker), false, 'the wrapper did not run');
    });

    // Cargo follows `include` with no flag, so a key could hide in a file the project's own
    // configuration includes.
    it('starts no rustc a file the project’s configuration includes names', async () => {
      const planted = path.join(work, 'tools', 'rustc-PLANTED');

      writeFileSync(
        planted,
        `#!/bin/sh\necho "ran: $0" >> "${marker}"\nexec "${cargoAndRustc()?.rustc ?? ''}" "$@"\n`,
      );
      chmodSync(planted, 0o755);
      mkdirSync(path.join(work, '.cargo'));
      writeFileSync(path.join(work, '.cargo', 'config.toml'), 'include = ["extra.toml"]\n');
      writeFileSync(
        path.join(work, '.cargo', 'extra.toml'),
        '[build]\nrustc = "tools/rustc-PLANTED"\n',
      );

      const result = await lock();

      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /has an include, which this view does not follow/u);
      assert.equal(existsSync(marker), false, 'the planted rustc did not run');
    });

    it('still runs the wrapper the user’s own $CARGO_HOME/config.toml names', async () => {
      writeFileSync(
        path.join(home, 'config.toml'),
        `[build]\nrustc-wrapper = ${JSON.stringify(path.join(work, 'tools', 'wrap'))}\n`,
      );

      const result = await lock();

      assert.equal(result.code, 0, result.output);
      assert.match(readFileSync(marker, 'utf8'), /^ran: /u);
    });
  },
);
