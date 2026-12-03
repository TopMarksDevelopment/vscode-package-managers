import path from 'node:path';

import {
  runProcess,
  withoutCurrentDirectoryLookup,
} from '../../../../src/family/extension/commandRunner';
import type {
  CommandResult,
  CommandRunner,
  Invocation,
  ProcessOptions,
} from '../../../../src/family/extension/commandRunner';
import {
  cmdCommandLine,
  cmdExecutable,
  findOnPath,
  locateExecutable,
  isExecutableFile,
  notFoundOnPath,
} from '../../../../src/family/extension/executable';
import type { ToolEnvironment } from '../../../../src/family/extension/pathEntries';
import { withPathOutside } from '../../../../src/family/extension/pathEntries';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { WorkspaceFolderLike } from '../../../../src/family/extension/workspaceFolder';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';
import type { DependencyKind, PackageManagerName } from '../shared/model';
import { isValidPackageName, isValidVersion } from '../shared/names';

export type PackageChange =
  | {
      readonly kind: Exclude<DependencyKind, 'peer'>;
      readonly name: string;
      readonly type: 'add';
      readonly version: string;
    }
  | { readonly name: string; readonly type: 'remove' };

export type { CommandRunner };

const SAVE_FLAGS: Readonly<
  Record<PackageManagerName, Readonly<Record<Exclude<DependencyKind, 'peer'>, string | undefined>>>
> = {
  bun: { development: '--dev', optional: '--optional', runtime: undefined },
  npm: { development: '--save-dev', optional: '--save-optional', runtime: '--save' },
  pnpm: { development: '--save-dev', optional: '--save-optional', runtime: '--save-prod' },
  yarn: { development: '--dev', optional: '--optional', runtime: undefined },
};

/**
 * The command for a change, always through the project's own package manager and never by editing
 * the manifest or a lockfile. The dependency section is stated explicitly because pnpm and Yarn
 * would otherwise move a dev dependency into `dependencies` when it is updated.
 */
export function buildInvocation(manager: PackageManagerName, change: PackageChange): Invocation {
  if (!isValidPackageName(change.name)) {
    throw new Error(`"${change.name}" is not a valid package name.`);
  }

  if (change.type === 'remove') {
    return { args: [manager === 'npm' ? 'uninstall' : 'remove', change.name], command: manager };
  }

  if (!isValidVersion(change.version)) {
    throw new Error(`"${change.version}" is not a valid version.`);
  }

  const flag = SAVE_FLAGS[manager][change.kind];
  const verb = manager === 'npm' ? 'install' : 'add';

  return {
    args: [verb, ...(flag ? [flag] : []), `${change.name}@${change.version}`],
    command: manager,
  };
}

/**
 * What a package manager is started with in `cwd`: the user's environment with the family's rule
 * against a lookup in the current directory, and a `PATH` of only the entries outside `cwd` and
 * every one of `workspaceFolders`. The package manager is found on that `PATH`, and so is whatever
 * it starts by name (`node`, `git`), so none is found by name in the workspace. A lifecycle
 * script's tools are another matter: the package manager puts the project's own `node_modules/.bin`
 * first for them, and what a script runs is the project's (the design's limits). With no entry
 * left, nothing is started.
 */
export function runEnvironment(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
  workspaceFolders: readonly string[],
): ToolEnvironment {
  return withPathOutside(withoutCurrentDirectoryLookup(base, platform), platform, [
    cwd,
    ...workspaceFolders,
  ]);
}

/** A program as `execFile` is given it. */
export interface ProcessStart {
  readonly args: readonly string[];
  /** The environment to start it with, when not the one given: `cmd.exe`'s, with its `ComSpec`. */
  readonly env?: NodeJS.ProcessEnv;
  readonly file: string;
  readonly windowsVerbatimArguments?: true;
}

/**
 * How the package manager found at `executable` is started. A real program (`bun.exe`, or any
 * program on Linux and macOS) is started by its full path. On Windows `npm`, `pnpm` and `yarn` are
 * `.cmd` shims, which only `cmd.exe` runs: the full path and every argument go to it as one line,
 * each part quoted, verbatim (the family's `cmdCommandLine`, which Composer's `.bat` uses too), to
 * the `cmd.exe` under `SystemRoot` (`cmdExecutable`), with that `cmd.exe` as the child's `ComSpec`.
 * Throws for a part quoting cannot cover, or when there is no such `cmd.exe`.
 */
