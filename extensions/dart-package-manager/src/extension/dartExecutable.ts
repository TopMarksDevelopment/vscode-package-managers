import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import {
  chooseExecutable,
  findOnPath,
  isExecutableFile,
  locateExecutable,
  notFoundOnPath,
} from '../../../../src/family/extension/executable';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import { isValidVersion } from '../shared/names';

export const DART_PATH_SETTING = 'topMarksDartPackageManager.dartPath';
export const FLUTTER_SDK_PATH_SETTING = 'topMarksDartPackageManager.flutterSdkPath';

/** The first Dart with pub workspaces; changes are refused with an older one. */
export const MINIMUM_DART = { major: 3, minor: 6 } as const;

/** Which Dart a project's changes run: the Dart SDK's, or the one a Flutter SDK bundles. */
export type DartKind = 'dart' | 'flutter';

export type DartStatus =
  | {
      readonly available: true;
      readonly executable: string;
      /** For Flutter's own Dart: the SDK it belongs to, which is `FLUTTER_ROOT` when it runs. */
      readonly flutter?: { readonly root: string; readonly version?: string };
      readonly version: string;
    }
  | { readonly available: false; readonly reason: string };

/** The most of `flutter.version.json` that is read; Flutter writes a few hundred bytes. */
const MAX_FLUTTER_VERSION_FILE = 64 * 1024;

/** The version `dart --version` prints, wherever the line is in what it prints. */
export function parseDartVersion(output: string):
  | {
      readonly major: number;
      readonly minor: number;
      readonly patch: number;
      readonly text: string;
    }
  | undefined {
  const match =
    /^Dart SDK version: ((\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:[-+][0-9A-Za-z.+-]{1,128})?)(?=\s|$)/mu.exec(
      output,
    );

  return match?.[1] && match[2] && match[3] && match[4]
    ? { major: Number(match[2]), minor: Number(match[3]), patch: Number(match[4]), text: match[1] }
    : undefined;
}

/**
 * The Flutter version a Flutter SDK records in `bin/cache/flutter.version.json`, under the key pub
 * reads (`flutterVersion`, seen with Dart 3.14.1 and a stand-in Flutter root). Undefined when it
 * cannot be read as a version.
 */
