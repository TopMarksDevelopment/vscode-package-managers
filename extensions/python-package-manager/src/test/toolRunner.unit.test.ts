import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { itGivesNoPathEntryInTheWorkspace } from '../../../../src/family/test/support/pathEntries';
import {
  clearPoetryRuns,
  createToolRunner,
  pythonForUv,
  runEnvironment,
  toolEnvironment,
  versionProbe,
  workspaceToolRunner,
} from '../extension/toolRunner';

/** uv's project environment in these tests: never made, as the extension's is not. */
const NEVER_MADE = (): Promise<string> =>
  Promise.resolve(path.join(tmpdir(), 'top-marks-never-made'));

describe('toolEnvironment', () => {
  it('gives Poetry an empty password for each name withheld, over the user’s own', () => {
    const env = toolEnvironment(
      { POETRY_HTTP_BASIC_CORP_PASSWORD: 'hunter2-PLANTED', PATH: '/bin' },
      'linux',
      undefined,
      ['corp', 'my-repo'],
    );

    assert.equal(env.POETRY_HTTP_BASIC_CORP_PASSWORD, '');
    assert.equal(env.POETRY_HTTP_BASIC_MY_REPO_PASSWORD, '');
    assert.equal(
      toolEnvironment({ PATH: '/bin' }, 'linux').POETRY_HTTP_BASIC_CORP_PASSWORD,
      undefined,
    );
  });

  it('gives Poetry no client certificate for each name withheld, over the user’s own', () => {
    const env = toolEnvironment(
      { PATH: '/bin', POETRY_CERTIFICATES_CORP_CLIENT_CERT: '/home/u/PLANTED-client.pem' },
      'linux',
      undefined,
      ['corp', 'my-repo'],
    );

    assert.equal(env.POETRY_CERTIFICATES_CORP_CLIENT_CERT, '');
    assert.equal(env.POETRY_CERTIFICATES_MY_REPO_CLIENT_CERT, '');
    // The certificates a host is checked against are not sent, so they are left alone.
    assert.equal(env.POETRY_CERTIFICATES_CORP_CERT, undefined);
    assert.equal(
      toolEnvironment({ PATH: '/bin' }, 'linux').POETRY_CERTIFICATES_CORP_CLIENT_CERT,
      undefined,
    );
  });

  it('also empties the spelling an older Poetry 2 reads for a name with a dot', () => {
    // Poetry 2.4.3 keeps the `.` (`POETRY_HTTP_BASIC_A.B_PASSWORD`); an older Poetry 2 split the
    // setting's name at every `.`, so it read `a.b`'s password from `POETRY_HTTP_BASIC_A_B_PASSWORD`.
    const env = toolEnvironment(
      {
        PATH: '/bin',
        'POETRY_CERTIFICATES_A.B_CLIENT_CERT': '/home/u/PLANTED-a-dot-b.pem',
        POETRY_CERTIFICATES_A_B_CLIENT_CERT: '/home/u/PLANTED-a-b.pem',
        'POETRY_HTTP_BASIC_A.B_PASSWORD': 'hunter2-PLANTED',
        POETRY_HTTP_BASIC_A_B_PASSWORD: 'hunter2-PLANTED',
        POETRY_HTTP_BASIC_MY_REPO_X_PASSWORD: 'hunter2-PLANTED',
      },
      'linux',
      undefined,
      ['a.b', 'My-repo.x', 'corp'],
    );

    for (const name of ['A.B', 'A_B', 'MY_REPO.X', 'MY_REPO_X']) {
      assert.equal(env[`POETRY_HTTP_BASIC_${name}_PASSWORD`], '', name);
      assert.equal(env[`POETRY_CERTIFICATES_${name}_CLIENT_CERT`], '', name);
    }

    assert.doesNotMatch(JSON.stringify(env), /PLANTED/u);
    // A name without a dot has one spelling, and nothing else is set for it.
    assert.deepEqual(
      Object.keys(env)
        .filter((name) => name.includes('CORP'))
        .sort(),
      ['POETRY_CERTIFICATES_CORP_CLIENT_CERT', 'POETRY_HTTP_BASIC_CORP_PASSWORD'],
    );
  });

  it('drops another case’s spelling of a withheld Poetry variable on Windows, so only the empty one is there', () => {
    // Windows reads a name in any case; which of two spellings a child is given would be Node.js's
    // choice, so the environment holds only the empty one.
    const env = toolEnvironment(
      {
        Path: 'C:\\Windows',
        'Poetry_Certificates_A.B_Client_Cert': 'C:\\Users\\u\\PLANTED-a-dot-b.pem',
        Poetry_Certificates_A_B_Client_Cert: 'C:\\Users\\u\\PLANTED-a-b.pem',
        'poetry_http_basic_a.b_password': 'hunter2-PLANTED',
        Poetry_Http_Basic_A_B_Password: 'hunter2-PLANTED',
        Poetry_Http_Basic_Corp_Password: 'hunter2-PLANTED',
        poetry_certificates_corp_client_cert: 'C:\\Users\\u\\PLANTED-corp.pem',
        // Not withheld: kept as the user spelled it.
        Poetry_Http_Basic_Other_Password: 'kept',
      },
      'win32',
      undefined,
      ['corp', 'a.b'],
    );

    assert.doesNotMatch(JSON.stringify(env), /PLANTED/u);
    assert.deepEqual(
      Object.entries(env)
        .filter(([name]) => /^poetry_(?:http_basic|certificates)_/iu.test(name))
        .sort(([a], [b]) => (a < b ? -1 : 1)),
      [
        ['POETRY_CERTIFICATES_A.B_CLIENT_CERT', ''],
        ['POETRY_CERTIFICATES_A_B_CLIENT_CERT', ''],
        ['POETRY_CERTIFICATES_CORP_CLIENT_CERT', ''],
        ['POETRY_HTTP_BASIC_A.B_PASSWORD', ''],
        ['POETRY_HTTP_BASIC_A_B_PASSWORD', ''],
        ['POETRY_HTTP_BASIC_CORP_PASSWORD', ''],
        ['Poetry_Http_Basic_Other_Password', 'kept'],
      ],
    );
  });

  it('keeps each tool on its side of the environment boundary, whatever the user’s own says', () => {
    const env = toolEnvironment(
      {
        PATH: '/bin',
        POETRY_KEYRING_ENABLED: 'true',
        POETRY_VIRTUALENVS_CREATE: 'true',
        POETRY_VIRTUALENVS_IN_PROJECT: 'true',
        POETRY_VIRTUALENVS_USE_POETRY_PYTHON: 'false',
        UV_INDEX_URL: 'https://mine.example/simple',
        UV_PYTHON_DOWNLOADS: 'automatic',
      },
      'linux',
    );

    assert.equal(env.UV_PYTHON_DOWNLOADS, 'never');
    assert.equal(env.POETRY_VIRTUALENVS_CREATE, 'false');
    // Poetry uses no `.venv` in the project, so it starts no interpreter a repository put there
    // (seen on Windows with Poetry 2.4.3).
    assert.equal(env.POETRY_VIRTUALENVS_IN_PROJECT, 'false');
    // Poetry takes its own interpreter, and never looks up `python` by name, which on Windows under
    // Python 3.10 or 3.11 searches the project's folder first (read in Poetry 2.4.3).
    assert.equal(env.POETRY_VIRTUALENVS_USE_POETRY_PYTHON, 'true');
    assert.equal(env.POETRY_KEYRING_ENABLED, 'false');
    assert.equal(env.NO_COLOR, '1');
    assert.equal(env.UV_NO_PROGRESS, '1');
    assert.equal(env.UV_INDEX_URL, 'https://mine.example/simple', 'the user’s own index is kept');
    assert.equal(env.NoDefaultCurrentDirectoryInExePath, undefined);
    assert.equal(toolEnvironment({}, 'win32').NoDefaultCurrentDirectoryInExePath, '1');
  });

  it('gives uv no user name or password for each name withheld, however the variable is spelled', () => {
    // Seen with uv 0.11.32: an empty variable still sends `:` as Basic credentials; with neither
    // variable there, uv sends none. The name is upper case with each other character as `_`.
    const env = toolEnvironment(
      {
        PATH: '/bin',
        UV_INDEX_CORP_PASSWORD: 'hunter2-PLANTED',
        UV_INDEX_CORP_USERNAME: 'alice',
        UV_INDEX_MY_REPO_X_PASSWORD: 'hunter2-PLANTED',
        UV_INDEX_OTHER_PASSWORD: 'kept',
        uv_index_corp_password: 'hunter2-PLANTED',
      },
      'linux',
      undefined,
      ['corp', 'My-repo.x'],
    );

    assert.deepEqual(
      Object.keys(env).filter((name) => /^uv_index_/iu.test(name)),
      ['UV_INDEX_OTHER_PASSWORD'],
    );
    assert.equal(env.UV_INDEX_OTHER_PASSWORD, 'kept');
  });

  it('gives the tools only the variables on its allow-list, never an unrelated secret', () => {
    const planted = {
      AWS_SECRET_ACCESS_KEY: 'PLANTED-S3CR3T',
      // One of each group of the design's left-out table that had none planted: the shell and CI,
      // Git, a platform's or library's switch, installing and environments, uv's own.
      CI: 'PLANTED-S3CR3T',
      GIT_SSL_NO_VERIFY: 'PLANTED-S3CR3T',
      SSLKEYLOGFILE: '/tmp/PLANTED-S3CR3T.keys',
      UV_INTERNAL__TEST_DIR: '/PLANTED-S3CR3T',
      UV_PROJECT_ENVIRONMENT: '/PLANTED-S3CR3T',
      GITHUB_TOKEN: 'PLANTED-S3CR3T',
      HF_TOKEN: 'PLANTED-S3CR3T',
      N37_TOKEN: 'PLANTED-S3CR3T',
      PIP_INDEX_URL: 'https://PLANTED-S3CR3T@mine.example/simple',
      POETRY_PYPI_TOKEN_PYPI: 'PLANTED-S3CR3T',
      // Settings of the resolution, which a lock made by the view leaves to the project.
      POETRY_SOLVER_LAZY_WHEEL: 'PLANTED-S3CR3T',
      PYTHONPATH: '/PLANTED-S3CR3T',
      SSH_AUTH_SOCK: '/tmp/PLANTED-S3CR3T',
      SSL_CLIENT_CERT: '/home/u/PLANTED-S3CR3T.pem',
      UV_API_KEY: 'PLANTED-S3CR3T',
      UV_CONSTRAINT: '/PLANTED-S3CR3T.txt',
      UV_EXCLUDE_NEWER: '2026-01-01-PLANTED-S3CR3T',
      UV_FIND_LINKS: 'https://PLANTED-S3CR3T.example/',
      UV_GITHUB_TOKEN: 'PLANTED-S3CR3T',
      UV_INDEX_STRATEGY: 'unsafe-best-match-PLANTED-S3CR3T',
      UV_PUBLISH_TOKEN: 'PLANTED-S3CR3T',
      VIRTUAL_ENV: '/PLANTED-S3CR3T',
      uv_index_url: 'https://PLANTED-S3CR3T.example/simple',
    };
    const kept = {
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      HOME: '/home/u',
      HTTPS_PROXY: 'http://proxy.example:3128',
      LANG: 'en_GB.UTF-8',
      LC_ALL: 'en_GB.UTF-8',
      NETRC: '/home/u/.netrc',
      PATH: '/usr/bin:/bin',
      POETRY_CACHE_DIR: '/home/u/.cache/poetry',
      POETRY_CERTIFICATES_CORP_CERT: '/etc/corp.pem',
      POETRY_CONFIG_DIR: '/home/u/.config/poetry',
      POETRY_HTTP_BASIC_CORP_PASSWORD: 'hunter2-kept',
      POETRY_HTTP_BASIC_CORP_USERNAME: 'alice',
      POETRY_REPOSITORIES_CORP_URL: 'https://corp.example/simple',
      REQUESTS_CA_BUNDLE: '/etc/ca.pem',
      SSL_CERT_DIR: '/etc/ssl/certs',
      SSL_CERT_FILE: '/etc/ssl/cert.pem',
      TMPDIR: '/tmp',
      UV_CACHE_DIR: '/home/u/.cache/uv',
      UV_CONFIG_FILE: '/home/u/uv.toml',
      UV_DEFAULT_INDEX: 'https://corp.example/simple',
      UV_INDEX_CORP_PASSWORD: 'hunter2-kept',
      UV_NATIVE_TLS: '1',
      XDG_CONFIG_HOME: '/home/u/.config',
      all_proxy: 'socks5://proxy.example:1080',
      http_proxy: 'http://proxy.example:3128',
      no_proxy: 'localhost',
    };
    const env = toolEnvironment({ ...planted, ...kept }, 'linux');

    assert.deepEqual(
      Object.keys(env).filter((name) => name in planted),
      [],
    );
    assert.doesNotMatch(JSON.stringify(env), /PLANTED|S3CR3T/u);

    for (const [name, value] of Object.entries(kept)) {
      assert.equal(env[name], value, name);
    }

    // Only the kept ones and what the runner sets itself, nothing else.
    assert.deepEqual(
      Object.keys(env)
        .filter((name) => !(name in kept))
        .sort(),
      [
        'NO_COLOR',
        'POETRY_KEYRING_ENABLED',
        'POETRY_SYSTEM_GIT_CLIENT',
        'POETRY_VIRTUALENVS_CREATE',
        'POETRY_VIRTUALENVS_IN_PROJECT',
        'POETRY_VIRTUALENVS_USE_POETRY_PYTHON',
        'UV_KEYRING_PROVIDER',
        'UV_NO_PROGRESS',
        'UV_PYTHON_DOWNLOADS',
      ],
    );
  });

  it('keeps what a process needs on Windows, in whatever case it is spelled, and nothing else', () => {
    const env = toolEnvironment(
      {
        AWS_SECRET_ACCESS_KEY: 'PLANTED-S3CR3T',
        APPDATA: 'C:\\Users\\u\\AppData\\Roaming',
        // Left out, though spelled in another case: Windows compares names in any case.
        Ssl_Client_Cert: 'C:\\Users\\u\\PLANTED-S3CR3T.pem',
        uv_index_strategy: 'unsafe-best-match-PLANTED-S3CR3T',
        // Withheld for `corp`: uv's removed in any case, Poetry's set empty.
        POETRY_HTTP_BASIC_CORP_PASSWORD: 'hunter2-PLANTED',
        Uv_Index_Corp_Password: 'hunter2-PLANTED',
        UV_INDEX_CORP_USERNAME: 'alice-PLANTED',
        ComSpec: 'C:\\Windows\\system32\\cmd.exe',
        LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
        PATHEXT: '.COM;.EXE',
        PROCESSOR_ARCHITECTURE: 'AMD64',
        Path: 'C:\\Windows\\system32',
        'ProgramFiles(x86)': 'C:\\Program Files (x86)',
        SystemRoot: 'C:\\Windows',
        TEMP: 'C:\\Users\\u\\AppData\\Local\\Temp',
        TMP: 'C:\\Users\\u\\AppData\\Local\\Temp',
        USERPROFILE: 'C:\\Users\\u',
        Uv_Index_Url: 'https://corp.example/simple',
        windir: 'C:\\Windows',
      },
      'win32',
      undefined,
      ['corp'],
    );

    assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
    assert.doesNotMatch(JSON.stringify(env), /PLANTED|S3CR3T/u);
    assert.equal(env.POETRY_HTTP_BASIC_CORP_PASSWORD, '');
    assert.deepEqual(
      Object.keys(env).filter((name) =>
        /^(?:ssl_client_cert|uv_index_strategy|uv_index_corp_\w+)$/iu.test(name),
      ),
      [],
    );
    assert.equal(env.SystemRoot, 'C:\\Windows');
    assert.equal(env.Path, 'C:\\Windows\\system32');
    assert.equal(env['ProgramFiles(x86)'], 'C:\\Program Files (x86)');
    assert.equal(env.Uv_Index_Url, 'https://corp.example/simple', 'Windows reads it in any case');

    for (const name of [
      'APPDATA',
      'ComSpec',
      'LOCALAPPDATA',
      'PATHEXT',
      'TEMP',
      'TMP',
      'USERPROFILE',
      'windir',
    ]) {
      assert.ok(env[name] !== undefined, name);
    }

    // What only Windows needs is not kept elsewhere.
    assert.equal(toolEnvironment({ SystemRoot: 'C:\\Windows' }, 'linux').SystemRoot, undefined);
    assert.equal(toolEnvironment({ USERPROFILE: '/home/u' }, 'darwin').USERPROFILE, undefined);
  });

  it('always runs Poetry with its own git client, whatever the user’s own environment says', () => {
    // A project's `poetry.toml` can set `system-git-client = true`, which would have Poetry run the
    // user's own `git` and its credential helpers; Poetry reads the variable before any file.
    assert.equal(
      toolEnvironment({ POETRY_SYSTEM_GIT_CLIENT: 'true' }, 'linux').POETRY_SYSTEM_GIT_CLIENT,
      'false',
    );
    assert.equal(toolEnvironment({}, 'win32').POETRY_SYSTEM_GIT_CLIENT, 'false');
  });

  it('turns both keyrings off unless it is handed the user’s own choice, and always says which', () => {
    const base = { POETRY_KEYRING_ENABLED: 'true', UV_KEYRING_PROVIDER: 'subprocess' };
    const off = toolEnvironment(base, 'linux');

    assert.deepEqual([off.POETRY_KEYRING_ENABLED, off.UV_KEYRING_PROVIDER], ['false', 'disabled']);

    const on = toolEnvironment({}, 'linux', { poetry: true, uv: 'subprocess' });

    assert.deepEqual([on.POETRY_KEYRING_ENABLED, on.UV_KEYRING_PROVIDER], ['true', 'subprocess']);

    // The user's own choice can be "no" for either, and what is passed is what is set.
    const mixed = toolEnvironment(base, 'linux', { poetry: false, uv: 'disabled' });

    assert.deepEqual(
      [mixed.POETRY_KEYRING_ENABLED, mixed.UV_KEYRING_PROVIDER],
      ['false', 'disabled'],
    );
  });
});

