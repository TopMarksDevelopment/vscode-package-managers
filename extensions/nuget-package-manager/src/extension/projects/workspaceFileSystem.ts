import path from 'node:path';

import * as vscode from 'vscode';

import { samePath, writeRefusal } from '../../../../../src/family/extension/fileWrites';
import { localFolderPaths } from '../../../../../src/family/extension/workspaceFolder';
import type { ProjectFileSystem } from './projectContext';
import { startProjectWrites } from './projectWrites';
import { decodeText } from './textEncoding';

const DRIVE_ROOT_PATTERN = /^\/[A-Za-z]:$/u;

export const workspaceFileSystem = createWorkspaceFileSystem(vscode.workspace.fs);

/**
 * Reads go through `workspace.fs`; writes go through the family writer, which works on disk paths,
 * so only a `file:` location is written. The extension does not run in a virtual workspace, and a
 * folder of another scheme in a mixed one is refused rather than given a second writer without the
 * link and folder checks. `files` is replaceable so tests can simulate read failures that are hard to
 * create for real.
 */
export function createWorkspaceFileSystem(
  files: Pick<vscode.FileSystem, 'readFile'>,
): ProjectFileSystem {
  return {
    displayPath(location) {
      const uri = vscode.Uri.parse(location);
      const relative = vscode.workspace.asRelativePath(uri, false);
      return relative === uri.fsPath || relative === uri.toString() ? uri.fsPath : relative;
    },

    hasUnsavedChanges(location) {
      return vscode.workspace.textDocuments.some(
        (document) => document.isDirty && document.uri.toString() === location,
      );
    },

    join(directory, name) {
      return vscode.Uri.joinPath(vscode.Uri.parse(directory), name).toString();
    },

    parentDirectory(location) {
      const uri = vscode.Uri.parse(location);
      const current = uri.path.replace(/\/+$/u, '') || '/';

      if (current === '/' || DRIVE_ROOT_PATTERN.test(current)) {
        return undefined;
      }

      return uri.with({ path: path.posix.dirname(current) }).toString();
    },

    async readText(location) {
      const contents = await readBytes(files, vscode.Uri.parse(location));
      return contents === undefined ? undefined : decodeText(contents);
    },

    startWrites: () => startProjectWrites(fsPathOf),

    async writeRefusal(location) {
      const uri = vscode.Uri.parse(location);

      if (uri.scheme !== 'file') {
        return `${path.posix.basename(uri.path)} is not a file on disk, so this view does not write it.`;
      }

      return writeRefusal(
        uri.fsPath,
        localFolderPaths(vscode.workspace.workspaceFolders),
        (fsPath) =>
          vscode.workspace.textDocuments.some(
            (document) =>
              document.isDirty &&
              document.uri.scheme === 'file' &&
              samePath(document.uri.fsPath, fsPath),
          ),
      );
    },
  };
}

function fsPathOf(location: string): string {
  const uri = vscode.Uri.parse(location);

  if (uri.scheme !== 'file') {
    throw new Error(`${path.posix.basename(uri.path)} is not a file on disk.`);
  }

  return uri.fsPath;
}

async function readBytes(
  files: Pick<vscode.FileSystem, 'readFile'>,
  uri: vscode.Uri,
): Promise<Uint8Array | undefined> {
  try {
    return await files.readFile(uri);
  } catch (error) {
    // MSBuild's upward search treats an unreadable file as absent, so a locked file above the
    // workspace must not stop discovery.
    if (
      error instanceof vscode.FileSystemError &&
      (error.code === 'FileNotFound' || error.code === 'NoPermissions')
    ) {
      return undefined;
    }

    throw error;
  }
}
