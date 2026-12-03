import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import type { CommandResult, Invocation } from '../../../../src/family/extension/commandRunner';
import { findOnPath, isExecutableFile } from '../../../../src/family/extension/executable';
import type { Tool } from '../shared/model';
import type { KeyringChoice } from './userConfig';
import { KEYRING_OFF, variableName } from './userConfig';

/**
 * A command for uv or Poetry. `tool` says which of a project's commands it is; one without it, such
 * as the version probe, is run as given.
 */
export interface ToolInvocation extends Invocation {
  readonly tool?: Tool;
}

/**
 * Runs uv or Poetry in a project's folder. The keyring choice is the user's own, passed only when
 * the user's own `useKeyring` setting is on; without it both tools' keyrings are off. `withheld`
 * names the repositories or indexes the tool is run without a credential for.
 */
export type ToolRunner = (
  invocation: ToolInvocation,
  cwd: string,
  keyring?: KeyringChoice,
  withheld?: readonly string[],
) => Promise<CommandResult>;
import {
  runProcess,
  withoutCurrentDirectoryLookup,
} from '../../../../src/family/extension/commandRunner';
import type { ToolEnvironment } from '../../../../src/family/extension/pathEntries';
import { withPathOutside } from '../../../../src/family/extension/pathEntries';
import type { WorkspaceFolderLike } from '../../../../src/family/extension/workspaceFolder';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';

/**
 * The variables of the user's own environment that uv and Poetry are given; every other is left out
 * (uv fills `${NAME}` from its environment in metadata this view cannot read, so what is not there
 * cannot be sent). Each was chosen against what uv 0.11.32 and Poetry 2.4.3 read; the Python design
 * lists the decisions, and the ones left out, with the reasons.
 */
const KEPT = new Set([
  // Finding programs, the user's own folders, and the locale.
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'LANG',
  'LANGUAGE',
  'PYTHONIOENCODING',
  'PYTHONUTF8',
  'XDG_BIN_HOME',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_DIRS',
  'XDG_CONFIG_HOME',
  'XDG_DATA_DIRS',
  'XDG_DATA_HOME',
  'XDG_RUNTIME_DIR',
  'XDG_STATE_HOME',
  // The certificates a host is checked against; none is sent.
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'SSL_CERT_DIR',
  'SSL_CERT_FILE',
  // The user's own `.netrc`, whose entries go only to the host each names.
  'NETRC',
  // The keyring, asked only when the user's own `useKeyring` setting is on.
  'DBUS_SESSION_BUS_ADDRESS',
  'PYTHON_KEYRING_BACKEND',
  // uv: the settings this view reads to know where uv will go (`userConfig.ts`).
  'UV_CONFIG_FILE',
  'UV_DEFAULT_INDEX',
  'UV_EXTRA_INDEX_URL',
  'UV_INDEX',
  'UV_INDEX_URL',
  'UV_NO_CONFIG',
  // uv: how it reaches the network and which certificates it trusts, not where it goes.
  'UV_HTTP_CONNECT_TIMEOUT',
  'UV_HTTP_RETRIES',
  'UV_HTTP_TIMEOUT',
  'UV_INSECURE_HOST',
  'UV_NATIVE_TLS',
  'UV_OFFLINE',
  'UV_REQUEST_TIMEOUT',
  'UV_SYSTEM_CERTS',
  // uv: where it keeps its own files, and which installed Python it may use.
  'UV_CACHE_DIR',
  'UV_CREDENTIALS_DIR',
  'UV_MANAGED_PYTHON',
  'UV_NO_MANAGED_PYTHON',
  'UV_PYTHON',
  'UV_PYTHON_INSTALL_DIR',
  'UV_PYTHON_PREFERENCE',
  // Poetry: its own folders (`POETRY_CONFIG_DIR` is read by this view too) and its network.
  'POETRY_CACHE_DIR',
  'POETRY_CONFIG_DIR',
  'POETRY_DATA_DIR',
  'POETRY_HOME',
  'POETRY_REQUESTS_MAX_RETRIES',
  'POETRY_REQUESTS_TIMEOUT',
]);

