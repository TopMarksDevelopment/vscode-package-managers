import { realpathSync } from 'node:fs';
import path from 'node:path';

import { isInside } from './workspaceFolder';

/**
 * The family's rule for the `PATH` a tool is found on and run with: a tool is run in a project's
 * folder, so a relative or empty entry is the project itself, and an entry inside any workspace
 * folder is the repository's to fill. Only absolute entries outside every workspace folder count,
 * by name and once links are resolved. Every manager's runner gives its tool a `PATH` by this rule,
 * and `findOnPath` looks every program up by it.
 */

/**
 * Whether an absolute `directory` is outside every one of `folders`, by name (in any case where
 * the platform does not tell case apart) and by real path: an entry outside by name can be a link
 * into a folder, and a folder can itself be reached by a link. A folder not made yet is judged by
 * the nearest one that exists, under which it would be made.
 */
export function isOutsideFolders(
  directory: string,
  folders: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  const windows = platform === 'win32';
  const flavour = windows ? path.win32 : path.posix;
  const fold = (text: string): string =>
    windows || platform === 'darwin' ? text.toLowerCase() : text;
  const named = fold(flavour.resolve(directory));

  if (folders.some((folder) => isInside(named, fold(flavour.resolve(folder)), flavour))) {
    return false;
  }

  // A path of another platform's form names nothing on this disk, so it has no real path here.
  if (windows !== (process.platform === 'win32')) {
    return true;
  }

  const real = existingRealFolder(directory);

  return (
    real === undefined ||
    !folders.some((folder) => {
      const root = realPathOf(folder);

      return root !== undefined && isInside(real, root);
    })
  );
}

/**
 * A `PATH` entry as it is judged and as it is passed on, which are one string, or undefined when it
 * is dropped. On Linux and macOS an entry is taken as written: no lookup there trims or unquotes,
 * so an entry with a space or a quote before it is relative, which is the project. On Windows one
 * wrapping pair of quotes and the white space around it are taken off; an entry that still holds a
 * quote is dropped (a tool may read it without its quotes, as another folder), and so is one whose
 * root is not a drive or a network share (`\tools` is resolved on whichever drive the tool is run
 * on, and `\\?\` and `\\.\` are device paths), and one with a part that ends in a period or a
 * space, which Windows opens without it. What is kept is normalised, `..` included, so the tool
 * looks in the folder that was judged and not, through a link, in the one a `..` after the link
 * would reach.
 */
export function pathEntry(entry: string, platform: NodeJS.Platform): string | undefined {
  const windows = platform === 'win32';
  const flavour = windows ? path.win32 : path.posix;
  const directory = windows ? entry.trim().replace(/^"(.*)"$/u, '$1') : entry;

  if (directory === '' || !flavour.isAbsolute(directory)) {
    return undefined;
  }

  if (
    windows &&
    (directory.includes('"') ||
      !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+)/u.test(directory))
  ) {
    return undefined;
  }

  const normal = flavour.normalize(directory);
  const { root } = flavour.parse(normal);

  // Windows opens `app.\bin` and `app \bin` as `app\bin`; this code would judge another name.
  if (
    windows &&
    normal
      .slice(root.length)
      .split(/[\\/]/u)
      .some((part) => /[. ]$/u.test(part))
  ) {
    return undefined;
  }

  return normal.length > root.length ? normal.replace(/[\\/]+$/u, '') : normal;
}

/**
 * The entries of a `PATH` value that are absolute and outside every one of `folders`, each in the
 * form it was judged in (`pathEntry`).
 */
export function entriesOutside(
  value: string,
  folders: readonly string[],
  platform: NodeJS.Platform,
): string[] {
  const flavour = platform === 'win32' ? path.win32 : path.posix;

  return value
    .split(flavour.delimiter)
    .map((entry) => pathEntry(entry, platform))
    .filter(
      (directory): directory is string =>
        directory !== undefined && isOutsideFolders(directory, folders, platform),
    );
}

/**
 * Whether a variable is the `PATH`: on Windows in any case, as Windows reads it; elsewhere only the
 * exact name, since `Path` and `path` are other variables there.
 */
export function isPathVariable(name: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? name.toUpperCase() === 'PATH' : name === 'PATH';
}

/** What a tool is started with, or why it is not started. */
export type ToolEnvironment = { readonly env: NodeJS.ProcessEnv } | { readonly reason: string };

/**
 * The environment with each spelling of `PATH` left with only the entries outside `folders`, or a
 * reason to start nothing when any spelling is left with none, or there is no `PATH`. A `PATH` that
 * is set and empty is one empty entry, which a POSIX lookup reads as the current directory, the
 * project; with none at all, Python's lookup falls back to a list that begins with it. So the tool
 * is not started, rather than started where it could find the project's program.
 */
export function withPathOutside(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  folders: readonly string[],
): ToolEnvironment {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const filtered = { ...env };
  const keys = Object.keys(filtered).filter((name) => isPathVariable(name, platform));

  for (const key of keys) {
    filtered[key] = entriesOutside(filtered[key] ?? '', folders, platform).join(flavour.delimiter);
  }

  return keys.length === 0 || keys.some((key) => filtered[key] === '')
    ? {
        reason:
          'Nothing was run: no folder on the PATH is outside the workspace, so the program could find one of the workspace’s own. Add the folder that holds it to the PATH.',
      }
    : { env: filtered };
}

function realPathOf(location: string): string | undefined {
  try {
    return realpathSync.native(location);
  } catch {
    return undefined;
  }
}

function existingRealFolder(folder: string): string | undefined {
  for (let current = folder; ; current = path.dirname(current)) {
    const real = realPathOf(current);

    if (real !== undefined) {
      return real;
    }

    if (path.dirname(current) === current) {
      return undefined;
    }
  }
}
