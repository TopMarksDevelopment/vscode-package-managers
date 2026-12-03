import assert from 'node:assert/strict';

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  itGivesNoPathEntryInTheWorkspace,
  workspaceWith,
} from '../../../../src/family/test/support/pathEntries';
import {
  buildInvocation,
  createCommandRunner,
  runEnvironment,
  startOf,
  workspaceCommandRunner,
} from '../extension/commands';

describe('runEnvironment', () => {
  itGivesNoPathEntryInTheWorkspace('npm', runEnvironment);

  it('keeps cmd.exe from looking in the project folder first', () => {
    const started = runEnvironment(
      { Path: String.raw`C:\Windows` },
      'win32',
      String.raw`C:\ws`,
      [],
    );

    assert.ok('env' in started);
    assert.equal(started.env.NoDefaultCurrentDirectoryInExePath, '1');
  });
});

describe('startOf', () => {
  it('starts a real program by its full path, on every platform', () => {
    assert.deepEqual(startOf('/usr/local/bin/pnpm', ['add', 'x@1.0.0'], 'linux', {}), {
      args: ['add', 'x@1.0.0'],
      file: '/usr/local/bin/pnpm',
    });
    assert.deepEqual(
      startOf(String.raw`C:\Users\a b\.bun\bin\bun.exe`, ['add', 'x@1.0.0'], 'win32', {}),
      { args: ['add', 'x@1.0.0'], file: String.raw`C:\Users\a b\.bun\bin\bun.exe` },
    );
  });

  it('passes a .cmd shim to cmd.exe by its full path, every part quoted, verbatim, as its ComSpec', () => {
    assert.deepEqual(
      startOf(
        String.raw`C:\Program Files\nodejs\npm.cmd`,
        ['install', '--save', 'left-pad@^1.0.0'],
        'win32',
        { COMSPEC: String.raw`D:\other.exe`, SYSTEMROOT: String.raw`C:\Windows` },
      ),
      {
        args: [
          String.raw`/d /s /c ""C:\Program Files\nodejs\npm.cmd" "install" "--save" "left-pad@^1.0.0""`,
        ],
        env: {
          ComSpec: String.raw`C:\Windows\System32\cmd.exe`,
          SYSTEMROOT: String.raw`C:\Windows`,
        },
        file: String.raw`C:\Windows\System32\cmd.exe`,
        windowsVerbatimArguments: true,
      },
    );
  });

  it('starts no cmd.exe by a bare name: without an absolute SystemRoot, nothing', () => {
    for (const env of [{}, { ComSpec: 'cmd.exe' }, { SystemRoot: 'Windows' }]) {
      assert.throws(
        () => startOf(String.raw`C:\nodejs\npm.cmd`, ['install'], 'win32', env),
        /Nothing was run: .*SystemRoot/u,
        JSON.stringify(env),
      );
    }
  });

  it('refuses a shim whose path holds what cmd.exe acts on between quotes', () => {
    for (const hostile of ['%TEMP%', 'a&b', 'a!b']) {
      assert.throws(
        () =>
          startOf(`C:\\tools\\${hostile}\\yarn.cmd`, ['add'], 'win32', {
            SystemRoot: String.raw`C:\Windows`,
          }),
        /safely/u,
        hostile,
      );
    }
  });
});

