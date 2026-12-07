import * as vscode from 'vscode';

import { readTextUpTo } from '../../../../src/family/extension/fileText';
import { MAX_PROJECTS, PROJECT_SEARCH_LIMIT } from '../../../../src/family/extension/projectCap';
import { findWorkspaceFiles } from '../../../../src/family/extension/workspaceSearch';
import type { WorkspaceFiles } from './projects';
import { localFolders } from './projects';

/** Vendored sources and fixtures hold go.mod files of their own, which are not the project's. */
const EXCLUDED = ['vendor', 'testdata'];

/** Locations are URI strings, which keeps them serializable for the webview and for messages. */
export const vscodeWorkspaceFiles: WorkspaceFiles = {
  displayPath: (location) => vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),

  async findFiles() {
    const [goMods, goWorks] = await Promise.all([
      findWorkspaceFiles('**/go.mod', {
        excludedFolders: EXCLUDED,
        maxResults: PROJECT_SEARCH_LIMIT,
      }),
      // A go.work only decides which modules belong together, so the workspace's own settings,
      // which apply before trust, do not hide one.
      findWorkspaceFiles('**/go.work', {
        excludedFolders: EXCLUDED,
        maxResults: MAX_PROJECTS,
        userExcludes: false,
      }),
    ]);

    // Only files on this machine's disk: a folder of another scheme is not a local folder.
    const local = (uris: readonly vscode.Uri[]): string[] =>
      uris.filter((uri) => uri.scheme === 'file').map((uri) => uri.toString());

    return { goMods: local(goMods), goWorks: local(goWorks) };
  },

  folders: () => localFolders(vscode.workspace.workspaceFolders),

  join: (location, ...segments) =>
    vscode.Uri.joinPath(vscode.Uri.parse(location), ...segments).toString(),

  name: (location) => {
    const path = vscode.Uri.parse(location).path;
    return path.slice(path.lastIndexOf('/') + 1);
  },

  readText: (location, maxCharacters) => {
    const path = localPath(location);

    return path === undefined ? Promise.resolve(undefined) : readTextUpTo(path, maxCharacters);
  },
};

/**
 * The path on this disk of a location, or undefined for one of another scheme, whose `fsPath` would
 * name a local file it is not.
 */
export function localPath(location: string): string | undefined {
  const uri = vscode.Uri.parse(location);

  return uri.scheme === 'file' ? uri.fsPath : undefined;
}
