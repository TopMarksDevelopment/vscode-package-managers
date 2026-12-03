import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import { isExecutableFile, locateExecutable } from '../../../../src/family/extension/executable';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';

export const GO_PATH_SETTING = 'topMarksGoPackageManager.goPath';

/**
 * The first Go that reads `GOTOOLCHAIN` (1.21), which every run sets to `local`; an older Go ignores
 * it and has no toolchain switch to stop. What this design observed was seen with Go 1.24.7.
 */
export const MINIMUM_GO = { major: 1, minor: 21 } as const;

export type GoStatus =
  | { readonly available: true; readonly executable: string; readonly version: string }
  | { readonly available: false; readonly reason: string };

/** The version `go version` prints (`go version go1.24.7 linux/amd64`), release candidates included. */
export function parseGoVersion(
  output: string,
): { readonly major: number; readonly minor: number; readonly text: string } | undefined {
  const match = /^go version go((\d+)\.(\d+)(?:\.\d+|(?:rc|beta)\d+)?)\b/mu.exec(output);

  return match?.[1] && match[2] && match[3]
    ? { major: Number(match[2]), minor: Number(match[3]), text: match[1] }
    : undefined;
}

const firstLine = (text: string): string => {
  const line =
    text
      .split(/\r?\n/u)
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate !== '') ?? '';

  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
};

/** Turns the answer to `go version` into whether changes can be made, and why not if not. */
export function interpretProbe(executable: string, result: CommandResult): GoStatus {
  if (result.code !== 0) {
    return /\bENOENT\b|The system cannot find the (?:file|path) specified/u.test(result.output)
      ? {
          available: false,
          reason: `Go was not found at ${executable}. Check ${GO_PATH_SETTING}.`,
        }
      : {
          available: false,
          reason: `Go could not be run: ${toErrorMessage(new Error(firstLine(result.output)))}`,
        };
  }

  const version = parseGoVersion(result.output);

  if (!version) {
    return { available: false, reason: "Go's version could not be read from its output." };
  }

  if (
    version.major < MINIMUM_GO.major ||
    (version.major === MINIMUM_GO.major && version.minor < MINIMUM_GO.minor)
  ) {
    return {
      available: false,
      reason: `Go ${version.text} is not supported: changes need Go ${String(MINIMUM_GO.major)}.${String(MINIMUM_GO.minor)} or newer, which can be told not to switch toolchain.`,
    };
  }

  return { available: true, executable, version: version.text };
}

export interface GoLocatorOptions {
  readonly configuredPath: () => string | undefined;
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /**
   * The workspace folders on this disk, in none of which the program is looked for; read at each
   * lookup.
   */
  readonly workspaceFolders: () => readonly string[];
  /** Runs `go version` for an executable, from a directory no project can influence. */
  readonly probe: (executable: string) => Promise<CommandResult>;
}

/** Finds Go and asks each executable for its version once. */
export class GoLocator {
  private readonly statuses = new Map<string, Promise<GoStatus>>();

  public constructor(private readonly options: GoLocatorOptions) {}

  public status(): Promise<GoStatus> {
    const platform = this.options.platform ?? process.platform;
    // On Windows Go is `go.exe`; a script could not be started without cmd.exe, which is never used.
    const found = locateExecutable({
      configured: this.options.configuredPath(),
      environment: (this.options.environment ?? ((): NodeJS.ProcessEnv => process.env))(),
      fallback: 'go',
      isFile: this.options.isFile ?? isExecutableFile,
      platform,
      setting: GO_PATH_SETTING,
      windowsExtensions: ['.exe'],
      workspaceFolders: this.options.workspaceFolders(),
    });

    if ('reason' in found) {
      return Promise.resolve({
        available: false,
        reason: found.reason.replace(/^go was not found/u, 'Go was not found'),
      });
    }

    const { executable } = found;
    let known = this.statuses.get(executable);

    if (!known) {
      known = this.options.probe(executable).then(
        (result) => interpretProbe(executable, result),
        (error: unknown): GoStatus => ({
          available: false,
          reason: `Go could not be run: ${toErrorMessage(error)}`,
        }),
      );
      this.statuses.set(executable, known);
    }

    return known;
  }

  /** Forgets what was found, so installing Go or fixing the PATH needs no reload. */
  public clear(): void {
    this.statuses.clear();
  }
}
