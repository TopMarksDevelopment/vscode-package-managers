import { locateExecutable } from '../../../../../src/family/extension/executable';

export const DOTNET_PATH_SETTING = 'topMarksNuGetPackageManager.dotnetPath';

/** `dotnet` is a native program on every platform, so a `.cmd` or `.bat` of that name is not it. */
const DOTNET_EXTENSIONS = ['.com', '.exe'];

/**
 * The `dotnet` to run, as an absolute path, or why there is none. It is looked up here and never
 * left to the launcher: Windows starts a bare name from the working directory first, and every
 * `dotnet` call here runs in the workspace folder.
 */
export function resolveDotnet(options: {
  readonly configured: string | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /** The workspace folders on this disk, in none of which `dotnet` is looked for. */
  readonly workspaceFolders: readonly string[];
}): { readonly executable: string } | { readonly reason: string } {
  return locateExecutable({
    configured: options.configured,
    fallback: 'dotnet',
    setting: DOTNET_PATH_SETTING,
    windowsExtensions: DOTNET_EXTENSIONS,
    workspaceFolders: options.workspaceFolders,
    ...(options.environment ? { environment: options.environment } : {}),
    ...(options.isFile ? { isFile: options.isFile } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
  });
}
