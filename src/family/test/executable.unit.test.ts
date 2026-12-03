import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  chooseExecutable,
  cmdCommandLine,
  cmdExecutable,
  findOnPath,
  locateExecutable,
  unsafeForCmd,
} from '../extension/executable';
import { linkOrSkip } from './support/links';

const SETTING = 'topMarksExample.programPath';
const files = (...locations: string[]): ((location: string) => boolean) => {
  return (location) => locations.includes(location);
};

describe('unsafeForCmd', () => {
  it('flags what cmd.exe acts on between double quotes, and nothing a name or version needs', () => {
    for (const value of [
      'a"b',
      '100%',
      'hi!',
      'a&b',
      'a|b',
      'a<b',
      'a>b',
      'a\nb',
      'a\rb',
      'a\0b',
    ]) {
      assert.equal(unsafeForCmd(value), true, JSON.stringify(value));
    }

    for (const value of ['acme/widgets:^1.2.3', 'C:\\Tools\\dotnet.exe', "it's", 'a b']) {
      assert.equal(unsafeForCmd(value), false, value);
    }
  });
});

describe('cmdCommandLine', () => {
  it('quotes every part, so a backslash inside a part stays a backslash', () => {
    assert.equal(
      cmdCommandLine(
        { args: [String.raw`C:\a b\c`, '^1.0'], command: String.raw`C:\x\y.cmd` },
        'Y',
      ),
      String.raw`/d /s /c ""C:\x\y.cmd" "C:\a b\c" "^1.0""`,
    );
  });

  it('refuses a part that ends in a backslash, which the program started would read as \\"', () => {
    assert.throws(
      () =>
        cmdCommandLine(
          { args: ['add', 'ssh://host/repo\\'], command: String.raw`C:\x\y.cmd` },
          'Y',
        ),
      /^Error: An argument cannot be passed to Y safely on Windows\.$/u,
    );
    assert.throws(
      () => cmdCommandLine({ args: [], command: 'C:\\x\\' }, 'Y'),
      /cannot be passed to Y safely/u,
    );
  });
});

describe('cmdExecutable', () => {
  it('is cmd.exe in System32 under SystemRoot, read in any case, never a bare name', () => {
    for (const name of ['SystemRoot', 'SYSTEMROOT', 'systemroot']) {
      const answer = cmdExecutable({ [name]: String.raw`C:\Windows` });

      assert.ok('executable' in answer, name);
      assert.equal(answer.executable, String.raw`C:\Windows\System32\cmd.exe`, name);
    }
  });

  it('ignores ComSpec, since the line is quoted for cmd.exe and no other shell', () => {
    const answer = cmdExecutable({
      ComSpec: String.raw`D:\tools\other.exe`,
      SystemRoot: String.raw`C:\Windows`,
    });

    assert.ok('executable' in answer);
    assert.equal(answer.executable, String.raw`C:\Windows\System32\cmd.exe`);
  });

  // npm.cmd's FOR /F starts %ComSpec%, so a bare ComSpec ran the project's own cmd.exe. The child's
  // ComSpec is the cmd.exe chosen here, whatever the parent's is.
  it('gives the child a ComSpec that is that cmd.exe, in one spelling, the rest unchanged', () => {
    for (const parent of [
      { ComSpec: 'cmd.exe' },
      { COMSPEC: String.raw`D:\tools\other.exe`, comspec: 'cmd' },
      {},
    ]) {
      const answer = cmdExecutable({
        ...parent,
        Path: String.raw`C:\Windows`,
        SystemRoot: String.raw`C:\Windows`,
      });

      assert.ok('env' in answer, JSON.stringify(parent));
      assert.deepEqual(
        answer.env,
        {
          ComSpec: String.raw`C:\Windows\System32\cmd.exe`,
          Path: String.raw`C:\Windows`,
          SystemRoot: String.raw`C:\Windows`,
        },
        JSON.stringify(parent),
      );
    }
  });

  it('starts nothing when SystemRoot is relative, has no drive, or is not set', () => {
    for (const env of [
      { SystemRoot: 'Windows' },
      { SystemRoot: String.raw`\Windows` },
      { SystemRoot: '' },
      { ComSpec: String.raw`C:\Windows\System32\cmd.exe` },
      {},
    ]) {
      const answer = cmdExecutable(env);

      assert.ok('reason' in answer, JSON.stringify(env));
      assert.match(answer.reason, /^Nothing was run: .*SystemRoot/u);
    }
  });
});

