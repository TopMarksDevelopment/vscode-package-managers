import * as vscode from 'vscode';

import { enabledExcludePatterns, excludeGlob } from './discoveryExcludes';

export interface WorkspaceSearch {
  /** Folders this manager never reads a project from, beside the common ones. */
  readonly excludedFolders: readonly string[];
  /** At most this many files are returned, across every workspace folder. */
  readonly maxResults?: number;
  /**
   * Whether the user's `files.exclude` and `search.exclude` apply. Off for a file whose presence
   * only makes the manager more careful (a `uv.toml` that names an index, an environment, a
   * `go.work`): the workspace's own settings, which apply before trust, must not be able to hide
   * it and so loosen what is done with the projects beside it.
   */
  readonly userExcludes?: boolean;
}

/**
 * The files matching `include` in every workspace folder, leaving out the common folders, the
 * manager's own and, by default, what the user's excludes for that folder leave out. Each folder is
 * searched with its own settings, since a multi-root workspace can set them per folder.
 */
export async function findWorkspaceFiles(
  include: string,
  search: WorkspaceSearch,
): Promise<vscode.Uri[]> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const found = await Promise.all(
    folders.map((folder) =>
      vscode.workspace.findFiles(
        new vscode.RelativePattern(folder, include),
        excludeGlob(
          search.excludedFolders,
          search.userExcludes === false ? [] : userExcludePatterns(folder.uri),
        ).glob,
        search.maxResults,
      ),
    ),
  );
  const all = found.flat();

  return search.maxResults === undefined ? all : all.slice(0, search.maxResults);
}

function userExcludePatterns(scope: vscode.Uri): string[] {
  return [
    ...enabledExcludePatterns(vscode.workspace.getConfiguration('files', scope).get('exclude')),
    ...enabledExcludePatterns(vscode.workspace.getConfiguration('search', scope).get('exclude')),
  ];
}
