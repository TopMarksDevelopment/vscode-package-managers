import * as vscode from 'vscode';

import { readTextUpTo } from '../../../../src/family/extension/fileText';
import { isSymbolicLink } from '../../../../src/family/extension/symbolicLink';
import {
  isInsideWorkspaceFolder,
  localFolderPaths,
} from '../../../../src/family/extension/workspaceFolder';
import { findWorkspaceFiles } from '../../../../src/family/extension/workspaceSearch';
import type { WorkspaceFiles } from './files';

/** Folders that are never a project's own: a build's output and Maven's wrapper. */
const EXCLUDED = ['target', '.mvn'];

/** Locations are URI strings, which keeps them serializable for the webview and for messages. */
export const vscodeWorkspaceFiles: WorkspaceFiles = {
  displayPath: (location) => vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),

  async findPoms(max) {
    const uris = await findWorkspaceFiles('**/pom.xml', {
      excludedFolders: EXCLUDED,
      maxResults: max,
    });
    // Only files on this machine's disk: a folder of another scheme is not a local folder.
    return uris.filter((uri) => uri.scheme === 'file').map((uri) => uri.toString());
  },

  async isReadable(location) {
    const uri = vscode.Uri.parse(location);
    const folders = localFolderPaths(vscode.workspace.workspaceFolders);

    // The manager declares no virtual workspaces, so every location is a file on disk.
    return (
      uri.scheme === 'file' &&
      (await isInsideWorkspaceFolder(uri.fsPath, folders)) &&
      !(await isSymbolicLink(uri.fsPath))
    );
  },

  join: (location, relative) =>
    vscode.Uri.joinPath(vscode.Uri.parse(location), '..', ...relative.split('/')).toString(),

  readText: (location, maxCharacters) => {
    const uri = vscode.Uri.parse(location);

    return uri.scheme === 'file'
      ? readTextUpTo(uri.fsPath, maxCharacters)
      : Promise.resolve(undefined);
  },
};
