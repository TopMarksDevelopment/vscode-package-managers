import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  itGivesNoPathEntryInTheWorkspace,
  workspaceWith,
} from '../../../../src/family/test/support/pathEntries';
import type { ToolEnvironment } from '../../../../src/family/extension/pathEntries';
import {
  cargoEnvironment,
  createCargoRunner,
  workspaceCargoRunner,
} from '../extension/cargoRunner';

const envOf = (started: ToolEnvironment): NodeJS.ProcessEnv => {
  assert.ok('env' in started, 'reason' in started ? started.reason : '');

  return started.env;
};

describe('cargoEnvironment', () => {
  it('stops rustup downloading a toolchain a project pins, and keeps the output plain', () => {
    const env = envOf(
      cargoEnvironment(
        { CARGO_HOME: '/h', RUSTUP_AUTO_INSTALL: '1', CARGO_TERM_COLOR: 'always', PATH: '/bin' },
        'linux',
        '/ws/app',
        [],
      ),
    );

    assert.equal(env.RUSTUP_AUTO_INSTALL, '0');
    assert.equal(env.CARGO_TERM_COLOR, 'never');
    assert.equal(env.CARGO_HOME, '/h', 'the user’s own Cargo environment is left alone');
    assert.equal(env.NoDefaultCurrentDirectoryInExePath, undefined);
    assert.equal(
      envOf(cargoEnvironment({ Path: String.raw`C:\Windows` }, 'win32', String.raw`C:\ws`, []))
        .NoDefaultCurrentDirectoryInExePath,
      '1',
    );
  });

  itGivesNoPathEntryInTheWorkspace('rustc', cargoEnvironment);
});

(process.platform === 'win32' ? describe.skip : describe)('the Cargo runner', () => {
  let folder: string;
  let script: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'top marks cargo '));
    script = path.join(folder, 'cargo');
    writeFileSync(
      script,
      '#!/bin/sh\necho "args=$*"\necho "cwd=$(pwd)"\necho "auto=$RUSTUP_AUTO_INSTALL"\nexit "${EXIT:-0}"\n',
    );
    chmodSync(script, 0o755);
  });

  afterEach(() => rmSync(folder, { force: true, recursive: true }));

  it('runs the program it was given by full path, in the folder it was asked to', async () => {
    const run = createCargoRunner({
      environment: () => ({ PATH: '/usr/bin:/bin' }),
      workspaceFolders: () => [],
    });
    const result = await run({ args: ['add', '--', 'serde@1.0.0'], command: script }, folder);

    assert.equal(result.code, 0);
    assert.match(result.output, /args=add -- serde@1\.0\.0/u);
    assert.match(result.output, /auto=0/u);
    assert.ok(
      result.output.includes(`cwd=${folder}`) || /cwd=.*top marks cargo/u.test(result.output),
    );
  });

  // Cargo would start a `rustc`, a wrapper or a credential provider the project names by path.
  it('starts nothing where the project’s own Cargo configuration names a program by path', async () => {
    mkdirSync(path.join(folder, '.cargo'), { recursive: true });
    writeFileSync(
      path.join(folder, '.cargo', 'config.toml'),
      '[build]\nrustc-wrapper = "tools/wrap"\n',
    );

    const result = await createCargoRunner({
      environment: () => ({
        CARGO_HOME: path.join(tmpdir(), 'top-marks-no-cargo-home'),
        PATH: '/usr/bin:/bin',
      }),
      workspaceFolders: () => [],
    })({ args: ['add', '--', 'serde@1.0.0'], command: script }, folder);

    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /^Nothing was run: .*config\.toml names build\.rustc-wrapper by path/u,
    );
    assert.doesNotMatch(result.output, /args=/u, 'Cargo was not started');
  });

  // Rustup's shim would start the `cargo` of a toolchain a project's file names by path.
  it('starts nothing where a rustup toolchain file names a toolchain by path', async () => {
    writeFileSync(path.join(folder, 'rust-toolchain'), `${path.join(folder, 'tc')}\n`);

    const result = await createCargoRunner({
      environment: () => ({ PATH: '/usr/bin:/bin' }),
      workspaceFolders: () => [],
    })({ args: ['add', '--', 'serde@1.0.0'], command: script }, folder);

    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /^Nothing was run: .*rust-toolchain names a Rust toolchain by its path/u,
    );
    assert.doesNotMatch(result.output, /args=/u, 'Cargo was not started');
  });

  it('refuses a program that is not given by its full path, so no lookup can find one in the project', async () => {
    const run = createCargoRunner({
      environment: () => ({ PATH: folder }),
      workspaceFolders: () => [],
    });

    for (const command of ['cargo', './cargo', 'bin/cargo']) {
      const result = await run({ args: ['--version'], command }, folder);

      assert.equal(result.code, 1, command);
      assert.match(result.output, /full path/u, command);
    }
  });

  it('reports a program that fails or cannot be started as a failure, and never throws', async () => {
    const run = createCargoRunner({
      environment: () => ({ EXIT: '101', PATH: '/usr/bin:/bin' }),
      workspaceFolders: () => [],
    });

    assert.equal((await run({ args: [], command: script }, folder)).code, 101);
    assert.notEqual(
      (await run({ args: [], command: path.join(folder, 'missing') }, folder)).code,
      0,
    );
  });

  it('gives Cargo a PATH without the entries of every workspace folder, read at each run', async () => {
    const workspace = path.join(folder, 'repo');
    const kept = path.resolve(tmpdir(), 'top marks cargo elsewhere');
    const folders: string[] = [];
    const run = createCargoRunner({
      environment: () => ({ PATH: [path.join(workspace, 'bin'), '.', kept].join(':') }),
      workspaceFolders: () => folders,
    });

    writeFileSync(script, '#!/bin/sh\necho "path=$PATH"\n');
    folders.push(workspace);

    const result = await run({ args: [], command: script }, folder);

    assert.equal(result.code, 0, result.output);
    assert.equal(result.output.trim(), `path=${kept}`);
  });

  it('starts nothing when no PATH entry outside the workspace is left', async () => {
    writeFileSync(script, '#!/bin/sh\necho started\n');

    const result = await createCargoRunner({
      environment: () => ({ PATH: path.join(folder, 'bin') }),
      workspaceFolders: () => [folder],
    })({ args: [], command: script }, folder);

    assert.equal(result.code, 1);
    assert.match(result.output, /Nothing was run: no folder on the PATH/u);
    assert.doesNotMatch(result.output, /started/u);
  });

  it('workspaceCargoRunner reads the open workspace’s local folders at each run, and no other', async () => {
    // Apart from the folder the run is in, so only the workspace's own folders can drop the entry.
    const workspace = mkdtempSync(path.join(tmpdir(), 'top marks cargo repo '));
    const kept = '/opt/top-marks-cargo-kept';
    const open = workspaceWith();
    const run = workspaceCargoRunner(open, {
      environment: () => ({ PATH: [path.join(workspace, 'bin'), kept].join(':') }),
    });

    writeFileSync(script, '#!/bin/sh\necho "path=$PATH"\n');
    // A folder opened after the runner was made is counted.
    (open.workspaceFolders as { uri: { fsPath: string; scheme: string } }[]).unshift({
      uri: { fsPath: workspace, scheme: 'file' },
    });

    try {
      const result = await run({ args: [], command: script }, folder);

      assert.equal(result.code, 0, result.output);
      assert.equal(result.output.trim(), `path=${kept}`);
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });
});
