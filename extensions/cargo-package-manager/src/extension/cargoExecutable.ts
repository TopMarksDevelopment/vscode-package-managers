import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import { isExecutableFile, locateExecutable } from '../../../../src/family/extension/executable';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';

export const CARGO_PATH_SETTING = 'topMarksCargoPackageManager.cargoPath';

/** The first Cargo with `cargo remove`; `cargo add` came in 1.62, `cargo remove` in 1.66. */
export const MINIMUM_CARGO = { major: 1, minor: 66 } as const;

export type CargoStatus =
  | { readonly available: true; readonly executable: string; readonly version: string }
  | { readonly available: false; readonly reason: string };

/** The version Cargo reports, from the line it prints however much rustup prints around it. */
export function parseCargoVersion(
  output: string,
): { readonly major: number; readonly minor: number; readonly text: string } | undefined {
  const match = /^cargo ((\d+)\.(\d+)\.\d+\S*)/mu.exec(output);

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

/** Turns the answer to `cargo --version` into whether changes can be made, and why not if not. */
export function interpretProbe(executable: string, result: CommandResult): CargoStatus {
  if (result.code !== 0) {
    return /\bENOENT\b|The system cannot find the (?:file|path) specified/u.test(result.output)
      ? {
          available: false,
          reason: `Cargo was not found at ${executable}. Check ${CARGO_PATH_SETTING}.`,
        }
      : {
          available: false,
          reason: `Cargo could not be run: ${toErrorMessage(new Error(firstLine(result.output)))}`,
        };
  }

  const version = parseCargoVersion(result.output);

  if (!version) {
    return { available: false, reason: "Cargo's version could not be read from its output." };
  }

  if (
    version.major < MINIMUM_CARGO.major ||
    (version.major === MINIMUM_CARGO.major && version.minor < MINIMUM_CARGO.minor)
  ) {
    return {
      available: false,
      reason: `Cargo ${version.text} is not supported: changes need Cargo ${String(MINIMUM_CARGO.major)}.${String(MINIMUM_CARGO.minor)} or newer, which has \`cargo remove\`.`,
    };
  }

  return { available: true, executable, version: version.text };
}

export interface CargoLocatorOptions {
  readonly configuredPath: () => string | undefined;
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /**
   * The workspace folders on this disk, in none of which the program is looked for; read at each
   * lookup.
   */
  readonly workspaceFolders: () => readonly string[];
  /** Runs `cargo --version` for an executable, from a directory no project can influence. */
  readonly probe: (executable: string) => Promise<CommandResult>;
}

/** Finds Cargo and asks each executable for its version once. */
export class CargoLocator {
  private readonly statuses = new Map<string, Promise<CargoStatus>>();

  public constructor(private readonly options: CargoLocatorOptions) {}

  public status(): Promise<CargoStatus> {
    const platform = this.options.platform ?? process.platform;
    // On Windows Cargo is `cargo.exe`; a script could not be started without cmd.exe, which is never used.
    const found = locateExecutable({
      configured: this.options.configuredPath(),
      environment: (this.options.environment ?? ((): NodeJS.ProcessEnv => process.env))(),
      fallback: 'cargo',
      isFile: this.options.isFile ?? isExecutableFile,
      platform,
      setting: CARGO_PATH_SETTING,
      windowsExtensions: ['.exe'],
      workspaceFolders: this.options.workspaceFolders(),
    });

    if ('reason' in found) {
      return Promise.resolve({
        available: false,
        reason: found.reason.replace(/^cargo was not found/u, 'Cargo was not found'),
      });
    }

    const { executable } = found;
    let known = this.statuses.get(executable);

    if (!known) {
      known = this.options.probe(executable).then(
        (result) => interpretProbe(executable, result),
        (error: unknown): CargoStatus => ({
          available: false,
          reason: `Cargo could not be run: ${toErrorMessage(error)}`,
        }),
      );
      this.statuses.set(executable, known);
    }

    return known;
  }

  /** Forgets what was found, so installing Cargo or fixing the PATH needs no reload. */
  public clear(): void {
    this.statuses.clear();
  }
}
