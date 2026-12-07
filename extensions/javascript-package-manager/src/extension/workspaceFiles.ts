import * as vscode from 'vscode';

import {
  FileTransaction,
  readEditableText,
  samePath,
  writeRefusal,
} from '../../../../src/family/extension/fileWrites';
import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { localFolderPaths } from '../../../../src/family/extension/workspaceFolder';
import { findWorkspaceFiles } from '../../../../src/family/extension/workspaceSearch';
import { foldersOnDisk, manifestsOnDisk } from './localFiles';
import type { WorkspaceFiles } from './projects';

/** Build output, which holds copies of the package.json files it was built from. */
const EXCLUDED = ['out', 'dist', 'build', '.next', '.nuxt', 'coverage'];

/** Locations are URI strings, which keeps them serializable for the webview and for messages. */
export const vscodeWorkspaceFiles: WorkspaceFiles = {
  directoriesToRoot(location) {
    const uri = vscode.Uri.parse(location);
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    const directories: string[] = [];
    let current = vscode.Uri.joinPath(uri, '..');

    // Stops at the workspace folder so a lockfile outside the opened folder is never trusted.
    for (;;) {
      directories.push(current.toString());

      if (!folder || current.toString() === folder.uri.toString()) {
        return directories;
      }

      const parent = vscode.Uri.joinPath(current, '..');

      if (parent.toString() === current.toString()) {
        return directories;
      }

      current = parent;
    }
  },

  displayPath: (location) => vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),

  async exists(location) {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.parse(location));
      return true;
    } catch {
      return false;
    }
  },

  async findManifests() {
    // One more than is read, so a repository with too many is noticed rather than cut silently.
    return manifestsOnDisk(
      await findWorkspaceFiles('**/package.json', {
        excludedFolders: EXCLUDED,
        maxResults: MAX_PROJECTS + 1,
      }),
    );
  },

  hasUnsavedChanges: (location) =>
    vscode.workspace.textDocuments.some(
      (document) => document.isDirty && document.uri.toString() === location,
    ),

  join: (directory, name) => vscode.Uri.joinPath(vscode.Uri.parse(directory), name).toString(),

  name: (location) => {
    const path = vscode.Uri.parse(location).path;
    return path.slice(path.lastIndexOf('/') + 1);
  },

  workspaceFolders: () => foldersOnDisk(vscode.workspace.workspaceFolders),

  // The family writer works on disk paths, so only a `file:` location is written. The extension
  // does not run in a virtual workspace, and a folder of another scheme in a mixed one is refused
  // rather than given a second writer without the link and folder checks.
  writeRefusal(location) {
    const uri = vscode.Uri.parse(location);

    if (uri.scheme !== 'file') {
      return Promise.resolve(
        `${uri.path.slice(uri.path.lastIndexOf('/') + 1)} is not a file on disk, so this view does not write it.`,
      );
    }

    return writeRefusal(uri.fsPath, localFolderPaths(vscode.workspace.workspaceFolders), (fsPath) =>
      vscode.workspace.textDocuments.some(
        (document) =>
          document.isDirty &&
          document.uri.scheme === 'file' &&
          samePath(document.uri.fsPath, fsPath),
      ),
    );
  },

  async writeText(location, text) {
    const uri = vscode.Uri.parse(location);

    if (uri.scheme !== 'file') {
      throw new Error('Only a file on disk is written.');
    }

    await new FileTransaction().write(uri.fsPath, text);
  },

  readEditableText(location, maxCharacters) {
    const uri = vscode.Uri.parse(location);

    if (uri.scheme !== 'file') {
      return Promise.reject(new Error('Only a file on disk is edited.'));
    }

    return readEditableText(uri.fsPath, maxCharacters);
  },

  async readText(location) {
    try {
      return new TextDecoder().decode(
        await vscode.workspace.fs.readFile(vscode.Uri.parse(location)),
      );
    } catch {
      return undefined;
    }
  },
};
