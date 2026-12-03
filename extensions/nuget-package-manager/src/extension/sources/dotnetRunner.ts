import { execFile } from 'node:child_process';

import { withoutCurrentDirectoryLookup } from '../../../../../src/family/extension/commandRunner';
import type { ToolEnvironment } from '../../../../../src/family/extension/pathEntries';
import { withPathOutside } from '../../../../../src/family/extension/pathEntries';
import { maskAddresses } from '../../../../../src/family/extension/sourcePlace';

/**
 * What `dotnet` is started with in `cwd`: the user's environment in English and without the logo,
 * with the family's rule against a lookup in the current directory, and a `PATH` of only the
 * entries outside `cwd` and every one of `workspaceFolders`, since `dotnet` runs in a workspace
 * folder and what it starts by name is looked up from there. With no entry left, nothing is
 * started.
 */
export function dotnetEnvironment(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string,
  workspaceFolders: readonly string[],
): ToolEnvironment {
  return withPathOutside(
    {
      ...withoutCurrentDirectoryLookup(base, platform),
      DOTNET_CLI_UI_LANGUAGE: 'en-US',
      DOTNET_NOLOGO: '1',
    },
    platform,
    [cwd, ...workspaceFolders],
  );
}

export interface DotnetRun {
  /** The user's environment; this process's own when not given. */
  readonly environment?: NodeJS.ProcessEnv;
  readonly workingDirectory: string;
  /** The workspace folders on this disk, none of whose `PATH` entries `dotnet` is given. */
  readonly workspaceFolders: readonly string[];
}

/**
 * Runs the .NET CLI to completion, by its full path and without a shell, under the family's `PATH`
 * rule, and gives what it printed. Rejects with the reason when nothing can be started.
 */
export function runDotnet(
  executable: string,
  arguments_: readonly string[],
  run: DotnetRun,
): Promise<string> {
  const started = dotnetEnvironment(
    run.environment ?? process.env,
    process.platform,
    run.workingDirectory,
    run.workspaceFolders,
  );

  if ('reason' in started) {
    return Promise.reject(new Error(started.reason));
  }

  return new Promise((resolve, reject) => {
    execFile(
      executable,
      arguments_,
      {
        cwd: run.workingDirectory,
        env: started.env,
        maxBuffer: 1024 * 1024,
        timeout: 30_000,
        windowsHide: true,
      },
      (error, standardOutput, standardError) => {
        if (error) {
          reject(dotnetFailure(arguments_, error, standardError));
          return;
        }

        resolve(standardOutput);
      },
    );
  });
}

/**
 * What a failed `dotnet` says, without its command line, which `execFile` puts in the message and
 * which holds the address of a source being added, and with any address the tool printed reduced to
 * its host.
 */
export function dotnetFailure(
  arguments_: readonly string[],
  error: Error & { code?: number | string | null | undefined },
  standardError: string,
): Error {
  // Only the leading words (`nuget add source`) name what was asked; what follows them is data.
  const words = arguments_.slice(0, 3);
  const stop = words.findIndex((word) => !/^[a-z]+$/u.test(word));
  const leading = stop < 0 ? words : words.slice(0, stop);
  const verb = ['dotnet', ...leading].join(' ');
  const said = standardError.trim();

  return new Error(
    maskAddresses(
      typeof error.code === 'number'
        ? `${verb} failed with exit code ${String(error.code)}${said ? `: ${said}` : '.'}`
        : `${verb} could not run: ${error.message.split('\n')[0] ?? ''}`,
    ),
  );
}
