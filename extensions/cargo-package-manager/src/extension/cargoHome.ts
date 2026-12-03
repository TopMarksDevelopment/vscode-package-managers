import path from 'node:path';

import {
  isInside,
  isInsideWorkspaceFolder,
} from '../../../../src/family/extension/workspaceFolder';

/**
 * The folder whose configuration is the user's own: `CARGO_HOME` when it is an absolute path
 * outside every workspace folder, else the default place (`~/.cargo`). A relative `CARGO_HOME`
 * would be read in whichever folder the extension host runs in, and one inside a workspace folder
 * (by name, or once every link is resolved) is the repository's: either would make the repository's
 * `.cargo/config.toml` the user's own, and send it a token once trusted.
 */
export async function userCargoHome(
  configured: string | undefined,
  fallback: string | undefined,
  workspaceFolders: readonly string[],
): Promise<string | undefined> {
  if (!configured || !path.isAbsolute(configured)) {
    return fallback;
  }

  const byName = workspaceFolders.some((folder) => isInside(configured, folder));
  // The check looks at the folder a file would be in, so ask about a file inside the home.
  const byRealPath =
    byName ||
    (await isInsideWorkspaceFolder(path.join(configured, 'config.toml'), workspaceFolders));

  return byRealPath ? fallback : configured;
}