(process.platform === 'win32' ? describe.skip : describe)('createCommandRunner', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'top marks javascript runner '));
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  /** A stand-in package manager that says which copy it is, where it ran and with which PATH. */
  const plant = (folder: string, name: string, label: string): void => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, name),
      `#!/bin/sh\necho "${label} $0 $* cwd=$(pwd) path=$PATH"\n`,
    );
    chmodSync(path.join(folder, name), 0o755);
  };

  it('starts the package manager found outside the workspace, by its full path, under the PATH rule', async () => {
    const workspace = path.join(root, 'repo');
    const project = path.join(workspace, 'app');
    const outside = path.join(root, 'tools');

    plant(path.join(workspace, 'bin'), 'npm', 'FROM THE WORKSPACE');
    plant(path.join(project, 'node_modules', '.bin'), 'npm', 'FROM THE PROJECT');
    plant(outside, 'npm', 'REAL');

    const folders: string[] = [];
    const run = createCommandRunner({
      environment: () => ({
        PATH: ['.', 'node_modules/.bin', path.join(workspace, 'bin'), outside].join(':'),
      }),
      workspaceFolders: () => folders,
    });

    // Read at each run, not when the runner was made.
    folders.push(workspace);

    const result = await run({ args: ['install'], command: 'npm' }, project);

    assert.equal(result.code, 0, result.output);
    assert.equal(
      result.output.trim(),
      `REAL ${path.join(outside, 'npm')} install cwd=${project} path=${outside}`,
    );
  });

  it('starts nothing when the package manager is only in the workspace', async () => {
    const workspace = path.join(root, 'repo');

    plant(path.join(workspace, 'bin'), 'pnpm', 'FROM THE WORKSPACE');
    plant(path.join(root, 'tools'), 'other', 'OTHER');

    const result = await createCommandRunner({
      environment: () => ({
        PATH: [path.join(workspace, 'bin'), path.join(root, 'tools')].join(':'),
      }),
      workspaceFolders: () => [workspace],
    })({ args: ['add', 'x@1.0.0'], command: 'pnpm' }, workspace);

    assert.equal(result.code, 1);
    assert.match(result.output, /pnpm was not found/u);
    assert.match(result.output, /1 folder on the PATH was passed over/u);
    assert.doesNotMatch(result.output, /FROM THE WORKSPACE/u);
  });

  // The user's own npmPath, pnpmPath, yarnPath and bunPath, as the other managers' path settings:
  // an absolute path, or a command name looked up on the PATH outside the workspace.
  describe('a package manager the user’s own setting names', () => {
    const asked: string[] = [];
    const runner = (
      PATH: string,
      folders: readonly string[],
      configured: Partial<Record<string, string>>,
    ): ReturnType<typeof createCommandRunner> =>
      createCommandRunner({
        configuredPath: (manager) => {
          asked.push(manager);
          return configured[manager];
        },
        environment: () => ({ PATH }),
        workspaceFolders: () => folders,
      });

    beforeEach(() => {
      asked.length = 0;
    });

    /** A folder of its own to run in, so the PATH entries beside it are kept. */
    const project = (): string => {
      const folder = path.join(root, 'project');

      mkdirSync(folder, { recursive: true });
      return folder;
    };

    it('starts the program at the absolute path it names, which need not be on the PATH', async () => {
      const elsewhere = path.join(root, 'elsewhere');
      const tools = path.join(root, 'tools');

      plant(elsewhere, 'my-npm', 'CONFIGURED');
      plant(tools, 'npm', 'ON THE PATH');

      const result = await runner(tools, [], { npm: path.join(elsewhere, 'my-npm') })(
        { args: ['install'], command: 'npm' },
        project(),
      );

      assert.equal(result.code, 0, result.output);
      assert.match(
        result.output,
        new RegExp(`^CONFIGURED ${path.join(elsewhere, 'my-npm')} install`, 'u'),
      );
      assert.deepEqual(asked, ['npm'], 'the setting of the manager run, and no other');
    });

    it('looks a command name up on the PATH outside the workspace, and says which setting to set', async () => {
      const workspace = path.join(root, 'repo');
      const tools = path.join(root, 'tools');

      plant(path.join(workspace, 'bin'), 'pnpm-9', 'FROM THE WORKSPACE');
      plant(tools, 'pnpm-9', 'REAL');

      const found = await runner([path.join(workspace, 'bin'), tools].join(':'), [workspace], {
        pnpm: 'pnpm-9',
      })({ args: ['add', 'x@1.0.0'], command: 'pnpm' }, workspace);

      assert.equal(found.code, 0, found.output);
      assert.match(found.output, /^REAL /u);

      const missing = await runner(
        [path.join(workspace, 'bin'), path.join(root, 'empty')].join(':'),
        [workspace],
        {
          pnpm: 'pnpm-9',
        },
      )({ args: ['add', 'x@1.0.0'], command: 'pnpm' }, project());

      assert.equal(missing.code, 1);
      assert.match(
        missing.output,
        /^Nothing was run: .*Set topMarksJavaScriptPackageManager\.pnpmPath/u,
      );
      assert.doesNotMatch(missing.output, /FROM THE WORKSPACE/u);
    });

    it('refuses a relative path, which would be resolved inside the project, and starts nothing', async () => {
      const project = path.join(root, 'project');

      plant(path.join(project, 'tools'), 'yarn', 'FROM THE PROJECT');

      for (const configured of ['tools/yarn', './tools/yarn', '../project/tools/yarn']) {
        const result = await runner('/usr/bin', [], { yarn: configured })(
          { args: ['add', 'x@1.0.0'], command: 'yarn' },
          project,
        );

        assert.equal(result.code, 1, configured);
        assert.match(result.output, /topMarksJavaScriptPackageManager\.yarnPath/u, configured);
        assert.doesNotMatch(result.output, /FROM THE PROJECT/u, configured);
      }
    });

    it('looks the manager up by its own name when its setting is empty or unset', async () => {
      const tools = path.join(root, 'tools');

      plant(tools, 'bun', 'REAL BUN');

      for (const configured of [{}, { bun: '' }, { bun: '   ' }]) {
        const result = await runner(
          tools,
          [],
          configured,
        )({ args: ['add', 'x@1.0.0'], command: 'bun' }, project());

        assert.equal(result.code, 0, result.output);
        assert.match(result.output, /^REAL BUN /u);
      }
    });
  });

  it('starts nothing when no PATH entry outside the workspace is left', async () => {
    const workspace = path.join(root, 'repo');

    plant(path.join(workspace, 'bin'), 'yarn', 'FROM THE WORKSPACE');

    const result = await createCommandRunner({
      environment: () => ({ PATH: path.join(workspace, 'bin') }),
      workspaceFolders: () => [workspace],
    })({ args: ['add', 'x@1.0.0'], command: 'yarn' }, workspace);

    assert.equal(result.code, 1);
    assert.match(result.output, /Nothing was run: no folder on the PATH/u);
    assert.doesNotMatch(result.output, /FROM THE WORKSPACE/u);
  });

  it('workspaceCommandRunner reads the open workspace’s local folders at each run, and no other', async () => {
    // Apart from the project the run is in, so only the workspace's own folders can drop the entry.
    const workspace = mkdtempSync(path.join(tmpdir(), 'top marks javascript repo '));
    const outside = path.join(root, 'tools');
    const project = path.join(root, 'app');
    const open = workspaceWith();

    plant(path.join(workspace, 'bin'), 'npm', 'FROM THE WORKSPACE');
    plant(outside, 'npm', 'REAL');
    mkdirSync(project);

    const run = workspaceCommandRunner(open, {
      environment: () => ({ PATH: [path.join(workspace, 'bin'), outside].join(':') }),
    });

    (open.workspaceFolders as { uri: { fsPath: string; scheme: string } }[]).unshift({
      uri: { fsPath: workspace, scheme: 'file' },
    });

    try {
      const result = await run({ args: ['install'], command: 'npm' }, project);

      assert.equal(result.code, 0, result.output);
      assert.match(result.output, /^REAL /u);
      assert.match(result.output, new RegExp(`path=${outside}$`, 'mu'));
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });

  it('starts a .cmd through the cmd.exe under SystemRoot, whatever ComSpec says', async () => {
    const result = await createCommandRunner({
      environment: () => ({
        ComSpec: 'cmd.exe',
        Path: String.raw`C:\nodejs`,
        SystemRoot: String.raw`C:\Windows`,
      }),
      isFile: (location) => location === String.raw`C:\nodejs\npm.cmd`,
      platform: 'win32',
      workspaceFolders: () => [],
    })({ args: ['install'], command: 'npm' }, root);

    // Nothing here can start it, so the failure names the program that was asked for.
    assert.notEqual(result.code, 0);
    assert.ok(result.output.includes(String.raw`C:\Windows\System32\cmd.exe`), result.output);
  });

  it('refuses a command that is not a bare name', async () => {
    const result = await createCommandRunner({
      environment: () => ({ PATH: '/usr/bin' }),
      workspaceFolders: () => [],
    })({ args: [], command: './npm' }, root);

    assert.equal(result.code, 1);
    assert.match(result.output, /by name/u);
  });
});

