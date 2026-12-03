import { filesOnDisk, localFolders } from '../../../../src/family/extension/workspaceFolder';

/** An address as VS Code gives it, by the parts read here. */
interface AddressLike {
  readonly fsPath: string;
  readonly scheme: string;
  toString(): string;
}

/**
 * The found manifests that are on this disk, as URI strings. A file found under a workspace folder
 * of another scheme, which a committed `.code-workspace` can list, still has an `fsPath`, which
 * names a file of this disk the repository chose.
 */
export function manifestsOnDisk(found: readonly AddressLike[]): string[] {
  return filesOnDisk(found).map((uri) => uri.toString());
}

/** The workspace folders that are on this disk, as URI strings. */
export function foldersOnDisk(
  folders: readonly { readonly uri: AddressLike }[] | undefined,
): string[] {
  return localFolders(folders).map((folder) => folder.uri.toString());
}

/** The path a package manager runs in, or undefined when the folder is not on this disk. */
export function folderOnDisk(folder: AddressLike): string | undefined {
  return filesOnDisk([folder]).length > 0 ? folder.fsPath : undefined;
}