describe('runEnvironment', () => {
  // uv and Poetry start the `python` on the PATH, and uv the `keyring` with `useKeyring` on.
  itGivesNoPathEntryInTheWorkspace('python', (base, platform, cwd, workspaceFolders) =>
    runEnvironment(base, platform, cwd, workspaceFolders),
  );
});

(process.platform === 'win32' ? describe.skip : describe)('the tool runner', () => {
  let folder: string;
  let script: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'top marks python '));
    script = path.join(folder, 'uv');
    writeFileSync(
      script,
      '#!/bin/sh\necho "args=$*"\necho "cwd=$(pwd)"\necho "downloads=$UV_PYTHON_DOWNLOADS venv=$POETRY_VIRTUALENVS_CREATE keyring=$POETRY_KEYRING_ENABLED"\necho "secret=${AWS_SECRET_ACCESS_KEY:-none}"\n[ "$1" = fail ] && exit 3\nexit 0\n',
    );
    chmodSync(script, 0o755);
  });

  afterEach(() => rmSync(folder, { force: true, recursive: true }));

  it('runs the program it was given by full path, in the folder asked for, inside the boundary', async () => {
    const run = createToolRunner({
      neverMade: NEVER_MADE,
      workspaceFolders: () => [],
      environment: () => ({
        AWS_SECRET_ACCESS_KEY: 'PLANTED-S3CR3T',
        PATH: '/usr/bin:/bin',
        UV_PYTHON_DOWNLOADS: 'automatic',
      }),
    });
    const result = await run({ args: ['lock', '--', 'a b'], command: script }, folder);

    assert.equal(result.code, 0);
    assert.match(result.output, /args=lock -- a b/u);
    assert.match(result.output, /cwd=.*top marks python/u);
    assert.match(result.output, /downloads=never venv=false keyring=false/u);
    assert.match(result.output, /secret=none/u, 'the planted variable does not reach the process');
  });

  it('passes on the exit code, and never rejects for a program that is not there', async () => {
    const failing = createToolRunner({
      neverMade: NEVER_MADE,
      workspaceFolders: () => [],
      environment: () => ({ PATH: '/usr/bin:/bin' }),
    });

    assert.equal((await failing({ args: ['fail'], command: script }, folder)).code, 3);

    const missing = await createToolRunner({
      neverMade: NEVER_MADE,
      workspaceFolders: () => [],
    })({ args: [], command: path.join(folder, 'nope') }, folder);

    assert.notEqual(missing.code, 0);
    assert.match(missing.output, /ENOENT/u);
  });

  it('gives the tool no PATH entry in the project or a workspace folder', async () => {
    writeFileSync(script, '#!/bin/sh\necho "path=$PATH"\n');
    chmodSync(script, 0o755);

    const workspace = path.join(folder, 'repo');
    const project = path.join(workspace, 'app');

    mkdirSync(project, { recursive: true });

    const run = createToolRunner({
      neverMade: NEVER_MADE,
      environment: () => ({
        PATH: ['.', '.venv/bin', path.join(workspace, 'bin'), project, '/usr/bin'].join(':'),
      }),
      workspaceFolders: () => [workspace],
    });
    const result = await run({ args: [], command: script }, project);

    assert.equal(result.code, 0);
    assert.match(result.output, /^path=\/usr\/bin$/mu);
  });

  it('starts nothing when no PATH entry outside the workspace is left', async () => {
    const result = await createToolRunner({
      neverMade: NEVER_MADE,
      workspaceFolders: () => [],
      environment: () => ({ PATH: '.:bin:' }),
    })({ args: [], command: script }, folder);

    assert.equal(result.code, 1);
    assert.match(result.output, /Nothing was run: no folder on the PATH/u);
    assert.doesNotMatch(result.output, /args=/u, 'the program was not started');
  });

  it('is handed the workspace’s folders on this disk at each run, by the runner the extension builds', async () => {
    writeFileSync(script, '#!/bin/sh\necho "path=$PATH"\n');
    chmodSync(script, 0o755);

    const workspace = path.join(folder, 'repo');
    const outside = path.join(folder, 'elsewhere');
    const folders: { uri: { fsPath: string; scheme: string } }[] = [];
    const run = workspaceToolRunner(
      { workspaceFolders: folders },
      {
        environment: () => ({ PATH: [path.join(workspace, 'bin'), outside].join(':') }),
        neverMade: NEVER_MADE,
      },
    );

    mkdirSync(workspace, { recursive: true });

    // The folder is opened after the runner was made, and is read when it runs.
    folders.push({ uri: { fsPath: workspace, scheme: 'file' } });
    // A folder of another scheme names no place on this disk: taken for one, `/` would drop all.
    folders.push({ uri: { fsPath: '/', scheme: 'x-any' } });

    // Run elsewhere, so only the workspace folder handed in can drop its entry.
    const project = path.join(folder, 'project');

    mkdirSync(project);

    const result = await run({ args: [], command: script }, project);

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, new RegExp(`^path=${outside}$`, 'mu'));
  });

  it('asks a tool its version through the runner it is given, in the folder it is given', async () => {
    const asked: [string, string][] = [];
    const probe = versionProbe(
      (invocation, cwd) => {
        asked.push([[invocation.command, ...invocation.args].join(' '), cwd]);
        return Promise.resolve({ code: 0, output: 'uv 0.11.32' });
      },
      () => Promise.resolve('/storage'),
    );

    assert.deepEqual(await probe('/usr/bin/uv'), { code: 0, output: 'uv 0.11.32' });
    assert.deepEqual(asked, [['/usr/bin/uv --version', '/storage']]);
  });

  // Seen on Windows): uv starts the project's own `.venv` interpreter, and one a `.python-version`
  // names by path. With a project environment that does not exist, outside the workspace, and
  // `--python` with an interpreter found outside it, it starts neither.
  describe('which Python uv is given', () => {
    let outside: string;
    let project: string;
    let python: string;

    beforeEach(() => {
      writeFileSync(
        script,
        '#!/bin/sh\necho "args=$*"\necho "environment=${UV_PROJECT_ENVIRONMENT:-none}"\n',
      );
      chmodSync(script, 0o755);
      outside = path.join(folder, 'bin');
      // Run in a folder of its own, so the PATH entry outside it is kept.
      project = path.join(folder, 'project');
      mkdirSync(project);
      python = path.join(outside, 'python3');
      mkdirSync(outside);
      writeFileSync(python, '#!/bin/sh\nexit 0\n');
      chmodSync(python, 0o755);
    });

    const runner = (
      PATH: string,
      workspaceFolders: readonly string[] = [],
      neverMade = path.join(folder, 'storage', 'never-made'),
      poetryRuns = path.join(folder, 'storage', 'poetry-runs'),
    ): ReturnType<typeof createToolRunner> =>
      createToolRunner({
        environment: () => ({ PATH, UV_PROJECT_ENVIRONMENT: '.venv' }),
        neverMade: () => Promise.resolve(neverMade),
        poetryRuns: () => Promise.resolve(poetryRuns),
        workspaceFolders: () => workspaceFolders,
      });

    it('gives uv --python with the full path of the python found outside the workspace, and a project environment that does not exist', async () => {
      const workspace = path.join(folder, 'repo');

      mkdirSync(path.join(workspace, 'bin'), { recursive: true });
      writeFileSync(path.join(workspace, 'bin', 'python3'), '#!/bin/sh\nexit 0\n');
      chmodSync(path.join(workspace, 'bin', 'python3'), 0o755);

      const result = await runner([path.join(workspace, 'bin'), outside].join(':'), [workspace])(
        { args: ['lock', '--no-build'], command: script, tool: 'uv' },
        workspace,
      );

      assert.equal(result.code, 0, result.output);
      assert.match(result.output, new RegExp(`^args=lock --python ${python} --no-build$`, 'mu'));
      assert.match(
        result.output,
        new RegExp(
          `^environment=${path.join(folder, 'storage', 'never-made', 'uv-project-environment')}$`,
          'mu',
        ),
      );
    });

    it('starts nothing for uv when no python is found outside the workspace', async () => {
      const result = await runner('/nowhere-at-all')(
        { args: ['lock'], command: script, tool: 'uv' },
        project,
      );

      assert.equal(result.code, 1);
      assert.match(result.output, /^Nothing was run: no python3 or python was found on the PATH/u);
      assert.doesNotMatch(result.output, /args=/u, 'uv was not started');
    });

    // A project's `poetry.toml` can name where Poetry looks for its own Pythons and keeps its
    // environments, and Poetry starts a Python it finds there. Every run is given both, under the
    // folder that is never made.
    it('gives every run Poetry’s Python and environment folders under the folder never made', async () => {
      writeFileSync(
        script,
        '#!/bin/sh\necho "python=${POETRY_PYTHON_INSTALLATION_DIR:-none}"\necho "virtualenvs=${POETRY_VIRTUALENVS_PATH:-none}"\n',
      );
      chmodSync(script, 0o755);

      const never = path.join(folder, 'storage', 'never-made');
      const runs = path.join(folder, 'storage', 'poetry-runs');

      for (const invocation of [
        { args: ['lock'], command: script, tool: 'poetry' as const },
        { args: ['--version'], command: script },
      ]) {
        const result = await runner(outside)(invocation, project);

        assert.equal(result.code, 0, result.output);
        assert.match(
          result.output,
          new RegExp(`^python=${path.join(never, 'poetry-python')}$`, 'mu'),
        );
        // A project's run makes its environment in a folder of its own (see the next test); the
        // version probe makes none, and is pointed at the folder never made.
        assert.match(
          result.output,
          invocation.tool === 'poetry'
            ? new RegExp(
                `^virtualenvs=${runs}${path.sep}run-[^${path.sep}]+${path.sep}virtualenvs$`,
                'mu',
              )
            : new RegExp(`^virtualenvs=${path.join(never, 'poetry-virtualenvs')}$`, 'mu'),
        );
      }
    });

    // Seen with Poetry 2.4.3 on CI, and read in its `provider.py` and `vcs/git/backend.py`: Poetry
    // clones a git dependency into `<environment>/src/<name>`. With no environment of its own made,
    // that was its interpreter's prefix (`/usr`): refused to a user who is not root, and written
    // into the interpreter's own folders by one who can. Each run of a project's is given an
    // environment in a new folder of its own, which it may make, and which is removed when the run
    // ends.
    describe('the environment each Poetry run of a project is given', () => {
      const reporting =
        '#!/bin/sh\n' +
        'echo "create=$POETRY_VIRTUALENVS_CREATE"\n' +
        'echo "virtualenvs=$POETRY_VIRTUALENVS_PATH"\n' +
        'echo "in-project=$POETRY_VIRTUALENVS_IN_PROJECT"\n' +
        'echo "no-pip=$POETRY_VIRTUALENVS_OPTIONS_NO_PIP"\n' +
        'echo "system-site-packages=$POETRY_VIRTUALENVS_OPTIONS_SYSTEM_SITE_PACKAGES"\n';
      const making = `${reporting}/bin/mkdir -p "$POETRY_VIRTUALENVS_PATH/app/src/repo" && echo made\n`;
      const said = (output: string, name: string): string | undefined =>
        new RegExp(`^${name}=(.*)$`, 'mu').exec(output)?.[1];

      it('is a new folder under the extension’s own, which Poetry may make, and is gone when the run ends', async () => {
        writeFileSync(script, making);
        chmodSync(script, 0o755);

        const runs = path.join(folder, 'storage', 'poetry-runs');
        const first = await runner(outside)(
          { args: ['lock'], command: script, tool: 'poetry' },
          project,
        );
        const second = await runner(outside)(
          { args: ['lock'], command: script, tool: 'poetry' },
          project,
        );

        for (const result of [first, second]) {
          assert.equal(result.code, 0, result.output);
          assert.equal(said(result.output, 'create'), 'true');
          assert.equal(said(result.output, 'in-project'), 'false');
          // Poetry's own default of no-pip is false, and a user's own configuration may set
          // system-site-packages; the variables are read before either (config.py).
          assert.equal(said(result.output, 'no-pip'), 'true');
          assert.equal(said(result.output, 'system-site-packages'), 'false');
          assert.match(result.output, /^made$/mu, 'Poetry could write in it');
          assert.equal(
            path.dirname(path.dirname(said(result.output, 'virtualenvs') ?? '')),
            runs,
            result.output,
          );
        }
        assert.notEqual(said(first.output, 'virtualenvs'), said(second.output, 'virtualenvs'));
        assert.equal(existsSync(path.dirname(said(first.output, 'virtualenvs') ?? '')), false);
        assert.deepEqual(readdirSync(runs), [], 'each run’s folder is removed');
      });

      it('is removed when Poetry fails too', async () => {
        writeFileSync(script, `${making}exit 3\n`);
        chmodSync(script, 0o755);

        const result = await runner(outside)(
          { args: ['lock'], command: script, tool: 'poetry' },
          project,
        );

        assert.equal(result.code, 3, result.output);
        assert.deepEqual(readdirSync(path.join(folder, 'storage', 'poetry-runs')), []);
      });

      it('is not given to the version probe or to uv, which make no environment', async () => {
        writeFileSync(script, reporting);
        chmodSync(script, 0o755);

        for (const invocation of [
          { args: ['--version'], command: script },
          { args: ['lock'], command: script, tool: 'uv' as const },
        ]) {
          const result = await runner(outside)(invocation, project);

          assert.equal(said(result.output, 'create'), 'false', result.output);
        }
        assert.equal(existsSync(path.join(folder, 'storage', 'poetry-runs')), false);
      });
    });

    it('starts nothing for uv when the project environment it is given exists', async () => {
      const result = await runner(
        outside,
        [],
        outside,
      )({ args: ['lock'], command: script, tool: 'uv' }, project);

      assert.equal(result.code, 1);
      assert.match(result.output, /^Nothing was run: .* exists/u);
      assert.doesNotMatch(result.output, /args=/u, 'uv was not started');

      const poetry = await runner(
        outside,
        [],
        outside,
      )({ args: ['lock'], command: script, tool: 'poetry' }, project);

      assert.equal(poetry.code, 1);
      assert.match(poetry.output, /^Nothing was run: .* exists/u, 'nor Poetry');
    });

    it('adds no --python where no uv command is run, as for a version or Poetry', async () => {
      for (const invocation of [
        { args: ['--version'], command: script },
        { args: ['lock'], command: script, tool: 'poetry' as const },
      ]) {
        const result = await runner(outside)(invocation, project);

        assert.equal(result.code, 0, result.output);
        assert.match(result.output, new RegExp(`^args=${invocation.args.join(' ')}$`, 'mu'));
      }
    });
  });

  it('starts nothing by a bare name, which a folder on the PATH or the project could answer', async () => {
    writeFileSync(path.join(folder, 'marker.sh'), '#!/bin/sh\ntouch ran\n');
    chmodSync(path.join(folder, 'marker.sh'), 0o755);

    for (const command of ['uv', './marker.sh', 'marker.sh']) {
      const result = await createToolRunner({
        neverMade: NEVER_MADE,
        workspaceFolders: () => [],
        environment: () => ({ PATH: folder }),
      })({ args: [], command }, folder);

      assert.equal(result.code, 1);
      assert.match(result.output, /full path/u);
    }
  });
});

