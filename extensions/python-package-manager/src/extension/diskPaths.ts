import path from 'node:path';

/**
 * The folder that holds a folder, by the disk's own rules; undefined at the root of the disk, which
 * on Windows is a drive's root (`C:\`) or a share's (`\\server\share\`), where `dirname` returns its
 * argument.
 */
export function parentFolderPath(
  folder: string,
  flavour: typeof path.posix = path,
): string | undefined {
  const above = flavour.dirname(folder);

  return above === folder ? undefined : above;
}
