import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  itGivesNoPathEntryInTheWorkspace,
  workspaceWith,
} from '../../../../src/family/test/support/pathEntries';
import type { ToolEnvironment } from '../../../../src/family/extension/pathEntries';
import { createGoRunner, goChildEnvironment, workspaceGoRunner } from '../extension/goRunner';

/** The environment Go is given on Linux in `/ws/app`, with a `PATH` the rule keeps. */
const linux = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  envOf(goChildEnvironment({ PATH: '/bin', ...base }, 'linux', '/ws/app', []));

const envOf = (started: ToolEnvironment): NodeJS.ProcessEnv => {
  assert.ok('env' in started, 'reason' in started ? started.reason : '');

  return started.env;
};

describe('goChildEnvironment', () => {
  it('stops Go switching to another toolchain a go.mod asks for, and keeps the user’s own settings', () => {
    const env = linux({ GOFLAGS: '-mod=mod', GOPROXY: 'https://p.example', GOTOOLCHAIN: 'auto' });

    assert.equal(env.GOTOOLCHAIN, 'local');
    assert.equal(env.GOPROXY, 'https://p.example', 'the user’s own Go environment is left alone');
    assert.equal(env.GOFLAGS, '-mod=mod');
    assert.equal(env.NoDefaultCurrentDirectoryInExePath, undefined);
    assert.equal(
      envOf(goChildEnvironment({ Path: String.raw`C:\Windows` }, 'win32', String.raw`C:\ws`, []))
        .NoDefaultCurrentDirectoryInExePath,
      '1',
    );
    assert.equal(linux({}).GOTOOLCHAIN, 'local');
  });

  it('sets it even when the user chose a version, which would download one', () => {
    assert.equal(linux({ GOTOOLCHAIN: 'go1.99.0' }).GOTOOLCHAIN, 'local');
    assert.equal(linux({ GOTOOLCHAIN: 'go1.99.0+auto' }).GOTOOLCHAIN, 'local');
  });

  itGivesNoPathEntryInTheWorkspace('git', goChildEnvironment);
});

(process.platform === 'win32' ? describe.skip : describe)('the Go runner', () => {
  let folder: string;
  let script: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'top marks go '));
    script = path.join(folder, 'go');
    writeFileSync(
      script,
      '#!/bin/sh\necho "args=$*"\necho "cwd=$(pwd)"\necho "toolchain=$GOTOOLCHAIN"\nexit "${EXIT:-0}"\n',
    );
    chmodSync(script, 0o755);
  });

  afterEach(() => rmSync(folder, { force: true, recursive: true }));

  it('runs the program it was given by full path, in the folder it was asked to, with GOTOOLCHAIN=local', async () => {
    const run = createGoRunner({
      environment: () => ({ GOTOOLCHAIN: 'auto', PATH: '/usr/bin:/bin' }),
      workspaceFolders: () => [],
    });
    const result = await run(
      { args: ['get', '--', 'example.test/a@v1.0.0'], command: script },
      folder,
    );

    assert.equal(result.code, 0);
    assert.match(result.output, /args=get -- example\.test\/a@v1\.0\.0/u);
    assert.match(result.output, /toolchain=local/u);
    assert.match(result.output, /cwd=.*top marks go/u);
  });

  it('refuses a program that is not given by its full path, so no lookup can find one in the project', async () => {
    const run = createGoRunner({
      environment: () => ({ PATH: folder }),
      workspaceFolders: () => [],
    });

    for (const command of ['go', './go', 'bin/go']) {
      const result = await run({ args: ['version'], command }, folder);

      assert.equal(result.code, 1, command);
      assert.match(result.output, /full path/u, command);
    }
  });

  it('reports a program that fails or cannot be started as a failure, and never throws', async () => {
    const run = createGoRunner({
      environment: () => ({ EXIT: '2', PATH: '/usr/bin:/bin' }),
      workspaceFolders: () => [],
    });

    assert.equal((await run({ args: [], command: script }, folder)).code, 2);
    assert.notEqual(
      (await run({ args: [], command: path.join(folder, 'missing') }, folder)).code,
      0,
    );
  });

  it('gives Go a PATH without the entries of every workspace folder, read at each run', async () => {
    const workspace = path.join(folder, 'repo');
    const kept = path.resolve(tmpdir(), 'top marks go elsewhere');
    const folders: string[] = [];
    const run = createGoRunner({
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

    const result = await createGoRunner({
      environment: () => ({ PATH: path.join(folder, 'bin') }),
      workspaceFolders: () => [folder],
    })({ args: [], command: script }, folder);

    assert.equal(result.code, 1);
    assert.match(result.output, /Nothing was run: no folder on the PATH/u);
    assert.doesNotMatch(result.output, /started/u);
  });

  it('workspaceGoRunner reads the open workspace’s local folders at each run, and no other', async () => {
    // Apart from the folder the run is in, so only the workspace's own folders can drop the entry.
    const workspace = mkdtempSync(path.join(tmpdir(), 'top marks go repo '));
    const kept = '/opt/top-marks-go-kept';
    const open = workspaceWith();
    const run = workspaceGoRunner(open, {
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
