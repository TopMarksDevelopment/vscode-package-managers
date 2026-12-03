import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

import { isOutsideFolders, isPathVariable, pathEntry } from './pathEntries';

/**
 * What `cmd.exe` acts on even between double quotes (`%` and `!` expand) or that would end the
 * quoting early. No package name, version or flag needs any of them.
 */
const CMD_UNSAFE = /["%!&|<>\r\n\0]/u;

export function unsafeForCmd(value: string): boolean {
  return CMD_UNSAFE.test(value);
}

/**
 * One `cmd.exe /c` line for a `.bat` or `.cmd` program and its arguments, every part quoted so `^`
 * and white space stay literal, to be passed verbatim. `cmd.exe` takes a batch file only through
 * such a line, and Node's own quoting of separate arguments would be undone by `/s`. A part that
 * quoting cannot cover, or that ends in a backslash, is refused; `program` names the tool in that
 * refusal, which does not repeat an argument, as one can be an address someone pasted a credential
 * into. Composer's and JavaScript's runners share it.
 */
export function cmdCommandLine(
  invocation: { readonly args: readonly string[]; readonly command: string },
  program: string,
): string {
  if (unsafeForCmd(invocation.command) || endsInBackslash(invocation.command)) {
    throw new Error(`"${invocation.command}" cannot be passed to ${program} safely on Windows.`);
  }

  if (invocation.args.some((part) => unsafeForCmd(part) || endsInBackslash(part))) {
    throw new Error(`An argument cannot be passed to ${program} safely on Windows.`);
  }

  const parts = [invocation.command, ...invocation.args];

  return `/d /s /c "${parts.map((part) => `"${part}"`).join(' ')}"`;
}

/**
 * The `cmd.exe` that starts a `.bat` or `.cmd`: `%SystemRoot%\System32\cmd.exe`, with `SystemRoot`
 * read in any case and required to be an absolute path on a drive or a share, or a reason to start
 * nothing. Never a bare name, which Node.js would look up in the project's folder first, and never
 * `ComSpec`: the line `cmdCommandLine` builds is quoted for `cmd.exe` and no other shell, and a
 * copied environment can spell that variable in a case a lookup by `ComSpec` misses.
 *
 * `env` is the environment to start it with: `env` with `ComSpec` set to that same `cmd.exe`, in
 * one spelling, whatever the parent's says. A batch file starts `%ComSpec%` itself (`npm.cmd`'s
 * `FOR /F` does), and a bare `ComSpec` is looked up in the project's folder, even with
 * `NoDefaultCurrentDirectoryInExePath` set.
 */
export function cmdExecutable(
  env: NodeJS.ProcessEnv,
): { readonly env: NodeJS.ProcessEnv; readonly executable: string } | { readonly reason: string } {
  const value = Object.entries(env).find(([key]) => key.toUpperCase() === 'SYSTEMROOT')?.[1];
  const root = value === undefined ? undefined : pathEntry(value, 'win32');

  if (root === undefined) {
    return {
      reason:
        'Nothing was run: cmd.exe is needed to start the program, and SystemRoot is not set to an absolute folder, so it cannot be found without looking in the workspace.',
    };
  }

  const executable = path.win32.join(root, 'System32', 'cmd.exe');

  return {
    env: {
      ...Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== 'COMSPEC')),
      ComSpec: executable,
    },
    executable,
  };
}

/**
 * A part that ends in a backslash: `cmd.exe` leaves `"…\"` alone, but the program the batch file
 * starts reads `\"` as a quote, so the part would run on into the next.
 */
function endsInBackslash(part: string): boolean {
  return part.endsWith('\\');
}

/** What `cmd.exe` runs as a program, in the order it tries them. */
export const WINDOWS_PROGRAM_EXTENSIONS: readonly string[] = ['.com', '.exe', '.bat', '.cmd'];

/**
 * Which program a setting names: an absolute path, or a bare command name that is looked up on the
 * `PATH`. Never a path inside the workspace: a relative path is resolved against the project, which
 * is the repository, so whatever the repository committed at that place would run in the user's
 * name. `setting` is the setting's name, for the reason given when a value is refused.
 */
