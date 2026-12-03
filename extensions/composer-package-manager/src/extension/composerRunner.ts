import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import path from 'node:path';

import type {
  CommandResult,
  CommandRunner,
  Invocation,
  ProcessOptions,
} from '../../../../src/family/extension/commandRunner';
import {
  runProcess,
  withoutCurrentDirectoryLookup,
} from '../../../../src/family/extension/commandRunner';
import {
  cmdCommandLine,
  cmdExecutable,
  unsafeForCmd,
} from '../../../../src/family/extension/executable';
import type { ToolEnvironment } from '../../../../src/family/extension/pathEntries';
import { withPathOutside } from '../../../../src/family/extension/pathEntries';
import type { WorkspaceFolderLike } from '../../../../src/family/extension/workspaceFolder';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';

export { unsafeForCmd };

/** One `cmd.exe /c` line with every part quoted, so `^` stays literal. Pass it verbatim. */
export function windowsCommandLine(invocation: Invocation): string {
  return cmdCommandLine(invocation, 'Composer');
}

/**
 * What Composer is started with in `cwd`: the user's environment, the family's rule against a
 * lookup in the current directory, and a `PATH` of only the entries outside `cwd` and every one of
 * `workspaceFolders`, by the family's rule. Composer is a PHP script: its launcher starts `php` by
 * name, and Composer itself starts `git`, `unzip` and a script's tools, all from the project's
 * folder. With no entry left, nothing is started.
 */
export function composerEnvironment(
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

export interface ComposerRunnerOptions {
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** The workspace folders on this disk, read at each run, none of whose `PATH` entries Composer is given. */
  readonly workspaceFolders: () => readonly string[];
  /** Starts the program; the family's `runProcess` unless a test watches what it is handed. */
  readonly startProcess?: (
    file: string,
    args: readonly string[],
    options: ProcessOptions,
  ) => Promise<CommandResult>;
}

/**
 * Runs Composer, a `.bat` file on Windows. Never rejects: what cannot be run is a failure that says
 * why. The program must be given by its full path; see the design's "Executable and changes".
 */
export function createComposerRunner(options: ComposerRunnerOptions): CommandRunner {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? ((): NodeJS.ProcessEnv => process.env);
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const start = options.startProcess ?? runProcess;

  return (invocation, cwd): Promise<CommandResult> => {
    if (!flavour.isAbsolute(invocation.command)) {
      return Promise.resolve({
        code: 1,
        output: `Composer must be started by its full path, not "${invocation.command}".`,
      });
    }

    const started = composerEnvironment(environment(), platform, cwd, options.workspaceFolders());

    if ('reason' in started) {
      return Promise.resolve({ code: 1, output: started.reason });
    }

    const { env } = started;

    if (platform !== 'win32') {
      return start(invocation.command, invocation.args, { cwd, env });
    }

    const cmd = cmdExecutable(env);

    if ('reason' in cmd) {
      return Promise.resolve({ code: 1, output: cmd.reason });
    }

    try {
      return start(cmd.executable, [windowsCommandLine(invocation)], {
        cwd,
        // The .bat may start %ComSpec% itself, so it is that cmd.exe too.
        env: cmd.env,
        windowsVerbatimArguments: true,
      });
    } catch (error) {
      return Promise.resolve({
        code: 1,
        output: toErrorMessage(error),
      });
    }
  };
}

/**
 * The runner the extension uses, the version probe included: `createComposerRunner` handed the
 * workspace's folders on this disk, read again at each run (`localFolderPaths` leaves out a folder
 * of another scheme, whose `fsPath` names a place the repository chose).
 */
export function workspaceComposerRunner(
  workspace: { readonly workspaceFolders?: readonly WorkspaceFolderLike[] | undefined },
  options: Omit<ComposerRunnerOptions, 'workspaceFolders'> = {},
): CommandRunner {
  return createComposerRunner({
    ...options,
    workspaceFolders: () => localFolderPaths(workspace.workspaceFolders),
  });
}