describe('chooseExecutable', () => {
  it('names the setting in every reason, so the user knows what to change', () => {
    for (const [value, platform] of [
      ['./tool', 'linux'],
      ['"C:\\tool.exe"', 'win32'],
      ['C:\\100%\\tool.exe', 'win32'],
    ] as const) {
      const choice = chooseExecutable(SETTING, value, 'tool', platform);

      assert.ok('reason' in choice, value);
      assert.match(choice.reason, new RegExp(SETTING.replace('.', '\\.'), 'u'), value);
    }
  });

  it('uses the fallback command when nothing is set', () => {
    assert.deepEqual(chooseExecutable(SETTING, '  ', 'tool', 'linux'), { executable: 'tool' });
  });
});

describe('locateExecutable', () => {
  it('turns a bare command into the absolute path found on the PATH, so no launcher looks in the project', () => {
    assert.deepEqual(
      locateExecutable({
        workspaceFolders: [],
        configured: undefined,
        environment: { PATH: '/opt/tools:/usr/bin' },
        fallback: 'tool',
        isFile: files('/usr/bin/tool'),
        platform: 'linux',
        setting: SETTING,
      }),
      { executable: '/usr/bin/tool' },
    );
    assert.deepEqual(
      locateExecutable({
        workspaceFolders: [],
        configured: 'tool',
        environment: { Path: 'C:\\Windows;C:\\Tools' },
        fallback: 'tool',
        isFile: files('C:\\Tools\\tool.exe'),
        platform: 'win32',
        setting: SETTING,
      }),
      { executable: 'C:\\Tools\\tool.exe' },
    );
  });

  it('says when a folder on the PATH was passed over as the workspace’s, as the home folder’s tools are', () => {
    const answer = locateExecutable({
      configured: undefined,
      environment: { PATH: '/home/u/.cargo/bin:/home/u/.local/bin:/usr/bin' },
      fallback: 'tool',
      isFile: files('/home/u/.cargo/bin/tool'),
      platform: 'linux',
      setting: SETTING,
      workspaceFolders: ['/home/u'],
    });

    assert.ok('reason' in answer);
    assert.match(answer.reason, /^tool was not found on the PATH outside the workspace/u);
    assert.match(answer.reason, /2 folders on the PATH were passed over/u);
    assert.match(answer.reason, /home folder/u);
    assert.match(answer.reason, /topMarksExample\.programPath/u);

    const plain = locateExecutable({
      configured: undefined,
      environment: { PATH: '/usr/bin' },
      fallback: 'tool',
      isFile: files(),
      platform: 'linux',
      setting: SETTING,
      workspaceFolders: ['/home/u'],
    });

    assert.ok('reason' in plain);
    assert.equal(plain.reason, 'tool was not found on the PATH. Set topMarksExample.programPath.');
  });

  it('never finds a program in the folder a relative PATH entry names, which is the project', () => {
    const answer = locateExecutable({
      workspaceFolders: [],
      configured: undefined,
      environment: { PATH: '.:bin::/usr/bin' },
      fallback: 'tool',
      isFile: files('./tool', 'bin/tool', 'tool'),
      platform: 'linux',
      setting: SETTING,
    });

    assert.ok('reason' in answer);
    assert.match(answer.reason, /PATH/u);
    assert.match(answer.reason, /topMarksExample\.programPath/u);
  });

  it('tries only the extensions the caller says a program may have', () => {
    const lookup = {
      environment: { PATH: 'C:\\Tools' },
      isFile: files('C:\\Tools\\tool.bat', 'C:\\Tools\\tool.cmd'),
      platform: 'win32' as const,
    };

    assert.equal(
      findOnPath('tool', { workspaceFolders: [], ...lookup, windowsExtensions: ['.com', '.exe'] }),
      undefined,
    );
    assert.equal(findOnPath('tool', { ...lookup, workspaceFolders: [] }), 'C:\\Tools\\tool.bat');
  });

  it('uses an absolute path as written, without asking whether it exists', () => {
    assert.deepEqual(
      locateExecutable({
        workspaceFolders: [],
        configured: ' /opt/tool/bin/tool ',
        environment: {},
        fallback: 'tool',
        isFile: () => false,
        platform: 'linux',
        setting: SETTING,
      }),
      { executable: '/opt/tool/bin/tool' },
    );
  });

  it('refuses a relative path rather than looking it up', () => {
    const answer = locateExecutable({
      workspaceFolders: [],
      configured: 'tools/tool',
      environment: { PATH: '/usr/bin' },
      fallback: 'tool',
      isFile: () => true,
      platform: 'linux',
      setting: SETTING,
    });

    assert.ok('reason' in answer);
    assert.match(answer.reason, /absolute path/u);
  });
});

