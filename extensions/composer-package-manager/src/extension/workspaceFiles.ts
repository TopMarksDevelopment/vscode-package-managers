import * as vscode from 'vscode';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { findWorkspaceFiles } from '../../../../src/family/extension/workspaceSearch';
import type { WorkspaceFiles } from './projects';

/** The search skips vendor trees up front: walking an installed tree is slow and finds nothing. */
const EXCLUDED = ['vendor', 'out', 'dist', 'build', 'coverage'];

/** Locations are URI strings, which keeps them serializable for the webview and for messages. */
export const vscodeWorkspaceFiles: WorkspaceFiles = {
  displayPath: (location) => vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),

  async findManifests() {
    // One more than is read, so a repository with too many is noticed rather than cut silently.
    const uris = await findWorkspaceFiles('**/composer.json', {
      excludedFolders: EXCLUDED,
      maxResults: MAX_PROJECTS + 1,
    });
    // Only files on this machine's disk: a project is run in its folder's `fsPath`, and a workspace
    // folder of another scheme, which a committed `.code-workspace` can list, still has one
    // (`x-any:/` gives `/`) that is not the project's.
    return uris.filter((uri) => uri.scheme === 'file').map((uri) => uri.toString());
  },

  join: (location, ...segments) =>
    vscode.Uri.joinPath(vscode.Uri.parse(location), ...segments).toString(),

  name: (location) => {
    const path = vscode.Uri.parse(location).path;
    return path.slice(path.lastIndexOf('/') + 1);
  },

  async readText(location) {
    const uri = vscode.Uri.parse(location);

    // The manager declares no virtual workspaces, so a location of another scheme is not read.
    if (uri.scheme !== 'file') {
      return undefined;
    }

    try {
      return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      return undefined;
    }
  },
};
