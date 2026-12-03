import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ToolEnvironment } from '../../extension/pathEntries';
import { linkOrSkip } from './links';

/**
 * The environment a manager starts a tool with, from the user's own `base`, run in `cwd` with
 * `workspaceFolders` open.
 */
export type ToolPathFilter = (
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
  workspaceFolders: readonly string[],
) => ToolEnvironment | Promise<ToolEnvironment>;

/**
 * The cases the family's `PATH` rule is held to (`src/family/extension/pathEntries.ts`): no
 * relative or empty entry, and none inside the project or any workspace folder, by name or once
 * links are resolved. The family's own tests run them on the rule, and each manager that gives a
 * tool a `PATH` runs them through its own code, so that a manager which stops using the rule, or
 * stops handing it the workspace folders, fails them. `program` names the tool the filter stands
 * guard for, for the test titles.
 */
export function itGivesNoPathEntryInTheWorkspace(program: string, filter: ToolPathFilter): void {
  const run = async (...args: Parameters<ToolPathFilter>): Promise<NodeJS.ProcessEnv> => {
    const result = await filter(...args);

    assert.ok('env' in result, 'reason' in result ? result.reason : '');

    return result.env;
  };

  it(`gives no PATH entry that is relative, empty or in the project, where ${program} is looked up`, async () => {
    assert.equal(
      (
        await run(
          {
            PATH: '.:/usr/bin::bin:/ws/app/tools:/ws/app/..git:/ws/app:/ws/application:/opt/git/bin:',
          },
          'linux',
          '/ws/app',
          [],
        )
      ).PATH,
      '/usr/bin:/ws/application:/opt/git/bin',
    );
    // Windows names the variable as it likes, and does not tell case apart.
    assert.equal(
      (
        await run(
          { Path: String.raw`.;C:\Windows;;tools;C:\WS\App\bin;"C:\Program Files\Git\cmd"` },
          'win32',
          String.raw`c:\ws\app`,
          [],
        )
      ).Path,
      String.raw`C:\Windows;C:\Program Files\Git\cmd`,
    );
  });

  it(`passes on each PATH entry exactly as it was judged, and drops one that cannot be (${program})`, async () => {
    // POSIX neither trims nor unquotes, so a space or a quote makes an entry relative: the project.
    // What is kept is normalised, which is the place the tool will look.
    assert.equal(
      (
        await run(
          { PATH: ' /usr/bin:"/usr/bin":/usr/local//bin/:/opt/x/../y:/usr/bin ' },
          'linux',
          '/ws/app',
          [],
        )
      ).PATH,
      '/usr/local/bin:/opt/y:/usr/bin ',
    );
    // Windows: a quote left once a wrapping pair is taken off, a root with no drive (resolved on
    // whichever drive the tool runs on) and a device path are dropped.
    assert.equal(
      (
        await run(
          {
            Path: String.raw`C:\ws"\app\bin;\tools\bin;\\?\C:\x;\\.\pipe\x;C:\Windows\System32\; "C:\Windows" `,
          },
          'win32',
          String.raw`c:\ws\app`,
          [],
        )
      ).Path,
      String.raw`C:\Windows\System32;C:\Windows`,
    );
  });

  it(`drops a Windows PATH entry with a part that ends in a period or a space (${program})`, async () => {
    // Windows takes one period or space off the end of each part of a path, so `app.` is opened as
    // `app`, the workspace, while it is judged as another name. It cannot be judged in the form the
    // tool will read, so it is dropped, as an entry that still holds a quote is.
    assert.equal(
      (
        await run(
          {
            Path: String.raw`C:\ws\app.\bin;C:\ws.\app\bin;C:\ws\app \bin;C:\Tools.\bin;C:\Windows;C:\a.b\bin`,
          },
          'win32',
          String.raw`c:\ws\app`,
          [],
        )
      ).Path,
      String.raw`C:\Windows;C:\a.b\bin`,
    );
    // Elsewhere a period or a space at the end of a name is part of it.
    assert.equal(
      (await run({ PATH: '/opt/tools./bin:/usr/bin' }, 'linux', '/ws/app', [])).PATH,
      '/opt/tools./bin:/usr/bin',
    );
  });

  it(`gives no PATH entry inside any workspace folder, by name, not only the project’s (${program})`, async () => {
    assert.equal(
      (
        await run({ PATH: '/repo/tools/bin:/usr/bin:/other/bin:/REPO/x' }, 'linux', '/repo/app', [
          '/repo',
          '/other',
        ])
      ).PATH,
      '/usr/bin:/REPO/x',
    );
    assert.equal(
      (
        await run(
          { Path: String.raw`C:\Repo\Tools;C:\Windows` },
          'win32',
          String.raw`c:\repo\app`,
          [String.raw`c:\repo`],
        )
      ).Path,
      String.raw`C:\Windows`,
    );
  });

  it(`judges an entry by the folder it names: after \`..\`, on another drive, or on a share (${program})`, async () => {
    assert.equal(
      (
        await run(
          { PATH: '/usr/../ws/app/bin:/ws/app/../lib/bin:/usr/bin' },
          'linux',
          '/ws/app',
          [],
        )
      ).PATH,
      '/ws/lib/bin:/usr/bin',
    );
    // A drive is part of the folder's name: the same path on another drive is outside.
    assert.equal(
      (
        await run(
          { Path: String.raw`D:\ws\app\bin;C:\WS\App\Bin;C:\Windows\..\ws\app` },
          'win32',
          String.raw`c:\ws\app`,
          [],
        )
      ).Path,
      String.raw`D:\ws\app\bin`,
    );
    // A network share, in any case, and a folder beside the workspace on it. The host is this
    // machine's own name: on Windows each entry's real folder is asked for, and a host that does
    // not answer makes Windows wait for its network timeout.
    assert.equal(
      (
        await run(
          { Path: String.raw`\\LOCALHOST\Share\Repo\bin;\\localhost\share\other\bin;C:\Windows` },
          'win32',
          String.raw`\\localhost\share\repo\app`,
          [String.raw`\\localhost\share\repo`],
        )
      ).Path,
      String.raw`\\localhost\share\other\bin;C:\Windows`,
    );
  });

  it(`gives no PATH entry that reaches a workspace folder through a link, or is one (${program})`, async function () {
    const root = mkdtempSync(path.join(tmpdir(), 'top marks path '));

    try {
      const workspace = path.join(root, 'repo');
      const project = path.join(workspace, 'app');
      const tools = path.join(workspace, 'tools', 'bin');
      const outside = path.join(root, 'usr', 'bin');

      mkdirSync(project, { recursive: true });
      mkdirSync(tools, { recursive: true });
      mkdirSync(outside, { recursive: true });
      // A link outside the workspace to a folder inside it, and a workspace reached by a link.
      linkOrSkip(this, tools, path.join(root, 'linked-tools'), 'dir');
      linkOrSkip(this, workspace, path.join(root, 'linked-repo'), 'dir');

      const entries = [
        path.join(root, 'linked-tools'),
        outside,
        path.join(root, 'linked-repo', 'tools', 'bin'),
        path.join(root, 'linked-repo', 'not-made-yet'),
        // The system follows the link before `..`, so this is a folder of the workspace unless it
        // is passed on as it was judged, without the `..`.
        [root, 'linked-tools', '..', 'elsewhere'].join(path.sep),
      ];
      const env = await run({ PATH: entries.join(path.delimiter) }, process.platform, project, [
        workspace,
      ]);

      assert.equal(env.PATH, [outside, path.join(root, 'elsewhere')].join(path.delimiter));
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it(`takes only the variable named exactly PATH for the PATH outside Windows (${program})`, async () => {
    // Elsewhere than Windows, `Path` and `path` are other variables: neither filtered nor counted.
    const env = await run(
      { PATH: '/usr/bin:/ws/app/bin', Path: '.', path: '' },
      'linux',
      '/ws/app',
      [],
    );

    assert.equal(env.PATH, '/usr/bin');
    assert.ok(env.Path === undefined || env.Path === '.', String(env.Path));
    assert.ok(env.path === undefined || env.path === '', String(env.path));

    // With `Path` alone there is no PATH, which is refused, not passed as if it were one.
    const result = await filter({ Path: '/usr/bin' }, 'linux', '/ws/app', []);

    assert.ok('reason' in result);
  });

  it(`starts nothing when no PATH entry is left, which is read as the project (${program})`, async () => {
    for (const [base, platform, cwd, folders] of [
      [{ PATH: '.:/ws/app/bin:' }, 'linux', '/ws/app', []],
      // A committed `.code-workspace` can list the root of the disk.
      [{ PATH: '/usr/bin:/bin' }, 'linux', '/ws/app', ['/']],
      // With no PATH, Python's lookup falls back to one that begins with the current directory.
      [{ HOME: '/home/u' }, 'linux', '/ws/app', []],
      [{ Path: String.raw`C:\WS\App\bin;tools` }, 'win32', String.raw`c:\ws\app`, []],
      // Windows can hold two spellings; one left empty is one the child may be given.
      [
        { PATH: String.raw`C:\Windows`, Path: String.raw`C:\ws\app\bin` },
        'win32',
        String.raw`c:\ws\app`,
        [],
      ],
    ] as const) {
      const result = await filter(base, platform, cwd, folders);

      assert.ok('reason' in result, JSON.stringify(base));
      assert.match(result.reason, /PATH/u);
    }
  });
}

/**
 * A workspace as VS Code gives it, holding `folders` on this disk and one folder of another scheme
 * whose path is `/`, the root of the disk: a `workspace…Runner` that took it for a local folder
 * would drop every `PATH` entry and start nothing.
 */
export function workspaceWith(...folders: string[]): {
  readonly workspaceFolders: readonly { readonly uri: { fsPath: string; scheme: string } }[];
} {
  return {
    workspaceFolders: [
      ...folders.map((fsPath) => ({ uri: { fsPath, scheme: 'file' } })),
      { uri: { fsPath: '/', scheme: 'x-any' } },
    ],
  };
}
