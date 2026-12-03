import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import {
  chooseExecutable as chooseNamedExecutable,
  findOnPath as findOnSearchPath,
  isExecutableFile,
  notFoundOnPath,
} from '../../../../src/family/extension/executable';
import type { PathLookup } from '../../../../src/family/extension/executable';
import { firstLine, stripAnsi, withoutNoticesUnlessAlone } from './commandOutput';

export type { PathLookup };

export const COMPOSER_PATH_SETTING = 'topMarksComposerPackageManager.composerPath';

const DEFAULT_EXECUTABLE = 'composer';

export type ComposerStatus =
  | { readonly available: true; readonly executable: string; readonly version: string }
  | { readonly available: false; readonly reason: string };

/** Which program to run: an absolute path or a bare name, never a path inside the workspace. */
export function chooseExecutable(
  configured: string | undefined,
  platform: NodeJS.Platform = process.platform,
): { readonly executable: string } | { readonly reason: string } {
  return chooseNamedExecutable(COMPOSER_PATH_SETTING, configured, DEFAULT_EXECUTABLE, platform);
}

/**
 * Finds a command on the PATH by the family's rule: only absolute entries outside every workspace
 * folder count, by name and once links are resolved. A relative one is the project.
 */
export function findOnPath(name: string, lookup: PathLookup): string | undefined {
  return findOnSearchPath(name, lookup);
}

/** The version Composer reports, from the line it prints however much PHP prints around it. */
export function parseComposerVersion(
  output: string,
): { readonly major: number; readonly text: string } | undefined {
  const match = /Composer version ((\d+)\.\d+\S*)/u.exec(stripAnsi(output));

  return match?.[1] && match[2] ? { major: Number(match[2]), text: match[1] } : undefined;
}

/**
 * The oldest Composer this extension is tested against: 2.7.8, the lowest version on which every
 * assertion of the real-Composer suites holds. Before it, Composer orders credentials as 2.6 does,
 * with a project's `auth.json` above `COMPOSER_AUTH`, where this extension puts them the other way
 * round (see the design's Sources section). An older Composer 2 is not refused, since it mostly
 * works; the view says so.
 */
export const OLDEST_TESTED_COMPOSER = { major: 2, minor: 7, patch: 8 } as const;

/**
 * What the view says of a Composer 2 older than the oldest tested, or nothing. A version with no
 * patch number (a development build of a minor release) is older than every release of it.
 */
export function olderThanMinimumWarning(version: string): string | undefined {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/u.exec(version);

  if (!match?.[1] || !match[2]) {
    return undefined;
  }

  const found = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  const oldest = [
    OLDEST_TESTED_COMPOSER.major,
    OLDEST_TESTED_COMPOSER.minor,
    OLDEST_TESTED_COMPOSER.patch,
  ];
  const older = found.some(
    (part, index) =>
      part < (oldest[index] ?? 0) && found.slice(0, index).every((c, i) => c === oldest[i]),
  );

  return older
    ? `Composer ${version} is older than ${oldest.join('.')}, the oldest this extension is tested with. Changes still run, but what Composer does can differ from what this view expects (before 2.7.8 a project's auth.json beats COMPOSER_AUTH, for one). Update Composer, or point ${COMPOSER_PATH_SETTING} at a newer one.`
    : undefined;
}

/** Turns the answer to `composer --version` into whether changes can be made, and why not if not. */
export function interpretProbe(executable: string, result: CommandResult): ComposerStatus {
  if (result.code !== 0) {
    // A missing program is said one way by Node and two by cmd.exe.
    return /\bENOENT\b|The system cannot find the (?:file|path) specified/u.test(result.output) ||
      result.output.includes(`'${executable}' is not recognized`)
      ? { available: false, reason: notFoundAt(executable) }
      : {
          available: false,
          reason: `Composer could not be run: ${firstLine(withoutNoticesUnlessAlone(result.output))}`,
        };
  }

  const version = parseComposerVersion(result.output);

  if (!version) {
    return { available: false, reason: "Composer's version could not be read from its output." };
  }

  if (version.major < 2) {
    return {
      available: false,
      reason: `Composer ${version.text} is not supported. Install Composer 2.`,
    };
  }

  return { available: true, executable, version: version.text };
}

function notFoundAt(executable: string): string {
  return `Composer was not found at ${executable}. Check ${COMPOSER_PATH_SETTING}.`;
}

/** Why there is no Composer, saying so when a folder on the `PATH` was passed over. */
function notOnPath(
  lookup: Pick<PathLookup, 'environment' | 'platform' | 'workspaceFolders'>,
): string {
  return `${notFoundOnPath('Composer', lookup)}. Install Composer 2, or set ${COMPOSER_PATH_SETTING}.`;
}

export interface ComposerLocatorOptions {
  readonly configuredPath: () => string | undefined;
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /**
   * The workspace folders on this disk, in none of which the program is looked for; read at each
   * lookup.
   */
  readonly workspaceFolders: () => readonly string[];
  /** Runs `composer --version` for an executable, from a directory no project can influence. */
  readonly probe: (executable: string) => Promise<CommandResult>;
}

/** Finds Composer and asks each executable for its version once. */
export class ComposerLocator {
  private readonly statuses = new Map<string, Promise<ComposerStatus>>();

  public constructor(private readonly options: ComposerLocatorOptions) {}

  public status(): Promise<ComposerStatus> {
    const platform = this.options.platform ?? process.platform;
    const choice = chooseExecutable(this.options.configuredPath(), platform);

    if ('reason' in choice) {
      return Promise.resolve({ available: false, reason: choice.reason });
    }

    const lookup = {
      environment: (this.options.environment ?? ((): NodeJS.ProcessEnv => process.env))(),
      platform,
      workspaceFolders: this.options.workspaceFolders(),
    };
    const executable = /[\\/]/u.test(choice.executable)
      ? choice.executable
      : findOnPath(choice.executable, {
          environment: lookup.environment,
          isFile: this.options.isFile ?? isExecutableFile,
          platform,
          workspaceFolders: lookup.workspaceFolders,
        });

    if (!executable) {
      return Promise.resolve({ available: false, reason: notOnPath(lookup) });
    }

    let known = this.statuses.get(executable);

    if (!known) {
      known = this.options.probe(executable).then(
        (result) => interpretProbe(executable, result),
        (error: unknown): ComposerStatus => ({
          available: false,
          reason: `Composer could not be run: ${toErrorMessage(error)}`,
        }),
      );
      this.statuses.set(executable, known);
    }

    return known;
  }

  /** Forgets what was found, so installing Composer or fixing the PATH needs no reload. */
  public clear(): void {
    this.statuses.clear();
  }
}
