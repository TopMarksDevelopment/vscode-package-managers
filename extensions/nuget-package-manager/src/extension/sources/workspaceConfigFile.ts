import path from 'node:path';

import { isSymbolicLink } from '../../../../../src/family/extension/symbolicLink';

const EMPTY_NUGET_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources />
</configuration>
`;

/**
 * Creates the `NuGet.Config` a source is added to, when the workspace folder has none, and says
 * where. A link under that name is refused: it reads as absent when it points at nothing, and the
 * write would create what it points at, wherever that is.
 */
export async function createWorkspaceConfig(
  directory: string,
  write: (location: string, text: string) => Promise<void>,
): Promise<string> {
  const location = path.join(directory, 'NuGet.Config');

  if (await isSymbolicLink(location)) {
    throw new Error(
      'NuGet.Config in the workspace folder is a symbolic link, so nothing is written to it.',
    );
  }

  await write(location, EMPTY_NUGET_CONFIG);
  return location;
}

/**
 * Runs a `dotnet nuget … --configfile` command on the workspace `NuGet.Config`; every command that
 * changes the file passes through here. A repository can commit the file as a link to the user's own
 * `NuGet.Config`, or to anything else, and `dotnet` would rewrite whatever it points at, so a link is
 * refused before `dotnet` starts. The check runs when the command does, after any confirmation, so a
 * link swapped in while a dialog was open is refused too.
 */
export async function changeWorkspaceConfig(
  configFile: string,
  toArguments: (configFile: string) => string[],
  run: (arguments_: readonly string[]) => Promise<string>,
): Promise<void> {
  if (await isSymbolicLink(configFile)) {
    throw new Error(
      `${configFile} is a symbolic link, so nothing is written to it. Edit the file it points at.`,
    );
  }

  await run(toArguments(configFile));
}