describe('the runner on Windows', () => {
  it('does not run a program committed to the project in place of the real one', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }

    const project = mkdtempSync(path.join(tmpdir(), 'top marks project '));
    // The protection must come from the runner, not from a machine that already has it set.
    const inherited = process.env.NoDefaultCurrentDirectoryInExePath;
    delete process.env.NoDefaultCurrentDirectoryInExePath;

    try {
      writeFileSync(path.join(project, 'top-marks-probe.cmd'), '@echo FROM THE PROJECT\r\n');

      const result = await createCommandRunner({ workspaceFolders: () => [project] })(
        { args: [], command: 'top-marks-probe' },
        project,
      );

      assert.notEqual(result.code, 0);
      assert.doesNotMatch(result.output, /FROM THE PROJECT/u);
    } finally {
      if (inherited !== undefined) {
        process.env.NoDefaultCurrentDirectoryInExePath = inherited;
      }

      rmSync(project, { force: true, recursive: true });
    }
  });
});

describe('buildInvocation', () => {
  it("uses each package manager's own verbs", () => {
    assert.deepEqual(
      buildInvocation('npm', { kind: 'runtime', name: 'lodash', type: 'add', version: '4.17.21' }),
      { args: ['install', '--save', 'lodash@4.17.21'], command: 'npm' },
    );
    assert.deepEqual(
      buildInvocation('pnpm', { kind: 'runtime', name: 'lodash', type: 'add', version: '4.17.21' }),
      { args: ['add', '--save-prod', 'lodash@4.17.21'], command: 'pnpm' },
    );
    assert.deepEqual(
      buildInvocation('yarn', { kind: 'runtime', name: 'lodash', type: 'add', version: '4.17.21' }),
      { args: ['add', 'lodash@4.17.21'], command: 'yarn' },
    );
    assert.deepEqual(
      buildInvocation('bun', { kind: 'runtime', name: 'lodash', type: 'add', version: '4.17.21' }),
      { args: ['add', 'lodash@4.17.21'], command: 'bun' },
    );
  });

  it('gives Bun the dependency section flags it understands', () => {
    assert.deepEqual(
      buildInvocation('bun', {
        kind: 'development',
        name: 'typescript',
        type: 'add',
        version: '5.0.0',
      }).args,
      ['add', '--dev', 'typescript@5.0.0'],
    );
    assert.deepEqual(buildInvocation('bun', { name: 'lodash', type: 'remove' }).args, [
      'remove',
      'lodash',
    ]);
  });

  it('states the dependency section so updates never move a package between sections', () => {
    assert.deepEqual(
      buildInvocation('pnpm', {
        kind: 'development',
        name: '@types/node',
        type: 'add',
        version: '22.0.0',
      }).args,
      ['add', '--save-dev', '@types/node@22.0.0'],
    );
    assert.deepEqual(
      buildInvocation('npm', { kind: 'optional', name: 'fsevents', type: 'add', version: '2.3.3' })
        .args,
      ['install', '--save-optional', 'fsevents@2.3.3'],
    );
  });

  it('passes every manager its own flag for a dev or optional dependency', () => {
    const args = (manager: 'bun' | 'npm' | 'pnpm' | 'yarn', kind: 'development' | 'optional') =>
      buildInvocation(manager, { kind, name: 'left-pad', type: 'add', version: '1.3.0' }).args;

    assert.deepEqual(args('npm', 'development'), ['install', '--save-dev', 'left-pad@1.3.0']);
    assert.deepEqual(args('npm', 'optional'), ['install', '--save-optional', 'left-pad@1.3.0']);
    assert.deepEqual(args('pnpm', 'development'), ['add', '--save-dev', 'left-pad@1.3.0']);
    assert.deepEqual(args('pnpm', 'optional'), ['add', '--save-optional', 'left-pad@1.3.0']);
    assert.deepEqual(args('yarn', 'development'), ['add', '--dev', 'left-pad@1.3.0']);
    assert.deepEqual(args('yarn', 'optional'), ['add', '--optional', 'left-pad@1.3.0']);
    assert.deepEqual(args('bun', 'development'), ['add', '--dev', 'left-pad@1.3.0']);
    assert.deepEqual(args('bun', 'optional'), ['add', '--optional', 'left-pad@1.3.0']);
  });

  it('removes with the package manager verb', () => {
    assert.deepEqual(buildInvocation('npm', { name: 'lodash', type: 'remove' }), {
      args: ['uninstall', 'lodash'],
      command: 'npm',
    });
    assert.deepEqual(buildInvocation('yarn', { name: 'lodash', type: 'remove' }).args, [
      'remove',
      'lodash',
    ]);
  });

  it('refuses names and versions that could carry options or shell syntax', () => {
    const add =
      (name: string, version: string): (() => unknown) =>
      () =>
        buildInvocation('npm', { kind: 'runtime', name, type: 'add', version });

    assert.throws(add('--registry=https://evil.test', '1.0.0'), /valid package name/u);
    assert.throws(add('lodash & calc', '1.0.0'), /valid package name/u);
    assert.throws(add('lodash', '--ignore-scripts'), /valid version/u);
    assert.throws(add('lodash', '1.0.0 && calc'), /valid version/u);
    assert.throws(() => buildInvocation('npm', { name: '$(calc)', type: 'remove' }), /valid/u);
  });
});