/**
 * What a process needs on Windows: `CreateProcess` and Python's start-up (`SYSTEMROOT`), finding a
 * program (`PATHEXT`), the user's folders, the temporary folder and the processor, which Python's
 * `platform` reads for a marker. Not tried on Windows; chosen from what each is documented to need.
 */
const KEPT_ON_WINDOWS = new Set([
  'ALLUSERSPROFILE',
  'APPDATA',
  'COMSPEC',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_ARCHITEW6432',
  'PROCESSOR_IDENTIFIER',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'USERNAME',
  'USERPROFILE',
  'WINDIR',
]);

/**
 * Variables kept by the shape of their name: the locale's `LC_*`; the credentials and addresses
 * this view reads for an index or repository by its name, which it withholds by name for a host not
 * in `trustedIndexHosts` (below); and a repository's certificates for Poetry.
 */
const KEPT_PATTERNS: readonly RegExp[] = [
  /^LC_[A-Z]+$/u,
  /^UV_INDEX_[A-Z0-9_]+_(?:USERNAME|PASSWORD)$/u,
  /^POETRY_HTTP_BASIC_.+_(?:USERNAME|PASSWORD)$/u,
  /^POETRY_REPOSITORIES_[A-Z_]+_URL$/u,
  /^POETRY_CERTIFICATES_.+_(?:CERT|CLIENT_CERT)$/u,
];

/** A proxy, in whichever case it is spelled: both tools read the lower-case spelling too. */
const PROXIES = new Set(['ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']);

/**
 * Whether a variable of the user's own environment is given to uv and Poetry. A name is compared as
 * the platform compares it: in any case on Windows, exactly elsewhere, but for a proxy.
 */
function isKept(variable: string, platform: NodeJS.Platform): boolean {
  const upper = variable.toUpperCase();

  if (PROXIES.has(upper)) {
    return true;
  }

  const name = platform === 'win32' ? upper : variable;

  return (
    KEPT.has(name) ||
    (platform === 'win32' && KEPT_ON_WINDOWS.has(name)) ||
    KEPT_PATTERNS.some((pattern) => pattern.test(name))
  );
}

