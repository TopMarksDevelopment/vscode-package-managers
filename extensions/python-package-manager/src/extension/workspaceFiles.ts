import { readdir, realpath, stat } from 'node:fs/promises';

import * as vscode from 'vscode';

import { readTextIfPresent, readTextUpTo } from '../../../../src/family/extension/fileText';
import { filesOnDisk } from '../../../../src/family/extension/workspaceFolder';
import { findWorkspaceFiles } from '../../../../src/family/extension/workspaceSearch';
import { parentFolderPath } from './diskPaths';
import type { WorkspaceFiles } from './projects';
import { MAX_PROJECTS } from './projects';

/**
 * Folders that are never a project's own: the usual names of an environment, and what a build
 * leaves. An environment under any other name is found by its `pyvenv.cfg`.
 */
const EXCLUDED = [
  '.venv',
  'venv',
  '.tox',
  '.nox',
  '__pypackages__',
  'site-packages',
  'dist',
  'build',
  '.eggs',
];

/** The names a requirements file goes by, and any text file directly in a `requirements` folder. */
const REQUIREMENTS =
  '**/{requirements.txt,requirements-*.txt,requirements_*.txt,*-requirements.txt,*_requirements.txt,requirements/*.txt}';

/** Environments are looked for everywhere but in the folders every manager leaves out. */
const ENVIRONMENT_EXCLUDED: readonly string[] = [];

const projectSearch = { excludedFolders: EXCLUDED, maxResults: MAX_PROJECTS + 1 };

/** Locations are URI strings, which keeps them serializable for the webview and for messages. */
export const vscodeWorkspaceFiles: WorkspaceFiles = {
  displayPath: (location) => vscode.workspace.asRelativePath(vscode.Uri.parse(location), false),

  async findFiles() {
    // One more than is read, so a repository with too many is noticed rather than cut silently.
    const [pyprojects, requirements, environments, uvTomls] = await Promise.all([
      findWorkspaceFiles('**/pyproject.toml', projectSearch),
      findWorkspaceFiles(REQUIREMENTS, projectSearch),
      // These two only make the projects beside them more careful: an environment's own files are
      // not projects, and a uv.toml can name an index that keeps a project's names off PyPI. The
      // workspace's own settings, which apply before trust, must not hide either.
      findWorkspaceFiles('**/pyvenv.cfg', {
        excludedFolders: ENVIRONMENT_EXCLUDED,
        maxResults: MAX_PROJECTS,
        userExcludes: false,
      }),
      findWorkspaceFiles('**/uv.toml', { ...projectSearch, userExcludes: false }),
    ]);
    // Only files on this disk: a project's folder is where uv or Poetry runs.
    const strings = (uris: readonly vscode.Uri[]): string[] =>
      filesOnDisk(uris).map((uri) => uri.toString());

    return {
      environments: strings(environments),
      pyprojects: strings(pyprojects),
      requirements: strings(requirements),
      uvTomls: strings(uvTomls),
    };
  },

  // A uv workspace's members are read from the disk, not the search, which the workspace's own
  // settings can narrow; links are followed, as uv's `glob` follows them.
  isInWorkspace: (location) =>
    vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(location)) !== undefined,

  isFolder: async (location) => {
    const uri = vscode.Uri.parse(location);

    try {
      return uri.scheme === 'file' && (await stat(uri.fsPath)).isDirectory();
    } catch {
      return false;
    }
  },

  listFolder: async (folder) => {
    const uri = vscode.Uri.parse(folder);

    if (uri.scheme !== 'file') {
      return [];
    }

    const entries = await readdir(uri.fsPath, { withFileTypes: true });

    return Promise.all(
      entries.map(async (entry) => ({
        folder: entry.isSymbolicLink()
          ? await stat(vscode.Uri.joinPath(uri, entry.name).fsPath).then(
              (found) => found.isDirectory(),
              () => false,
            )
          : entry.isDirectory(),
        name: entry.name,
      })),
    );
  },

  join: (location, ...segments) =>
    vscode.Uri.joinPath(vscode.Uri.parse(location), ...segments).toString(),

  name: (location) => {
    const path = vscode.Uri.parse(location).path;
    return path.slice(path.lastIndexOf('/') + 1);
  },

  // By the disk's own rules, so a drive's root ends the walk on Windows as `/` does elsewhere.
  parent: (folder) => {
    const uri = vscode.Uri.parse(folder);
    const above = uri.scheme === 'file' ? parentFolderPath(uri.fsPath) : undefined;

    return above === undefined ? undefined : vscode.Uri.file(above).toString();
  },

  realPath: async (location) => {
    const uri = vscode.Uri.parse(location);

    if (uri.scheme !== 'file') {
      return undefined;
    }

    try {
      return vscode.Uri.file(await realpath(uri.fsPath)).toString();
    } catch {
      return undefined;
    }
  },

  // Only a file on this disk: a location of another scheme still has an `fsPath`, which names a
  // file of this disk the repository chose.
  readText: (location, maxCharacters) => {
    const uri = vscode.Uri.parse(location);

    return uri.scheme === 'file'
      ? readTextUpTo(uri.fsPath, maxCharacters)
      : Promise.resolve(undefined);
  },

  readTextIfPresent: (location, maxCharacters) => {
    const uri = vscode.Uri.parse(location);

    return uri.scheme === 'file'
      ? readTextIfPresent(uri.fsPath, maxCharacters)
      : Promise.resolve(undefined);
  },
};