// On Windows the python handed to uv is looked up as the tools are, `.exe` only, and `python`
// first: `pyenv-win` puts `python.bat` on the PATH, which uv could only start through a `cmd.exe`
// of its own choosing, and on a stock Windows `python3.exe` is the Microsoft Store's alias. A run's
// own folder is removed when the run ends, but not if the extension host is killed during it. At
// start-up the folders left by a host that is no longer running are removed; another window's run
// in progress, whose host still runs, is left alone.
describe('clearPoetryRuns', () => {
  let runs: string;

  beforeEach(() => {
    runs = mkdtempSync(path.join(tmpdir(), 'top marks poetry runs '));
  });

  afterEach(() => {
    rmSync(runs, { force: true, recursive: true });
  });

  it('removes the run folders of hosts that no longer run, and keeps the others', async () => {
    for (const name of [
      'run-111-aaaaaa',
      'run-222-bbbbbb',
      'run-111-cccccc',
      'notes',
      'run-x-dddddd',
    ]) {
      mkdirSync(path.join(runs, name, 'virtualenvs', 'app'), { recursive: true });
    }

    await clearPoetryRuns(runs, (pid) => pid === 222);

    assert.deepEqual(readdirSync(runs).sort(), ['notes', 'run-222-bbbbbb', 'run-x-dddddd']);
  });

  it('does nothing, and does not fail, where there is no folder', async () => {
    await clearPoetryRuns(path.join(runs, 'missing'), () => false);

    assert.equal(existsSync(path.join(runs, 'missing')), false);
  });

  // A shell script stands for Poetry, as in the tool runner's tests, which Windows cannot start.
  (process.platform === 'win32' ? it.skip : it)(
    'names each run’s folder after this host, so a later start-up knows whose it is',
    async () => {
      const bin = path.join(runs, 'bin');
      const fake = path.join(bin, 'poetry');
      const seen = path.join(runs, 'seen');

      const project = path.join(runs, 'project');

      mkdirSync(bin);
      mkdirSync(project);
      writeFileSync(fake, `#!/bin/sh\necho "$POETRY_VIRTUALENVS_PATH" > "${seen}"\n`);
      chmodSync(fake, 0o755);

      const result = await createToolRunner({
        environment: () => ({ PATH: bin }),
        neverMade: () => Promise.resolve(path.join(runs, 'never-made')),
        poetryRuns: () => Promise.resolve(path.join(runs, 'poetry-runs')),
        workspaceFolders: () => [],
      })({ args: ['lock'], command: fake, tool: 'poetry' }, project);

      assert.equal(result.code, 0, result.output);
      assert.match(
        path.basename(path.dirname(readFileSync(seen, 'utf8').trim())),
        new RegExp(`^run-${String(process.pid)}-`, 'u'),
      );
    },
  );
});

