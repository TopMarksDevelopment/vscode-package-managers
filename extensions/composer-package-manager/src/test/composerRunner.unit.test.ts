import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  itGivesNoPathEntryInTheWorkspace,
  workspaceWith,
} from '../../../../src/family/test/support/pathEntries';
import {
  composerEnvironment,
  createComposerRunner,
  unsafeForCmd,
  windowsCommandLine,
  workspaceComposerRunner,
} from '../extension/composerRunner';
import { StubComposer } from './support/stubComposer';

describe('composerEnvironment', () => {
  itGivesNoPathEntryInTheWorkspace('php', composerEnvironment);

  it('keeps cmd.exe from looking in the project folder first', () => {
    const started = composerEnvironment(
      { Path: String.raw`C:\Windows` },
      'win32',
      String.raw`C:\ws`,
      [],
    );

    assert.ok('env' in started);
    assert.equal(started.env.NoDefaultCurrentDirectoryInExePath, '1');
  });
});

describe('windowsCommandLine', () => {
  it('quotes every part into one line, so a caret stays a caret', () => {
    assert.equal(
      windowsCommandLine({
        args: ['require', '--dev', 'psr/log:^3.0.0'],
        command: 'C:\\Program Files\\Composer\\composer.bat',
      }),
      '/d /s /c ""C:\\Program Files\\Composer\\composer.bat" "require" "--dev" "psr/log:^3.0.0""',
    );
  });

  it('refuses any part that cmd.exe would act on even between quotes', () => {
    for (const hostile of ['a"b', '%PATH%', '!x', 'a&b', 'a|b', 'a<b', 'a>b', 'a\nb', 'a\0b']) {
      assert.equal(unsafeForCmd(hostile), true, JSON.stringify(hostile));
      assert.throws(
        () => windowsCommandLine({ args: [hostile], command: 'C:\\composer.bat' }),
        /cannot be passed to Composer safely/u,
        JSON.stringify(hostile),
      );
      assert.throws(() => windowsCommandLine({ args: [], command: hostile }), /safely/u);
    }
  });

  it('refuses an argument that ends in a backslash, which PHP would read as an escaped quote', () => {
    assert.throws(
      () =>
        windowsCommandLine({
          args: ['config', 'repositories.x', 'vcs', 'ssh://git@host/repo\\'],
          command: 'C:\\composer.bat',
        }),
      /cannot be passed to Composer safely/u,
    );
  });

  it('allows the characters a package name, a version or a path needs', () => {
    for (const fine of [
      'psr/log:^3.0.0',
      'vendor.name/pkg_name-x',
      'C:\\Users\\a b (x86)\\c',
      '^',
    ]) {
      assert.equal(unsafeForCmd(fine), false, fine);
    }
  });
});

/**
 * On Windows the runner starts every program through the cmd.exe under `SystemRoot`, so a test that
 * hands it an environment of its own and expects a run gives it this machine's.
 */
const SYSTEM_ROOT: NodeJS.ProcessEnv =
  process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};