/**
 * What uv and Poetry are started with: the variables of the user's own environment that they need
 * (`KEPT` and the rest above), the family's rule against a lookup in the current directory, and the
 * variables that keep either tool on its side of the environment boundary whatever a project's own
 * configuration says (each seen to win over it):
 *
 * - `UV_PYTHON_DOWNLOADS=never`: a `.python-version` or a `requires-python` that no installed
 *   Python satisfies makes uv refuse instead of downloading one;
 * - `POETRY_VIRTUALENVS_CREATE=false`: Poetry creates no virtual environment, in its cache or in
 *   the project;
 * - `POETRY_VIRTUALENVS_IN_PROJECT=false`: Poetry uses no `.venv` in the project, so it never
 *   starts
 *   an interpreter a repository committed there (seen on Windows and Linux with Poetry
 *   2.4.3, which with only the line above still asked the `.venv`'s `python` for its paths);
 * - `POETRY_VIRTUALENVS_USE_POETRY_PYTHON=true`: Poetry takes its own interpreter and never looks
 *   up `python` by name (read in Poetry 2.4.3's `get_preferred_python`, seen to win over a
 *   project's `poetry.toml`). By name it uses `shutil.which`, which on Windows under Python 3.10 or
 *   3.11 looks in the project's folder first, whatever `NoDefaultCurrentDirectoryInExePath` says.
 *   Where its own does not meet `requires-python`, Poetry asks the Pythons it finds on the filtered
 *   `PATH` and in the user's own installs, by full path, never the project's folder;
 * - `POETRY_KEYRING_ENABLED`: `false` unless the user's own `useKeyring` setting is on, so Poetry
 *   asks no keyring for a credential and never waits for one to be unlocked. With the setting on
 *   it is the user's own choice (`KeyringChoice`), and it is always set, so a project's
 *   `poetry.toml` never decides it. `UV_KEYRING_PROVIDER` is set the same way, beside the flag;
 * - `POETRY_SYSTEM_GIT_CLIENT=false`: Poetry fetches a git dependency with its own client, never
 *   the
 *   `git` on the PATH, which would run the user's own credential helpers, though a project's
 *   `poetry.toml` sets `system-git-client = true` (Poetry 2.4.3's `Config.get` reads the variable
 *   before any file; seen);
 * - `NO_COLOR` and `UV_NO_PROGRESS`: the output has no escape sequences or progress bars;
 * - `POETRY_HTTP_BASIC_<NAME>_PASSWORD` empty for each name `withheld`: Poetry reads an empty value
 *   as no password and asks neither `auth.toml` nor its keyring by that name (seen with Poetry
 *   2.4.3; the name upper case with `-` as `_`, as Poetry's `Config.get` spells it). For a name
 *   with a `.`, the spelling an older Poetry 2 read, with the `.` as `_` too, is set empty as well
 *   (from memory, not seen). The user's own value is dropped in whatever case it is
 *   spelled, so on Windows the empty one is the only spelling the tool can be given;
 * - `POETRY_CERTIFICATES_<NAME>_CLIENT_CERT` empty for each name `withheld`, in the same
 *   spellings: a client certificate the user keeps for a name is chosen by the name as a password
 *   is, and Poetry reads an empty value as none (seen with Poetry 2.4.3). The certificates
 *   a host is checked against are left as they are: they are not sent, and a host they do not
 *   vouch for is refused;
 * - no `UV_INDEX_<NAME>_USERNAME` or `UV_INDEX_<NAME>_PASSWORD` for each name `withheld`, however
 *   the user's environment spells it: uv sends them to the address the project gives an index of
 *   that name, sends `:` for an empty one, and none when neither is there (seen with uv 0.11.32;
 *   the name upper case with every other character as `_`, as uv spells it).
 *
 * The rest of the boundary is flags on each command (`toolCommands.ts`).
 */
export function toolEnvironment(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  keyring: KeyringChoice = KEYRING_OFF,
  withheld: readonly string[] = [],
): NodeJS.ProcessEnv {
  const poetryWithheld = withheld.flatMap((name) => [
    ...poetryPasswordVariables(name),
    ...poetryClientCertificateVariables(name),
  ]);
  // The user's own value of a withheld variable is dropped in any case, so on Windows, which reads
  // a name in any case, the empty one set below is the only spelling there.
  const dropped = new Set([
    ...withheld.flatMap((name) => uvCredentialVariables(name)),
    ...poetryWithheld,
  ]);
  const kept = Object.fromEntries(
    Object.entries(base).filter(
      ([variable]) => isKept(variable, platform) && !dropped.has(variable.toUpperCase()),
    ),
  );

  return {
    ...withoutCurrentDirectoryLookup(kept, platform),
    ...Object.fromEntries(poetryWithheld.map((variable) => [variable, ''])),
    NO_COLOR: '1',
    POETRY_KEYRING_ENABLED: keyring.poetry ? 'true' : 'false',
    POETRY_SYSTEM_GIT_CLIENT: 'false',
    POETRY_VIRTUALENVS_CREATE: 'false',
    POETRY_VIRTUALENVS_IN_PROJECT: 'false',
    POETRY_VIRTUALENVS_USE_POETRY_PYTHON: 'true',
    UV_KEYRING_PROVIDER: keyring.uv === 'subprocess' ? 'subprocess' : 'disabled',
    UV_NO_PROGRESS: '1',
    UV_PYTHON_DOWNLOADS: 'never',
  };
}

/**
 * The variables a Poetry 2 reads a repository's password from: Poetry 2.4.3's spelling
 * (`variableName`), and for a name with a `.` the one an older Poetry 2 read, which split the
 * setting's name at every `.`. Both are set empty, so whichever Poetry 2 runs reads none.
 */
