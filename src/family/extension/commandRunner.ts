import { execFile } from 'node:child_process';

/** A program and its arguments. Each manager builds its own, because the verbs are its ecosystem's. */
export interface Invocation {
  readonly args: readonly string[];
  readonly command: string;
}

export interface CommandResult {
  readonly code: number;
  readonly output: string;
}

/** Runs an invocation in a directory. Replaceable in tests so no real package manager is needed. */
export type CommandRunner = (invocation: Invocation, cwd: string) => Promise<CommandResult>;

export interface ProcessOptions {
  readonly cwd: string;
  /** Replaces the environment the program inherits; omit it to pass on this process's own. */
  readonly env?: NodeJS.ProcessEnv;
  /** For a caller that has already quoted its command line for `cmd.exe`. */
  readonly windowsVerbatimArguments?: boolean;
}

/**
 * The environment to run a package manager in. Keeps `cmd.exe` from looking in the current
 * directory, which is the project, before the `PATH`, so a `npm.cmd` or `composer.bat` committed to
 * a workspace cannot stand in for the real one.
 */
export function withoutCurrentDirectoryLookup(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  return platform === 'win32' ? { ...base, NoDefaultCurrentDirectoryInExePath: '1' } : { ...base };
}

/**
 * Runs a program to completion. It never rejects: a program that cannot be started is a failure
 * whose output says why, so a caller handles one kind of failure rather than two.
 */
export function runProcess(
  file: string,
  args: readonly string[],
  options: ProcessOptions,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        cwd: options.cwd,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
        ...(options.env ? { env: options.env } : {}),
        ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        const spawnFailure = error && typeof error.code !== 'number' ? `${error.message}\n` : '';
        resolve({ code, output: `${spawnFailure}${stdout}${stderr}` });
      },
    );
  });
}