describe('the python handed to uv', () => {
  const files =
    (...found: string[]) =>
    (location: string): boolean =>
      found.includes(location);

  it('on Windows takes python.exe before python3.exe, and never a batch file', () => {
    const lookup = (PATH: string, ...found: string[]): string | undefined =>
      pythonForUv({ Path: PATH }, 'win32', [], files(...found));

    assert.equal(
      lookup(
        String.raw`C:\Users\u\AppData\Local\Microsoft\WindowsApps;C:\Python313`,
        String.raw`C:\Users\u\AppData\Local\Microsoft\WindowsApps\python3.exe`,
        String.raw`C:\Python313\python.exe`,
      ),
      String.raw`C:\Python313\python.exe`,
    );
    assert.equal(
      lookup(
        String.raw`C:\Users\u\.pyenv\pyenv-win\shims`,
        String.raw`C:\Users\u\.pyenv\pyenv-win\shims\python.bat`,
        String.raw`C:\Users\u\.pyenv\pyenv-win\shims\python3.bat`,
        String.raw`C:\Users\u\.pyenv\pyenv-win\shims\python.cmd`,
        String.raw`C:\Users\u\.pyenv\pyenv-win\shims\python.com`,
      ),
      undefined,
    );
    assert.equal(
      lookup(String.raw`C:\Python313`, String.raw`C:\Python313\python3.exe`),
      String.raw`C:\Python313\python3.exe`,
      'python3.exe when there is no python.exe',
    );
  });

  it('elsewhere takes python3 before python, as before', () => {
    assert.equal(
      pythonForUv({ PATH: '/usr/bin' }, 'linux', [], files('/usr/bin/python', '/usr/bin/python3')),
      '/usr/bin/python3',
    );
  });
});
