import { homedir } from 'node:os';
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
import { userCargoHome } from './cargoHome';
import { configProgramRefusal } from './configPrograms';
import { toolchainFileRefusal } from './rustToolchain';

/**
 * What Cargo is started with in `cwd`: the user's own environment (so `CARGO_HOME` and the like
 * apply), the family's rule against a lookup in the current directory, and two settings of this
 * extension's. `RUSTUP_AUTO_INSTALL=0` makes `rustup`'s `cargo` shim refuse a toolchain a project
 * pins instead of downloading it, and `CARGO_TERM_COLOR=never` keeps the output free of escape
 * sequences. Its `PATH` keeps only the entries outside `cwd` and every one of `workspaceFolders`,
 * by the family's rule: Cargo starts `rustc`, `git` and a credential provider by name from the
 * project's folder. With no entry left, nothing is started.
 */
export function cargoEnvironment(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
  workspaceFolders: readonly string[],
): ToolEnvironment {
  return withPathOutside(
    {
      ...withoutCurrentDirectoryLookup(base, platform),
      CARGO_TERM_COLOR: 'never',
      RUSTUP_AUTO_INSTALL: '0',
    },
    platform,
    [cwd, ...workspaceFolders],
  );
}

export interface CargoRunnerOptions {
  readonly environment?: () => NodeJS.ProcessEnv;
  /** The user's home folder, whose `.cargo` is Cargo's own default home; the system's by default. */
  readonly home?: () => string;
  readonly platform?: NodeJS.Platform;
  /** The workspace folders on this disk, read at each run, none of whose `PATH` entries Cargo is given. */
  readonly workspaceFolders: () => readonly string[];
}

/**
 * Runs Cargo, which is a real executable on every platform, so no command line goes through
 * `cmd.exe`. Never rejects: what cannot be run is a failure that says why. The program must be
 * given by its full path; see the design's "Executable and changes".
 */
export function createCargoRunner(options: CargoRunnerOptions): CommandRunner {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? ((): NodeJS.ProcessEnv => process.env);
  const flavour = platform === 'win32' ? path.win32 : path.posix;

  return (invocation, cwd): Promise<CommandResult> => {
    if (!flavour.isAbsolute(invocation.command)) {
      return Promise.resolve({
        code: 1,
        output: `Cargo must be started by its full path, not "${invocation.command}".`,
      });
    }

    const started = cargoEnvironment(environment(), platform, cwd, options.workspaceFolders());

    if ('reason' in started) {
      return Promise.resolve({ code: 1, output: started.reason });
    }

    // Rustup's shim would start the Cargo of a toolchain a project's file names by path. Cargo
    // would start a rustc, a wrapper or a credential provider it names by path, or send the user's
    // token where it points a registry the user names, or through its proxy.
    const refusal = async (): Promise<string | undefined> => {
      const fallback = path.join(options.home?.() ?? homedir(), '.cargo');
      const home = await userCargoHome(
        started.env.CARGO_HOME,
        fallback,
        options.workspaceFolders(),
      );

      return (
        (await toolchainFileRefusal(cwd)) ??
        (await configProgramRefusal(cwd, [home, fallback], { environment: started.env }))
      );
    };

    return refusal().then((reason) =>
      reason === undefined
        ? runProcess(invocation.command, invocation.args, { cwd, env: started.env })
        : { code: 1, output: `Nothing was run: ${reason}` },
    );
  };
}

/**
 * The runner the extension uses, the version probe included: `createCargoRunner` handed the
 * workspace's folders on this disk, read again at each run (`localFolderPaths` leaves out a folder
 * of another scheme, whose `fsPath` names a place the repository chose).
 */
export function workspaceCargoRunner(
  workspace: { readonly workspaceFolders?: readonly WorkspaceFolderLike[] | undefined },
  options: Omit<CargoRunnerOptions, 'workspaceFolders'> = {},
): CommandRunner {
  return createCargoRunner({
    ...options,
    workspaceFolders: () => localFolderPaths(workspace.workspaceFolders),
  });
}