describe('findOnPath in a workspace', () => {
  it('skips an absolute entry inside the project or any workspace folder, by name', () => {
    const lookup = {
      environment: { PATH: '/repo/tools/bin:/repo/app:/other/bin:/usr/bin' },
      isFile: files('/repo/tools/bin/tool', '/repo/app/tool', '/other/bin/tool', '/usr/bin/tool'),
      platform: 'linux' as const,
    };

    assert.equal(findOnPath('tool', { ...lookup, workspaceFolders: [] }), '/repo/tools/bin/tool');
    assert.equal(
      findOnPath('tool', { ...lookup, workspaceFolders: ['/repo', '/other'] }),
      '/usr/bin/tool',
    );
    // Windows does not tell case apart.
    assert.equal(
      findOnPath('tool', {
        environment: { Path: 'C:\\Repo\\Tools;C:\\Windows' },
        isFile: files('C:\\Repo\\Tools\\tool.exe', 'C:\\Windows\\tool.exe'),
        platform: 'win32',
        workspaceFolders: ['c:\\repo'],
      }),
      'C:\\Windows\\tool.exe',
    );
  });

  it('skips an entry that reaches a workspace folder through a link', function () {
    const root = mkdtempSync(path.join(tmpdir(), 'top marks find '));

    try {
      const workspace = path.join(root, 'repo');
      const tools = path.join(workspace, 'tools');

      mkdirSync(tools, { recursive: true });
      linkOrSkip(this, tools, path.join(root, 'linked-tools'), 'dir');

      assert.equal(
        findOnPath('tool', {
          environment: { PATH: path.join(root, 'linked-tools') },
          isFile: () => true,
          platform: process.platform,
          workspaceFolders: [workspace],
        }),
        undefined,
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it('is what locateExecutable looks a bare name up with', () => {
    assert.deepEqual(
      locateExecutable({
        configured: undefined,
        environment: { PATH: '/repo/bin:/usr/bin' },
        fallback: 'tool',
        isFile: files('/repo/bin/tool', '/usr/bin/tool'),
        platform: 'linux',
        setting: SETTING,
        workspaceFolders: ['/repo'],
      }),
      { executable: '/usr/bin/tool' },
    );
  });
});

describe('findOnPath and the name of the variable', () => {
  it('reads only PATH outside Windows, and any spelling on Windows', () => {
    const lookup = (
      environment: NodeJS.ProcessEnv,
      platform: NodeJS.Platform,
    ): string | undefined =>
      findOnPath('tool', {
        environment,
        isFile: files('/opt/bin/tool', '/usr/bin/tool', String.raw`C:\Tools\tool.exe`),
        platform,
        workspaceFolders: [],
      });

    assert.equal(lookup({ Path: '/opt/bin', PATH: '/usr/bin' }, 'linux'), '/usr/bin/tool');
    assert.equal(lookup({ path: '/opt/bin' }, 'darwin'), undefined);
    assert.equal(lookup({ Path: String.raw`C:\Tools` }, 'win32'), String.raw`C:\Tools\tool.exe`);
  });
});

describe('findOnPath and the form of an entry', () => {
  it('looks only where the entry it judged points, and in no entry it cannot judge', () => {
    // A POSIX lookup neither trims nor unquotes: these are folders of the project.
    assert.equal(
      findOnPath('tool', {
        environment: { PATH: ' /usr/bin:"/usr/bin"' },
        isFile: files('/usr/bin/tool'),
        platform: 'linux',
        workspaceFolders: [],
      }),
      undefined,
    );
    assert.equal(
      findOnPath('tool', {
        environment: { PATH: '/opt/x/../bin/' },
        isFile: files('/opt/bin/tool'),
        platform: 'linux',
        workspaceFolders: [],
      }),
      '/opt/bin/tool',
    );
    assert.equal(
      findOnPath('tool', {
        environment: { Path: String.raw`C:\ws"\bin;\tools` },
        isFile: () => true,
        platform: 'win32',
        workspaceFolders: [],
      }),
      undefined,
    );
  });
});
