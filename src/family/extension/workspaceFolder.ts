import { realpath } from 'node:fs/promises';
import path from 'node:path';

/** A workspace folder as VS Code gives it, by the two parts of its address read here. */
export interface WorkspaceFolderLike {
  readonly uri: { readonly fsPath: string; readonly scheme: string };
}

/**
 * The paths of the workspace folders that are on this disk. A folder of another scheme, which a
 * committed `.code-workspace` can list (`{"uri": "x-any:/"}`), still has an `fsPath` (`/`); taken
 * for a local folder, it would put every path on the disk inside the workspace.
 */
export function localFolderPaths(folders: readonly WorkspaceFolderLike[] | undefined): string[] {
  return localFolders(folders).map((folder) => folder.uri.fsPath);
}

/** The workspace folders that are on this disk, as given, for a caller that needs more than a path. */
export function localFolders<T extends WorkspaceFolderLike>(
  folders: readonly T[] | undefined,
): T[] {
  return (folders ?? []).filter((folder) => folder.uri.scheme === 'file');
}

/**
 * The files that are on this disk. A file found under a folder of another scheme still has an
 * `fsPath`, which names a file of this disk that the repository chose.
 */
export function filesOnDisk<T extends { readonly scheme: string }>(files: readonly T[]): T[] {
  return files.filter((file) => file.scheme === 'file');
}

/**
 * Whether the folder a file would be written into is inside one of the workspace folders once
 * every link is resolved, on both sides. A folder on the way to the file can be a link a repository
 * committed (a `.cargo` pointing at the user's own `~/.cargo`), and a write there would turn a
 * workspace write into a write of the user's file. A workspace that itself sits behind a link is
 * still inside. The file itself being a link is a separate check (`isSymbolicLink`).
 */
export async function isInsideWorkspaceFolder(
  fsPath: string,
  workspaceFolders: readonly string[],
): Promise<boolean> {
  // The nearest folder that exists: a folder not made yet is made under it.
  const folder = await existingRealFolder(path.dirname(fsPath));
  const roots = await Promise.all(
    workspaceFolders.map((root) => realpath(root).catch(() => undefined)),
  );

  return folder !== undefined && roots.some((root) => root !== undefined && isInside(folder, root));
}

async function existingRealFolder(folder: string): Promise<string | undefined> {
  for (let current = folder; ; current = path.dirname(current)) {
    try {
      return await realpath(current);
    } catch {
      if (path.dirname(current) === current) {
        return undefined;
      }
    }
  }
}

/**
 * Whether `location` is `root` or under it, by the names alone. Only `..` as a whole part leaves
 * the root: a folder named `..app` is inside.
 */
export function isInside(
  location: string,
  root: string,
  flavour: typeof path.posix = path,
): boolean {
  const inside = flavour.relative(root, location);
  const [first] = inside.split(flavour.sep);

  return first !== '..' && !flavour.isAbsolute(inside);
}
