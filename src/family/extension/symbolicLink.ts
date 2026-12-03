import { lstat } from 'node:fs/promises';

/**
 * Whether the last part of a path is a symbolic link, to a file, a folder or nothing. A repository
 * can commit a link under the name of a file the extension writes (`.npmrc`, `NuGet.Config`), and
 * a write goes through it to whatever it points at, which may be a file outside the workspace. A
 * folder on the way to the file being a link says nothing: a workspace may sit behind one.
 */
export async function isSymbolicLink(location: string): Promise<boolean> {
  try {
    return (await lstat(location)).isSymbolicLink();
  } catch {
    return false;
  }
}