export function chooseExecutable(
  setting: string,
  configured: string | undefined,
  fallback: string,
  platform: NodeJS.Platform = process.platform,
): { readonly executable: string } | { readonly reason: string } {
  const value = configured?.trim();

  if (!value) {
    return { executable: fallback };
  }

  if (/["\r\n\t\0]/u.test(value)) {
    return { reason: `${setting} must be a plain path, without quotes.` };
  }

  if (platform === 'win32' && unsafeForCmd(value)) {
    return {
      reason: `${setting} contains a character that cmd.exe would act on. Use a path without % & | < > or !.`,
    };
  }

  const platformPath = platform === 'win32' ? path.win32 : path.posix;

  if (!platformPath.isAbsolute(value) && /[\\/]/u.test(value)) {
    return {
      reason: `${setting} must be an absolute path, or the name of a command on the PATH: a relative path would be resolved inside the workspace.`,
    };
  }

  return { executable: value };
}

export interface PathLookup {
  readonly environment: NodeJS.ProcessEnv;
  readonly isFile: (location: string) => boolean;
  readonly platform: NodeJS.Platform;
  /** What Windows adds to a name that has none of them; only the first match is used. */
  readonly windowsExtensions?: readonly string[];
  /** The workspace folders on this disk, in none of which a program is looked for. */
  readonly workspaceFolders: readonly string[];
}

/**
 * Finds a command on the PATH, counting only absolute entries outside every workspace folder: a
 * relative one is the project, and one inside a workspace folder is the repository's.
 */
export function findOnPath(name: string, lookup: PathLookup): string | undefined {
  const windows = lookup.platform === 'win32';
  const flavour = windows ? path.win32 : path.posix;
  const extensions = lookup.windowsExtensions ?? WINDOWS_PROGRAM_EXTENSIONS;
  const entries = Object.entries(lookup.environment).find(([key]) =>
    isPathVariable(key, lookup.platform),
  );
  const candidates = !windows
    ? [name]
    : extensions.includes(flavour.extname(name).toLowerCase())
      ? [name]
      : extensions.map((extension) => `${name}${extension}`);

  for (const entry of (entries?.[1] ?? '').split(flavour.delimiter)) {
    const directory = pathEntry(entry, lookup.platform);

    if (
      directory === undefined ||
      !isOutsideFolders(directory, lookup.workspaceFolders, lookup.platform)
    ) {
      continue;
    }

    for (const candidate of candidates) {
      const location = flavour.join(directory, candidate);

      if (lookup.isFile(location)) {
        return location;
      }
    }
  }

  return undefined;
}

/**
 * That `name` was not found, without a full stop, for the caller to add what to do. When folders on
 * the `PATH` were passed over as the workspace's, it says so, and why that is usually the home
 * folder opened as the workspace, so the user is not left looking for a program that is installed.
 */
export function notFoundOnPath(
  name: string,
  lookup: Pick<PathLookup, 'environment' | 'platform' | 'workspaceFolders'>,
): string {
  const flavour = lookup.platform === 'win32' ? path.win32 : path.posix;
  const value =
    Object.entries(lookup.environment).find(([key]) => isPathVariable(key, lookup.platform))?.[1] ??
    '';
  const skipped = value
    .split(flavour.delimiter)
    .map((entry) => pathEntry(entry, lookup.platform))
    .filter(
      (directory) =>
        directory !== undefined &&
        !isOutsideFolders(directory, lookup.workspaceFolders, lookup.platform),
    ).length;

  if (skipped === 0) {
    return `${name} was not found on the PATH`;
  }

  const folders =
    skipped === 1 ? '1 folder on the PATH was' : `${String(skipped)} folders on the PATH were`;

  return `${name} was not found on the PATH outside the workspace: ${folders} passed over because the workspace holds it, and nothing there is run. If you opened your home folder or another folder that holds your tools, open the project instead`;
}

export function isExecutableFile(location: string): boolean {
  try {
    if (!statSync(location).isFile()) {
      return false;
    }

    if (process.platform !== 'win32') {
      accessSync(location, constants.X_OK);
    }

    return true;
  } catch {
    return false;
  }
}

export interface ExecutableChoice {
  /** The setting's value; empty or undefined when it is not set. */
  readonly configured: string | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  /** The command looked up on the PATH when the setting names none. */
  readonly fallback: string;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  readonly setting: string;
  readonly windowsExtensions?: readonly string[];
  /** The workspace folders on this disk, in none of which a bare name is looked for. */
  readonly workspaceFolders: readonly string[];
}

/**
 * The program to start, as an absolute path, or why there is none. A path the user gave is used as
 * written; a bare name is looked up here, on the absolute entries of the `PATH` outside the
 * workspace, so that it is never left to the launcher, which on Windows looks in the project's
 * folder first.
 */
export function locateExecutable(
  choice: ExecutableChoice,
): { readonly executable: string } | { readonly reason: string } {
  const platform = choice.platform ?? process.platform;
  const chosen = chooseExecutable(choice.setting, choice.configured, choice.fallback, platform);

  if ('reason' in chosen) {
    return chosen;
  }

  if (/[\\/]/u.test(chosen.executable)) {
    return chosen;
  }

  const found = findOnPath(chosen.executable, {
    environment: choice.environment ?? process.env,
    isFile: choice.isFile ?? isExecutableFile,
    platform,
    ...(choice.windowsExtensions ? { windowsExtensions: choice.windowsExtensions } : {}),
    workspaceFolders: choice.workspaceFolders,
  });

  return found
    ? { executable: found }
    : {
        reason: `${notFoundOnPath(chosen.executable, {
          environment: choice.environment ?? process.env,
          platform,
          workspaceFolders: choice.workspaceFolders,
        })}. Set ${choice.setting}.`,
      };
}