describe('the Composer runner', () => {
  let stub: StubComposer;
  let project: string;

  beforeEach(() => {
    stub = new StubComposer();
    project = mkdtempSync(path.join(tmpdir(), 'top marks project '));
  });

  afterEach(() => {
    stub.dispose();
    rmSync(project, { force: true, recursive: true });
  });

  it('passes every argument through untouched, including the caret, from the project folder', async () => {
    const run = createComposerRunner({ workspaceFolders: () => [] });
    const args = ['require', '--dev', '--no-interaction', 'psr/log:^3.0.0'];

    const result = await run({ args, command: stub.executable }, project);

    assert.equal(result.code, 0);
    const [call, ...others] = stub.calls();
    assert.deepEqual(others, []);
    assert.deepEqual(call?.args, args);
    assert.equal(call?.cwd.toLowerCase(), project.toLowerCase());
  });

  it("reports the program's output and exit code", async () => {
    stub.behave({ exit: 2, output: 'Your requirements could not be resolved' });

    const result = await createComposerRunner({ workspaceFolders: () => [] })(
      { args: ['update'], command: stub.executable },
      project,
    );

    assert.equal(result.code, 2);
    assert.match(result.output, /could not be resolved/u);
  });

  it('runs the program it is given, even when the project has one of the same name', async () => {
    const hijack = new StubComposer(path.parse(stub.executable).name);
    hijack.behave({ output: 'FROM THE PROJECT' });
    stub.behave({ output: 'FROM THE STUB' });

    try {
      const result = await createComposerRunner({ workspaceFolders: () => [] })(
        { args: [], command: stub.executable },
        hijack.directory,
      );

      assert.equal(result.output.trim(), 'FROM THE STUB');
      assert.equal(hijack.calls().length, 0);
    } finally {
      hijack.dispose();
    }
  });

  it('refuses to start a program by a name, which its launcher would resolve inside the project', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const result = await createComposerRunner({ platform, workspaceFolders: () => [] })(
        { args: ['--version'], command: 'composer' },
        project,
      );

      assert.equal(result.code, 1, platform);
      assert.match(result.output, /must be started by its full path/u, platform);
    }

    assert.deepEqual(stub.calls(), []);
  });

  it('starts no cmd.exe by a bare name: without an absolute SystemRoot, nothing', async () => {
    for (const extra of [{}, { ComSpec: 'cmd.exe' }, { SYSTEMROOT: 'Windows' }]) {
      const result = await createComposerRunner({
        environment: () => ({ Path: String.raw`C:\Windows`, ...extra }),
        platform: 'win32',
        workspaceFolders: () => [],
      })({ args: ['--version'], command: stub.executable }, project);

      assert.equal(result.code, 1, JSON.stringify(extra));
      assert.match(result.output, /Nothing was run: .*SystemRoot/u, JSON.stringify(extra));
    }

    assert.deepEqual(stub.calls(), []);
  });

  it('says why when an argument cannot be passed safely instead of running anything', async () => {
    const run = createComposerRunner({
      environment: () => ({ Path: String.raw`C:\Windows`, SystemRoot: String.raw`C:\Windows` }),
      platform: 'win32',
      workspaceFolders: () => [],
    });

    const result = await run({ args: ['a&b'], command: stub.executable }, project);

    assert.equal(result.code, 1);
    assert.match(result.output, /cannot be passed to Composer safely/u);
    assert.deepEqual(stub.calls(), []);
  });

  it('reports a program that does not exist as a failure', async () => {
    const result = await createComposerRunner({ workspaceFolders: () => [] })(
      { args: ['--version'], command: path.join(project, 'no-such-composer') },
      project,
    );

    assert.notEqual(result.code, 0);
  });

  it('gives Composer a PATH without the entries of every workspace folder, read at each run', async () => {
    const kept = path.resolve(tmpdir(), 'top marks composer elsewhere');
    const node = path.dirname(process.execPath);
    const folders: string[] = [];
    const run = createComposerRunner({
      environment: () => ({
        ...SYSTEM_ROOT,
        PATH: [path.join(project, 'bin'), '.', node, kept].join(path.delimiter),
      }),
      workspaceFolders: () => folders,
    });

    folders.push(project);
    stub.behave({ output: 'unused' });

    const result = await run(
      { args: ['-e', 'process.stdout.write(process.env.PATH)'], command: process.execPath },
      project,
    );

    assert.equal(result.code, 0, result.output);
    assert.equal(result.output, [node, kept].join(path.delimiter));
  });

  it('starts nothing when no PATH entry outside the workspace is left', async () => {
    const result = await createComposerRunner({
      environment: () => ({ PATH: path.join(project, 'bin') }),
      workspaceFolders: () => [project],
    })({ args: ['--version'], command: stub.executable }, project);

    assert.equal(result.code, 1);
    assert.match(result.output, /Nothing was run: no folder on the PATH/u);
    assert.deepEqual(stub.calls(), []);
  });

  it('workspaceComposerRunner reads the open workspace’s local folders at each run, and no other', async () => {
    // Apart from the project the run is in, so only the workspace's own folders can drop the entry.
    const workspace = mkdtempSync(path.join(tmpdir(), 'top marks composer repo '));
    const node = path.dirname(process.execPath);
    const open = workspaceWith();
    const run = workspaceComposerRunner(open, {
      environment: () => ({
        ...SYSTEM_ROOT,
        PATH: [path.join(workspace, 'bin'), node].join(path.delimiter),
      }),
    });

    (open.workspaceFolders as { uri: { fsPath: string; scheme: string } }[]).unshift({
      uri: { fsPath: workspace, scheme: 'file' },
    });

    try {
      const result = await run(
        { args: ['-e', 'process.stdout.write(process.env.PATH)'], command: process.execPath },
        project,
      );

      assert.equal(result.code, 0, result.output);
      assert.equal(result.output, node);
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });

  (process.platform === 'win32' ? it.skip : it)(
    'starts the .bat through the cmd.exe under SystemRoot, whatever ComSpec says',
    async () => {
      const result = await createComposerRunner({
        environment: () => ({
          ComSpec: 'cmd.exe',
          Path: String.raw`C:\Windows`,
          SYSTEMROOT: String.raw`C:\Windows`,
        }),
        platform: 'win32',
        workspaceFolders: () => [],
      })({ args: ['--version'], command: stub.executable }, project);

      // Nothing here can start it, so the failure names the program that was asked for.
      assert.notEqual(result.code, 0);
      assert.ok(result.output.includes(String.raw`C:\Windows\System32\cmd.exe`), result.output);
      assert.deepEqual(stub.calls(), []);
    },
  );
});

// Composer's .bat is started through cmd.exe with `cmdExecutable`'s environment, whose ComSpec is
// that cmd.exe; nothing else would show it reverted.
describe('the environment composer.bat is started with', () => {
  it('has the cmd.exe started as its ComSpec, whatever the user’s says', async () => {
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    const result = await createComposerRunner({
      environment: () => ({
        COMSPEC: 'cmd.exe',
        Path: String.raw`C:\tools`,
        SystemRoot: String.raw`C:\Windows`,
      }),
      platform: 'win32',
      startProcess: (file, _args, options) => {
        seen.push({ ...options.env, STARTED: file });
        return Promise.resolve({ code: 0, output: '' });
      },
      workspaceFolders: () => [],
    })({ args: ['--version'], command: String.raw`C:\tools\composer.bat` }, String.raw`C:\ws`);

    assert.equal(result.code, 0, result.output);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.STARTED, String.raw`C:\Windows\System32\cmd.exe`);
    assert.equal(seen[0]?.ComSpec, String.raw`C:\Windows\System32\cmd.exe`);
    assert.equal(seen[0]?.COMSPEC, undefined);
  });
});