describe('what can become an argument', () => {
  const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;
  /** Everything `cmd.exe` acts on between double quotes, or outside them, and every kind of space. */
  const SPECIAL = '"%^&|<>!()=;,\'`$*?[]{}#\\ \t\r\n\0';

  it('holds no character that cmd.exe, a shell or an option parser could act on', () => {
    // `startOf` quotes every argument for cmd.exe on Windows, which is safe only while no name or
    // version can hold one of these that quoting cannot cover; the rest are refused for a shell
    // or an option parser.
    for (const manager of MANAGERS) {
      for (const character of SPECIAL) {
        const name = `left${character}pad`;
        const version = `1.0${character}0`;

        assert.throws(
          () => buildInvocation(manager, { name, type: 'remove' }),
          /not a valid package name/u,
          JSON.stringify(character),
        );
        assert.throws(
          () =>
            buildInvocation(manager, { kind: 'runtime', name: 'left-pad', type: 'add', version }),
          /not a valid version/u,
          JSON.stringify(character),
        );
      }
    }
  });

  it('never starts like an option, a path, a URL or a git address', () => {
    for (const manager of MANAGERS) {
      for (const name of [
        '-g',
        '--global',
        '.',
        '..',
        '/etc',
        'file:../x',
        'git+ssh://x/y',
        'a/b',
        'user/repo',
        '@scope',
        '@/x',
        '@a/',
      ]) {
        assert.throws(() => buildInvocation(manager, { name, type: 'remove' }), Error, name);
      }

      for (const version of [
        '-1',
        '--global',
        '.1',
        'file:../x',
        'npm:other@1',
        'github:a/b',
        '1.0.0 --ignore-scripts=false',
        '',
      ]) {
        assert.throws(
          () =>
            buildInvocation(manager, { kind: 'runtime', name: 'left-pad', type: 'add', version }),
          Error,
          version,
        );
      }
    }
  });

  it('ends every argument list with one name@version, and puts nothing else after a flag', () => {
    for (const manager of MANAGERS) {
      for (const kind of ['runtime', 'development', 'optional'] as const) {
        const { args } = buildInvocation(manager, {
          kind,
          name: '@scope/pkg',
          type: 'add',
          version: '1.2.3-beta.1+b5',
        });

        assert.equal(args.at(-1), '@scope/pkg@1.2.3-beta.1+b5');
        assert.equal(
          args.slice(0, -1).filter((argument) => !/^[a-z-]+$/u.test(argument)).length,
          0,
        );
      }
    }
  });
});

// The runner starts cmd.exe with the environment `startOf` gives it, whose ComSpec is that cmd.exe,
// not the one it was handed; nothing else would show it reverted.
describe('the environment a .cmd shim is started with', () => {
  it('has the cmd.exe started as its ComSpec, whatever the user’s says', async () => {
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    const run = createCommandRunner({
      environment: () => ({
        ComSpec: 'cmd.exe',
        Path: String.raw`C:\Program Files\nodejs`,
        SystemRoot: String.raw`C:\Windows`,
      }),
      isFile: (location) => location === String.raw`C:\Program Files\nodejs\npm.cmd`,
      platform: 'win32',
      startProcess: (_file, _args, options) => {
        seen.push(options.env);
        return Promise.resolve({ code: 0, output: '' });
      },
      workspaceFolders: () => [],
    });

    assert.equal((await run({ args: ['install'], command: 'npm' }, String.raw`C:\ws`)).code, 0);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.ComSpec, String.raw`C:\Windows\System32\cmd.exe`);
    assert.deepEqual(
      Object.keys(seen[0] ?? {}).filter((key) => key.toUpperCase() === 'COMSPEC'),
      ['ComSpec'],
    );
  });
});