export function poetryPasswordVariables(name: string): readonly string[] {
  return poetrySpellings(name).map((spelled) => `POETRY_HTTP_BASIC_${spelled}_PASSWORD`);
}

/** The variables uv reads an index's user name and password from, as its `EnvVars` spells them. */
export function uvCredentialVariables(name: string): readonly string[] {
  const spelled = variableName('uv', name);

  return [`UV_INDEX_${spelled}_USERNAME`, `UV_INDEX_${spelled}_PASSWORD`];
}

/** The variables a Poetry 2 reads a repository's client certificate from. */
export function poetryClientCertificateVariables(name: string): readonly string[] {
  return poetrySpellings(name).map((spelled) => `POETRY_CERTIFICATES_${spelled}_CLIENT_CERT`);
}

function poetrySpellings(name: string): readonly string[] {
  const current = variableName('poetry', name);
  const older = current.replaceAll('.', '_');

  return older === current ? [current] : [current, older];
}

/**
 * What a run in `cwd` is started with: the allow-listed environment (`toolEnvironment`), with a
 * `PATH` of only the entries outside `cwd` and every one of `workspaceFolders`, by the family's
 * rule, or why nothing is started. uv and Poetry start the `python` on the `PATH`, and uv the
 * `keyring` with `useKeyring` on, from the project's folder.
 */
export function runEnvironment(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
  workspaceFolders: readonly string[],
  keyring?: KeyringChoice,
  withheld?: readonly string[],
): ToolEnvironment {
  return withPathOutside(toolEnvironment(base, platform, keyring, withheld), platform, [
    cwd,
    ...workspaceFolders,
  ]);
}

export interface ToolRunnerOptions {
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /**
   * A folder under the extension's own storage, outside every workspace folder, that is never made.
   * The folders a project's files could otherwise choose, where a tool would start a Python it
   * finds, are named under it: uv's project environment, and Poetry's Pythons and environments.
   * Nothing is run while it exists.
   */
  readonly neverMade: () => Promise<string>;
  /**
   * A folder under the extension's own storage, outside every workspace folder, in which each
   * Poetry run of a project's is given a new folder of its own for the environment Poetry makes,
   * removed when the run ends. By default `poetry-runs` beside `neverMade`.
   */
  readonly poetryRuns?: () => Promise<string>;
  /** The workspace folders on this disk, none of whose `PATH` entries the tools are given. */
  readonly workspaceFolders: () => readonly string[];
}

/**
 * Runs uv or Poetry, by the full path of a real executable, so no command line goes through
 * `cmd.exe`. Never rejects: what cannot be run is a failure that says why.
 *
 * A uv command of a project's (`tool` is `uv`) is kept from the project's own interpreters (seen
 * with uv 0.11.32 on Windows and Linux): uv is given a project environment that does not exist,
 * outside the workspace, so it does not start the `.venv`'s `python`, and `--python` with the full
 * path of the `python3` or `python` found on the `PATH` it is given, outside every workspace
 * folder, so a `.python-version` that names an interpreter by path is not read. Neither alone stops
 * both. A project whose `requires-python` that interpreter does not meet is refused by uv, saying
 * so.
 *
 * Every run, Poetry's and the version probe's too, is given `POETRY_PYTHON_INSTALLATION_DIR` and
 * `POETRY_VIRTUALENVS_PATH` under the folder that is never made (seen with Poetry 2.4.3): a
 * project's `poetry.toml` named a folder of its own for each, and Poetry started a program there,
 * as a Python to ask its version when none on the `PATH` met `requires-python`, or as an existing
 * environment's `python`.
 */
