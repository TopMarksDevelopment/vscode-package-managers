import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import { isExecutableFile, locateExecutable } from '../../../../src/family/extension/executable';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { Tool } from '../shared/model';

/** What each tool is called, where its setting is, and the oldest version changes are made with. */
export const TOOLS = {
  poetry: {
    command: 'poetry',
    // `--lock` on add, remove and update, and the standard `[project]` tables, as seen with 2.4.3.
    minimum: { major: 2, minor: 0 },
    name: 'Poetry',
    setting: 'topMarksPythonPackageManager.poetryPath',
    version: /^Poetry \(version ((\d+)\.(\d+)\.\d+\S*)\)/mu,
  },
  uv: {
    command: 'uv',
    // `--no-sync`, `--no-build`, `--no-python-downloads` and `--upgrade-package`, as seen with 0.11.
    minimum: { major: 0, minor: 5 },
    name: 'uv',
    setting: 'topMarksPythonPackageManager.uvPath',
    version: /^uv ((\d+)\.(\d+)\.\d+\S*)/mu,
  },
} as const;

export type ToolStatus =
  | { readonly available: true; readonly executable: string; readonly version: string }
  | { readonly available: false; readonly reason: string };

/** The version a tool reports, from the line it prints whatever else is printed around it. */
export function parseToolVersion(
  tool: Tool,
  output: string,
): { readonly major: number; readonly minor: number; readonly text: string } | undefined {
  const match = TOOLS[tool].version.exec(output);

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

/** Turns the answer to `--version` into whether changes can be made, and why not if not. */
export function interpretProbe(tool: Tool, executable: string, result: CommandResult): ToolStatus {
  const { minimum, name, setting } = TOOLS[tool];

  if (result.code !== 0) {
    return /\bENOENT\b|The system cannot find the (?:file|path) specified/u.test(result.output)
      ? { available: false, reason: `${name} was not found at ${executable}. Check ${setting}.` }
      : {
          available: false,
          reason: `${name} could not be run: ${toErrorMessage(new Error(firstLine(result.output)))}`,
        };
  }

  const version = parseToolVersion(tool, result.output);

  if (!version) {
    return { available: false, reason: `${name}'s version could not be read from its output.` };
  }

  if (
    version.major < minimum.major ||
    (version.major === minimum.major && version.minor < minimum.minor)
  ) {
    return {
      available: false,
      reason: `${name} ${version.text} is not supported: changes need ${name} ${String(minimum.major)}.${String(minimum.minor)} or newer, which has the options this view runs it with.`,
    };
  }

  return { available: true, executable, version: version.text };
}

export interface ToolLocatorOptions {
  /** The machine-scoped setting's value for a tool. */
  readonly configuredPath: (tool: Tool) => string | undefined;
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly isFile?: (location: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /**
   * The workspace folders on this disk, in none of which the program is looked for; read at each
   * lookup.
   */
  readonly workspaceFolders: () => readonly string[];
  /** Runs `--version` for an executable, from a directory no project can influence. */
  readonly probe: (executable: string) => Promise<CommandResult>;
}

/** Finds uv and Poetry and asks each executable for its version once. */
export class ToolLocator {
  private readonly statuses = new Map<string, Promise<ToolStatus>>();

  public constructor(private readonly options: ToolLocatorOptions) {}

  public status(tool: Tool): Promise<ToolStatus> {
    const { command, name, setting } = TOOLS[tool];
    const platform = this.options.platform ?? process.platform;
    // Only a real executable is started: a `.cmd` or `.bat` shim would need cmd.exe, which is never
    // used, so on Windows a tool installed only as one is not found.
    const found = locateExecutable({
      configured: this.options.configuredPath(tool),
      environment: (this.options.environment ?? ((): NodeJS.ProcessEnv => process.env))(),
      fallback: command,
      isFile: this.options.isFile ?? isExecutableFile,
      platform,
      setting,
      windowsExtensions: ['.exe'],
      workspaceFolders: this.options.workspaceFolders(),
    });

    if ('reason' in found) {
      return Promise.resolve({
        available: false,
        reason: found.reason.replace(
          new RegExp(`^${command} was not found`, 'u'),
          `${name} was not found`,
        ),
      });
    }

    const { executable } = found;

    if (platform === 'win32' && /\.(?:cmd|bat)$/iu.test(executable)) {
      return Promise.resolve({
        available: false,
        reason: `${setting} names a batch file, which could only be started through cmd.exe. Name the ${command}.exe itself.`,
      });
    }

    const key = `${tool}\0${executable}`;
    let known = this.statuses.get(key);

    if (!known) {
      known = this.options.probe(executable).then(
        (result) => interpretProbe(tool, executable, result),
        (error: unknown): ToolStatus => ({
          available: false,
          reason: `${name} could not be run: ${toErrorMessage(error)}`,
        }),
      );
      this.statuses.set(key, known);
    }

    return known;
  }

  /** Forgets what was found, so installing a tool or fixing the PATH needs no reload. */
  public clear(): void {
    this.statuses.clear();
  }
}
