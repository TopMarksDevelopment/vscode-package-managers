import * as vscode from 'vscode';

import { readTextUpTo } from '../../../../src/family/extension/fileText';
import { PROJECT_SEARCH_LIMIT } from '../../../../src/family/extension/projectCap';
import { filesOnDisk } from '../../../../src/family/extension/workspaceFolder';
import { findWorkspaceFiles } from '../../../../src/family/extension/workspaceSearch';
import type { WorkspaceFiles } from './projects';

/**
 * Folders that are never a project's own: what pub and Flutter's tooling write (which holds copies
 * of other packages' pubspecs). Version control and other ecosystems' packages are left out for
 * every manager.
 */
const EXCLUDED = [
  '.dart_tool',
  'build',
  '.pub-cache',
  '.pub',
  '.symlinks',
  '.plugin_symlinks',
  'ephemeral',
];

/** Locations are URI strings, which keeps them serializable for the webview and for messages. */
export const vscodeWorkspaceFiles: WorkspaceFiles = {
  displayPath: (location) => vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),

  async findFiles() {
    const pubspecs = await findWorkspaceFiles('**/pubspec.yaml', {
      excludedFolders: EXCLUDED,
      maxResults: PROJECT_SEARCH_LIMIT,
    });

    // Only files on this disk: a project's folder is where pub runs.
    return { pubspecs: filesOnDisk(pubspecs).map((uri) => uri.toString()) };
  },

  join: (location, ...segments) =>
    vscode.Uri.joinPath(vscode.Uri.parse(location), ...segments).toString(),

  // Only a file on this disk: a location of another scheme still has an `fsPath`, which names a
  // file of this disk the repository chose.
  readText: (location, maxCharacters) => {
    const uri = vscode.Uri.parse(location);

    return uri.scheme === 'file'
      ? readTextUpTo(uri.fsPath, maxCharacters)
      : Promise.resolve(undefined);
  },
};
