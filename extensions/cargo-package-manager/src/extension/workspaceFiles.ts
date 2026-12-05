import * as vscode from 'vscode';

import { readTextUpTo } from '../../../../src/family/extension/fileText';
import { findWorkspaceFiles } from '../../../../src/family/extension/workspaceSearch';
import type { WorkspaceFiles } from './projects';
import { MAX_MANIFESTS } from './projects';

/** Build output and vendored sources are skipped up front: each holds Cargo.toml files of crates. */
const EXCLUDED = ['target', 'vendor'];

/** Locations are URI strings, which keeps them serializable for the webview and for messages. */
export const vscodeWorkspaceFiles: WorkspaceFiles = {
  displayPath: (location) => vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),

  // Only a file on disk: a workspace folder of another scheme, which a committed `.code-workspace`
  // can list, still has an `fsPath`, and its files would be taken for local ones.
  async findManifests() {
    // One more than is read, so a repository with too many is noticed rather than cut silently.
    const uris = await findWorkspaceFiles('**/Cargo.toml', {
      excludedFolders: EXCLUDED,
      maxResults: MAX_MANIFESTS + 1,
    });
    return uris.filter((uri) => uri.scheme === 'file').map((uri) => uri.toString());
  },

  fsPath: (location) => vscode.Uri.parse(location).fsPath,

  join: (location, ...segments) =>
    vscode.Uri.joinPath(vscode.Uri.parse(location), ...segments).toString(),

  name: (location) => {
    const path = vscode.Uri.parse(location).path;
    return path.slice(path.lastIndexOf('/') + 1);
  },

  // The manager declares no virtual workspaces; a location of another scheme is not read as a path.
  readText: (location, maxCharacters) => {
    const uri = vscode.Uri.parse(location);

    return uri.scheme === 'file'
      ? readTextUpTo(uri.fsPath, maxCharacters)
      : Promise.resolve(undefined);
  },
};