export function startOf(
  executable: string,
  args: readonly string[],
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): ProcessStart {
  if (platform !== 'win32' || !/\.(?:bat|cmd)$/iu.test(executable)) {
    return { args: [...args], file: executable };
  }

  const cmd = cmdExecutable(env);

  if ('reason' in cmd) {
    throw new Error(cmd.reason);
  }

  return {
    args: [cmdCommandLine({ args, command: executable }, path.win32.basename(executable))],
    env: cmd.env,
    file: cmd.executable,
    windowsVerbatimArguments: true,
  };
}

export interface CommandRunnerOptions {
  /**
   * The user's own setting for a package manager (`npmPath`, `pnpmPath`, `yarnPath`, `bunPath`),
   * read at each run; empty or undefined looks the manager up by its own name.
   */
  readonly configuredPath?: (manager: string) => string | undefined;
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /** The workspace folders on this disk, read at each run; none is looked in for a program. */
  readonly workspaceFolders: () => readonly string[];
  /** Starts the program; the family's `runProcess` unless a test watches what it is handed. */
  readonly startProcess?: (
    file: string,
    args: readonly string[],
    options: ProcessOptions,
  ) => Promise<CommandResult>;
}

/** The machine-scoped setting that names a package manager's program. */
export function packageManagerPathSetting(manager: string): string {
  return `topMarksJavaScriptPackageManager.${manager}Path`;
}

/**
 * Runs the project's package manager, named by `invocation.command`: the program its path setting
 * names, or else that command. It is looked up here, on the `PATH` it will be given, and started by
 * the full path found, never by name: a launcher given a bare name looks on the unfiltered `PATH`,
 * and on Windows in the project's folder first. Never rejects: what cannot be run is a failure that
 * says why.
 */

export function createCommandRunner(options: CommandRunnerOptions): CommandRunner {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? ((): NodeJS.ProcessEnv => process.env);
  const isFile = options.isFile ?? isExecutableFile;
  const start = options.startProcess ?? runProcess;

  return async (invocation, cwd): Promise<CommandResult> => {
    if (/[\\/]/u.test(invocation.command)) {
      return {
        code: 1,
        output: `A package manager is started by name, not as "${invocation.command}".`,
      };
    }

    const folders = [cwd, ...options.workspaceFolders()];
    const base = environment();
    const started = runEnvironment(base, platform, cwd, folders.slice(1));

    if ('reason' in started) {
      return { code: 1, output: started.reason };
    }

    const startFound = async (found: string): Promise<CommandResult> => {
      try {
        const how = startOf(found, invocation.args, platform, started.env);

        return await start(how.file, how.args, {
          cwd,
          env: how.env ?? started.env,
          ...(how.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        });
      } catch (error) {
        return { code: 1, output: toErrorMessage(error) };
      }
    };

    // The user's own npmPath, pnpmPath, yarnPath or bunPath, machine-scoped like the other
    // managers' path settings: an absolute path, or a command name looked up on the PATH outside
    // the workspace; a relative path is refused, as it would be resolved inside the project.
    const configured = options.configuredPath?.(invocation.command)?.trim();

    if (configured) {
      const chosen = locateExecutable({
        configured,
        environment: started.env,
        fallback: invocation.command,
        isFile,
        platform,
        setting: packageManagerPathSetting(invocation.command),
        workspaceFolders: folders,
      });

      return 'reason' in chosen
        ? { code: 1, output: `Nothing was run: ${chosen.reason}` }
        : startFound(chosen.executable);
    }

    const executable = findOnPath(invocation.command, {
      environment: started.env,
      isFile,
      platform,
      workspaceFolders: folders,
    });

    if (executable === undefined) {
      return {
        code: 1,
        output: `Nothing was run: ${notFoundOnPath(invocation.command, {
          environment: base,
          platform,
          workspaceFolders: folders,
        })}.`,
      };
    }

    return startFound(executable);
  };
}

/**
 * The runner the extension uses: `createCommandRunner` handed the workspace's folders on this
 * disk, read again at each run (`localFolderPaths` leaves out a folder of another scheme, whose
 * `fsPath` names a place the repository chose).
 */
export function workspaceCommandRunner(
  workspace: { readonly workspaceFolders?: readonly WorkspaceFolderLike[] | undefined },
  options: Omit<CommandRunnerOptions, 'workspaceFolders'> = {},
): CommandRunner {
  return createCommandRunner({
    ...options,
    workspaceFolders: () => localFolderPaths(workspace.workspaceFolders),
  });
}