export function parseFlutterVersion(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    const version =
      typeof value === 'object' && value !== null && Object.hasOwn(value, 'flutterVersion')
        ? (value as { flutterVersion?: unknown }).flutterVersion
        : undefined;

    return typeof version === 'string' && isValidVersion(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

const firstLine = (text: string): string => {
  const line =
    filterToolOutput(text)
      .split(/\r?\n/u)
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate !== '') ?? '';

  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
};

/** Turns the answer to `dart --version` into whether changes can be made, and why not if not. */
export function interpretProbe(executable: string, result: CommandResult): DartStatus {
  if (result.code !== 0) {
    return /\bENOENT\b|The system cannot find the (?:file|path) specified/u.test(result.output)
      ? {
          available: false,
          reason: `Dart was not found at ${executable}. Check ${DART_PATH_SETTING} or ${FLUTTER_SDK_PATH_SETTING}.`,
        }
      : {
          available: false,
          reason: `Dart could not be run: ${toErrorMessage(new Error(firstLine(result.output)))}`,
        };
  }

  const version = parseDartVersion(result.output);

  if (!version) {
    return { available: false, reason: "Dart's version could not be read from its output." };
  }

  if (
    version.major < MINIMUM_DART.major ||
    (version.major === MINIMUM_DART.major && version.minor < MINIMUM_DART.minor)
  ) {
    return {
      available: false,
      reason: `Dart ${version.text} is not supported: changes need Dart ${String(MINIMUM_DART.major)}.${String(MINIMUM_DART.minor)} or newer, which has pub workspaces.`,
    };
  }

  return { available: true, executable, version: version.text };
}

/** A Dart to run, and for Flutter's own, the Flutter SDK it belongs to. */
interface Located {
  readonly executable: string;
  readonly root?: string;
}

export interface DartLocatorOptions {
  /** The machine-scoped settings' values: nothing in a workspace takes part. */
  readonly configuredDartPath: () => string | undefined;
  readonly configuredFlutterSdkPath: () => string | undefined;
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /**
   * The workspace folders on this disk, in none of which the program is looked for; read at each
   * lookup.
   */
  readonly workspaceFolders: () => readonly string[];
  /** Runs `dart --version` for an executable, from a folder no project can influence. */
  readonly probe: (executable: string) => Promise<CommandResult>;
  /** Reads a file of the Flutter SDK the user chose; undefined when it cannot be read. */
  readonly readText?: (location: string) => Promise<string | undefined>;
  /** Where a symbolic link to the `flutter` launcher really is. */
  readonly realPath?: (location: string) => string;
}

async function readSmallFile(location: string): Promise<string | undefined> {
  try {
    const buffer = await readFile(location);

    return buffer.length > MAX_FLUTTER_VERSION_FILE ? undefined : buffer.toString('utf8');
  } catch {
    return undefined;
  }
}

function realPathOf(location: string): string {
  try {
    return realpathSync(location);
  } catch {
    return location;
  }
}

/**
 * The Dart a Flutter SDK keeps in its cache, `bin/cache/dart-sdk/bin/dart`, or why there is none:
 * the `flutter` and `dart` launchers that would fetch it are never started (decision D2).
 */
function cachedDart(
  root: string,
  platform: NodeJS.Platform,
  isFile: (location: string) => boolean,
): { readonly executable: string } | { readonly reason: string } {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const executable = flavour.join(
    root,
    'bin',
    'cache',
    'dart-sdk',
    'bin',
    platform === 'win32' ? 'dart.exe' : 'dart',
  );

  return isFile(executable)
    ? { executable }
    : {
        reason: `The Flutter SDK at ${root} has no Dart in its cache yet: run \`flutter\` once in a terminal, then Refresh. This view does not run the flutter launcher, which would download it.`,
      };
}

/**
 * Finds the Dart that runs a change, and asks each executable for its version once: the Dart SDK's
 * own (`dartPath`, else `dart` on the PATH), or, for a Flutter project, the Dart that the Flutter
 * SDK bundles (`flutterSdkPath`, else the folder above `flutter` on the PATH). The `flutter`
 * launcher is never started: it runs `git` and downloads into the SDK (decision D2). Nor is the
 * `dart` launcher beside it, which a Dart project would otherwise find as `dart`: that SDK's cached
 * Dart is used instead.
 */
export class DartLocator {
  private readonly statuses = new Map<string, Promise<DartStatus>>();

  public constructor(private readonly options: DartLocatorOptions) {}

  public async status(kind: DartKind): Promise<DartStatus> {
    const platform = this.options.platform ?? process.platform;
    const found: Located | { readonly reason: string } =
      kind === 'dart' ? this.locateDart(platform) : this.locateFlutter(platform);

    if ('reason' in found) {
      return { available: false, reason: found.reason };
    }

    const { executable, root } = found;

    if (platform === 'win32' && /\.(?:cmd|bat)$/iu.test(executable)) {
      return {
        available: false,
        reason: `${DART_PATH_SETTING} names a batch file, which could only be started through cmd.exe. Name dart.exe itself.`,
      };
    }

    const flutter =
      root !== undefined
        ? {
            root,
            ...(await this.flutterVersionOf(root, platform).then((version) =>
              version === undefined ? {} : { version },
            )),
          }
        : undefined;
    const key = `${kind}\0${executable}`;
    let known = this.statuses.get(key);

    if (!known) {
      known = this.options.probe(executable).then(
        (result) => interpretProbe(executable, result),
        (error: unknown): DartStatus => ({
          available: false,
          reason: `Dart could not be run: ${toErrorMessage(error)}`,
        }),
      );
      this.statuses.set(key, known);
    }

    const status = await known;

    return status.available && flutter ? { ...status, flutter } : status;
  }

  /** Forgets what was found, so installing Dart or changing a setting needs no reload. */
  public clear(): void {
    this.statuses.clear();
  }

  private environment(): NodeJS.ProcessEnv {
    return (this.options.environment ?? ((): NodeJS.ProcessEnv => process.env))();
  }

  private locateDart(platform: NodeJS.Platform): Located | { readonly reason: string } {
    // On Windows Dart is `dart.exe`; a script could not be started without cmd.exe, which is never used.
    const found = locateExecutable({
      configured: this.options.configuredDartPath(),
      environment: this.environment(),
      fallback: 'dart',
      isFile: this.options.isFile ?? isExecutableFile,
      platform,
      setting: DART_PATH_SETTING,
      windowsExtensions: ['.exe'],
      workspaceFolders: this.options.workspaceFolders(),
    });

    if ('reason' in found) {
      return { reason: found.reason.replace(/^dart was not found/u, 'Dart was not found') };
    }

    // A Flutter SDK's `bin/dart`, beside its `flutter`, is a launcher that downloads the Dart SDK,
    // runs pub and `git fetch` before it runs Dart. It is never started: that SDK's cached Dart is,
    // or nothing while the cache holds none.
    const flavour = platform === 'win32' ? path.win32 : path.posix;
    const isFile = this.options.isFile ?? isExecutableFile;
    const real = (this.options.realPath ?? realPathOf)(found.executable);
    const bin = flavour.dirname(real);
    // A batch file is refused as one, below, whatever folder it is in.
    const launcher =
      !(platform === 'win32' && /\.(?:cmd|bat)$/iu.test(found.executable)) &&
      ['flutter', 'flutter.bat'].some((name) => isFile(flavour.join(bin, name)));

    return launcher ? cachedDart(flavour.dirname(bin), platform, isFile) : found;
  }

  private locateFlutter(
    platform: NodeJS.Platform,
  ): { readonly executable: string; readonly root: string } | { readonly reason: string } {
    const flavour = platform === 'win32' ? path.win32 : path.posix;
    const isFile = this.options.isFile ?? isExecutableFile;
    const configured = this.options.configuredFlutterSdkPath()?.trim();
    let root: string;

    if (configured) {
      const chosen = chooseExecutable(FLUTTER_SDK_PATH_SETTING, configured, 'flutter', platform);

      if ('reason' in chosen) {
        return chosen;
      }

      if (!flavour.isAbsolute(chosen.executable)) {
        return {
          reason: `${FLUTTER_SDK_PATH_SETTING} must be the absolute path of a Flutter SDK's folder.`,
        };
      }

      root = flavour.normalize(chosen.executable);
    } else {
      // Only found, never started: on Windows it is `flutter.bat`.
      const lookup = {
        environment: this.environment(),
        platform,
        workspaceFolders: this.options.workspaceFolders(),
      };
      const launcher = findOnPath('flutter', {
        environment: lookup.environment,
        isFile,
        platform,
        windowsExtensions: ['.bat', '.exe'],
        workspaceFolders: lookup.workspaceFolders,
      });

      if (!launcher) {
        return {
          reason: `${notFoundOnPath('flutter', lookup)}, and this project uses Flutter. Set ${FLUTTER_SDK_PATH_SETTING}.`,
        };
      }

      root = flavour.dirname(flavour.dirname((this.options.realPath ?? realPathOf)(launcher)));
    }

    const cached = cachedDart(root, platform, isFile);

    return 'reason' in cached ? cached : { executable: cached.executable, root };
  }

  private async flutterVersionOf(
    root: string,
    platform: NodeJS.Platform,
  ): Promise<string | undefined> {
    const flavour = platform === 'win32' ? path.win32 : path.posix;
    const text = await (this.options.readText ?? readSmallFile)(
      flavour.join(root, 'bin', 'cache', 'flutter.version.json'),
    );

    return text === undefined ? undefined : parseFlutterVersion(text);
  }
}