export function createToolRunner(options: ToolRunnerOptions): ToolRunner {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? ((): NodeJS.ProcessEnv => process.env);
  const isFile = options.isFile ?? isExecutableFile;
  const flavour = platform === 'win32' ? path.win32 : path.posix;

  return async (invocation, cwd, keyring, withheld): Promise<CommandResult> => {
    if (!flavour.isAbsolute(invocation.command)) {
      return {
        code: 1,
        output: `A tool must be started by its full path, not "${invocation.command}".`,
      };
    }

    const workspaceFolders = options.workspaceFolders();
    const started = runEnvironment(
      environment(),
      platform,
      cwd,
      workspaceFolders,
      keyring,
      withheld,
    );

    if ('reason' in started) {
      return { code: 1, output: started.reason };
    }

    const neverMade = await options.neverMade();

    if (await exists(neverMade)) {
      return {
        code: 1,
        output: `Nothing was run: the tools are given folders under ${neverMade}, so that they never use a Python or an environment a project's files name, and that folder exists. Remove it.`,
      };
    }

    // A variable is read before any file, so a project's `poetry.toml` cannot name where Poetry
    // looks for its own Pythons or keeps its environments, both of which it starts a Python from.
    const env = {
      ...started.env,
      POETRY_PYTHON_INSTALLATION_DIR: flavour.join(neverMade, 'poetry-python'),
      POETRY_VIRTUALENVS_PATH: flavour.join(neverMade, 'poetry-virtualenvs'),
    };

    if (invocation.tool === 'poetry') {
      const runs = await (options.poetryRuns?.() ??
        Promise.resolve(flavour.join(flavour.dirname(neverMade), 'poetry-runs')));

      return runPoetry(invocation, cwd, env, runs, flavour);
    }

    if (invocation.tool !== 'uv') {
      return runProcess(invocation.command, invocation.args, { cwd, env });
    }

    const python = pythonForUv(started.env, platform, workspaceFolders, isFile);

    if (python === undefined) {
      return {
        code: 1,
        output:
          'Nothing was run: no python3 or python was found on the PATH outside the workspace. uv is given one by its full path, so that it never starts one the project names or keeps in its own folder.',
      };
    }

    const [command, ...rest] = invocation.args;

    return runProcess(
      invocation.command,
      command === undefined ? [] : [command, '--python', python, ...rest],
      {
        cwd,
        env: { ...env, UV_PROJECT_ENVIRONMENT: flavour.join(neverMade, 'uv-project-environment') },
      },
    );
  };
}

/**
 * Runs a Poetry command of a project's with an environment of its own (seen with Poetry 2.4.3 on
 * CI, and read in its `provider.py` and `vcs/git/backend.py`). Poetry clones a git dependency into
 * `<environment>/src/<name>`, reusing a clone of that name. With `POETRY_VIRTUALENVS_CREATE=false`
 * its environment was its own interpreter's prefix (`/usr`, or a pyenv or Homebrew folder): a user
 * who is not root could not lock such a project, and one who could write there had Poetry write a
 * clone the project chose into the interpreter's folders, shared by every project and run. Here
 * Poetry may make one environment, from its own interpreter
 * (`POETRY_VIRTUALENVS_USE_POETRY_PYTHON`), in a new folder under the extension's storage, which is
 * removed when the run ends, whether Poetry succeeded or not. The folder is named after this host's
 * process (`run-<pid>-…`), so `clearPoetryRuns` can tell one a killed host left. A project whose
 * `poetry.toml` sets `virtualenvs.options`, which Poetry hands virtualenv as flags, or whose name
 * could place the environment elsewhere, is refused before this (`poetrySettingsReason`).
 */
