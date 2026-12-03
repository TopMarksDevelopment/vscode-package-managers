import path from 'node:path';

import type { CommandResult, CommandRunner } from '../../../../src/family/extension/commandRunner';
import {
  runProcess,
  withoutCurrentDirectoryLookup,
} from '../../../../src/family/extension/commandRunner';
import type { ToolEnvironment } from '../../../../src/family/extension/pathEntries';
import { withPathOutside } from '../../../../src/family/extension/pathEntries';
import type { WorkspaceFolderLike } from '../../../../src/family/extension/workspaceFolder';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';

/**
 * What Go is started with in `cwd`: the user's own environment (so `GOPROXY`, `GOFLAGS`, `GOWORK`
 * and the rest apply), the family's rule against a lookup in the current directory, and
 * `GOTOOLCHAIN=local`. Seen with Go 1.24.7: with the default `auto`, a `go 1.99` line in a
 * project's go.mod makes every `go` command run there, `go env` included, try to download another
 * Go and switch to it, so a repository could choose a program that runs in the user's name. `local`
 * makes Go refuse instead. Its `PATH` keeps only the entries outside `cwd` and every one of
 * `workspaceFolders`, by the family's rule: Go starts `git`, `hg` and the like by name from the
 * project's folder for a direct fetch. With no entry left, nothing is started.
 */
export function goChildEnvironment(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
  workspaceFolders: readonly string[],
): ToolEnvironment {
  return withPathOutside(
    { ...withoutCurrentDirectoryLookup(base, platform), GOTOOLCHAIN: 'local' },
    platform,
    [cwd, ...workspaceFolders],
  );
}

export interface GoRunnerOptions {
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** The workspace folders on this disk, read at each run, none of whose `PATH` entries Go is given. */
  readonly workspaceFolders: () => readonly string[];
}

/**
 * Runs Go, which is a real executable on every platform, so no command line goes through `cmd.exe`.
 * Never rejects: what cannot be run is a failure that says why. The program must be given by its
 * full path; see the design's "Executable and changes".
 */
export function createGoRunner(options: GoRunnerOptions): CommandRunner {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? ((): NodeJS.ProcessEnv => process.env);
  const flavour = platform === 'win32' ? path.win32 : path.posix;

  return (invocation, cwd): Promise<CommandResult> => {
    if (!flavour.isAbsolute(invocation.command)) {
      return Promise.resolve({
        code: 1,
        output: `Go must be started by its full path, not "${invocation.command}".`,
      });
    }

    const started = goChildEnvironment(environment(), platform, cwd, options.workspaceFolders());

    return 'reason' in started
      ? Promise.resolve({ code: 1, output: started.reason })
      : runProcess(invocation.command, invocation.args, { cwd, env: started.env });
  };
}

/**
 * The runner the extension uses, the version probe included: `createGoRunner` handed the
 * workspace's folders on this disk, read again at each run (`localFolderPaths` leaves out a folder
 * of another scheme, whose `fsPath` names a place the repository chose).
 */
export function workspaceGoRunner(
  workspace: { readonly workspaceFolders?: readonly WorkspaceFolderLike[] | undefined },
  options: Omit<GoRunnerOptions, 'workspaceFolders'> = {},
): CommandRunner {
  return createGoRunner({
    ...options,
    workspaceFolders: () => localFolderPaths(workspace.workspaceFolders),
  });
}