async function runPoetry(
  invocation: Invocation,
  cwd: string,
  env: NodeJS.ProcessEnv,
  runs: string,
  flavour: typeof path.posix,
): Promise<CommandResult> {
  let own: string;

  try {
    await mkdir(runs, { recursive: true });
    own = await mkdtemp(flavour.join(runs, `run-${String(process.pid)}-`));
  } catch (error) {
    return {
      code: 1,
      output: `Nothing was run: Poetry is given a folder of its own under ${runs} for each run, and it could not be made (${error instanceof Error ? error.message : String(error)}).`,
    };
  }

  try {
    return await runProcess(invocation.command, invocation.args, {
      cwd,
      env: {
        ...env,
        POETRY_VIRTUALENVS_CREATE: 'true',
        // Read before any file (config.py): Poetry's own default seeds pip, and a user's own
        // configuration could give the environment the interpreter's site-packages.
        POETRY_VIRTUALENVS_OPTIONS_NO_PIP: 'true',
        POETRY_VIRTUALENVS_OPTIONS_SYSTEM_SITE_PACKAGES: 'false',
        POETRY_VIRTUALENVS_PATH: flavour.join(own, 'virtualenvs'),
      },
    });
  } finally {
    // A file still held open on Windows can delay the removal; it is tried again, and what remains
    // is under the extension's own storage, which nothing runs from.
    await rm(own, { force: true, maxRetries: 5, recursive: true }).catch(() => undefined);
  }
}

/**
 * Removes the run folders under `runs` (`run-<pid>-…`) that a host no longer running left, when it
 * was stopped during a Poetry run, and keeps those of a host that runs: another window's run in
 * progress. Called at start-up; never fails.
 */
export async function clearPoetryRuns(
  runs: string,
  isRunning: (pid: number) => boolean = processRuns,
): Promise<void> {
  let names: string[];

  try {
    names = await readdir(runs);
  } catch {
    return;
  }

  await Promise.all(
    names.map(async (name) => {
      const pid = /^run-(\d+)-/u.exec(name)?.[1];

      if (pid !== undefined && !isRunning(Number(pid))) {
        await rm(path.join(runs, name), { force: true, maxRetries: 5, recursive: true }).catch(
          () => undefined,
        );
      }
    }),
  );
}

/** Whether a process runs: signal 0 tests it, and EPERM means it runs as someone else. */
function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The Python handed to uv by `--python`: the first found on the `PATH` it is given, outside every
 * workspace folder. On Windows it is looked up as the tools are, `.exe` only, and `python` before
 * `python3`: a batch file such as `pyenv-win`'s `python.bat` could only be started through a
 * `cmd.exe` of uv's choosing, and on a stock Windows `python3.exe` is the Microsoft Store's alias,
 * also where a real `python.exe` is installed. Elsewhere `python3` comes first.
 */
export function pythonForUv(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  workspaceFolders: readonly string[],
  isFile: (location: string) => boolean,
): string | undefined {
  const windows = platform === 'win32';

  return (windows ? ['python', 'python3'] : ['python3', 'python'])
    .map((name) =>
      findOnPath(name, {
        environment: env,
        isFile,
        platform,
        ...(windows ? { windowsExtensions: ['.exe'] } : {}),
        workspaceFolders,
      }),
    )
    .find((found) => found !== undefined);
}

async function exists(location: string): Promise<boolean> {
  try {
    await lstat(location);
    return true;
  } catch {
    return false;
  }
}

/**
 * The runner the extension uses for every run, the version probe included: `createToolRunner`
 * handed the workspace's folders on this disk, read again at each run (`localFolderPaths` leaves
 * out a folder of another scheme, whose `fsPath` names a place the repository chose).
 */
export function workspaceToolRunner(
  workspace: { readonly workspaceFolders?: readonly WorkspaceFolderLike[] | undefined },
  options: Omit<ToolRunnerOptions, 'workspaceFolders'>,
): ToolRunner {
  return createToolRunner({
    ...options,
    workspaceFolders: () => localFolderPaths(workspace.workspaceFolders),
  });
}

/**
 * Asks a tool its version through `run`, in `folder`: the extension's own storage, which no
 * repository writes, since either tool reads the configuration of the folder it is started in.
 */
export function versionProbe(
  run: ToolRunner,
  folder: () => Promise<string>,
): (executable: string) => Promise<CommandResult> {
  return async (executable) => run({ args: ['--version'], command: executable }, await folder());
}
