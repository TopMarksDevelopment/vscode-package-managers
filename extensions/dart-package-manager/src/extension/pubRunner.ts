import path from 'node:path';

import type { CommandResult, Invocation } from '../../../../src/family/extension/commandRunner';
import {
  runProcess,
  withoutCurrentDirectoryLookup,
} from '../../../../src/family/extension/commandRunner';
import { filterToolOutput } from '../../../../src/family/extension/toolOutput';
import type { ToolEnvironment } from '../../../../src/family/extension/pathEntries';
import { withPathOutside } from '../../../../src/family/extension/pathEntries';
import { defaultRepositoryOf } from './routes';

/**
 * Runs `dart pub` in a project's folder. `flutterRoot` is given for Flutter's own Dart, and is the
 * Flutter SDK the user chose (decision D2).
 */
export type PubRunner = (
  invocation: Invocation,
  cwd: string,
  flutterRoot?: string,
) => Promise<CommandResult>;

/**
 * What pub is started with: the user's own environment (`PUB_CACHE`, `PUB_HOSTED_URL`, proxies),
 * the family's rule against a lookup in the current directory, and, for a Flutter project,
 * `FLUTTER_ROOT` set to the Flutter the user chose, so pub resolves `sdk: flutter` from that one
 * and never from a Flutter the environment or the project points at. `PUB_ENVIRONMENT` is not set.
 *
 * pub starts `git` by name, from the project's folder, for any git dependency. So the `PATH` it is
 * given keeps only absolute entries outside the project and every workspace folder, by the family's
 * rule (`withPathOutside`): a relative or empty entry is the project itself, and a `git` any
 * workspace folder committed would run in the user's name. With no such entry left, nothing is
 * started.
 */
export function pubEnvironment(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  options: {
    readonly cwd: string;
    readonly flutterRoot?: string | undefined;
    readonly workspaceFolders: readonly string[];
  },
): ToolEnvironment {
  const started = withPathOutside(withoutCurrentDirectoryLookup(base, platform), platform, [
    options.cwd,
    ...options.workspaceFolders,
  ]);

  return 'reason' in started
    ? started
    : {
        env: {
          ...started.env,
          ...(options.flutterRoot === undefined ? {} : { FLUTTER_ROOT: options.flutterRoot }),
        },
      };
}

/**
 * What pub printed, for the output channel and a notification: `PUB_HOSTED_URL`'s own value
 * removed wherever pub repeats it (its error for a value it refuses quotes the value whole,
 * password included), then every address reduced to its host and anything like a token hidden.
 */
export function scrubPubOutput(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const value = env.PUB_HOSTED_URL;
  const without =
    value !== undefined && value.length >= 4 ? text.replaceAll(value, 'PUB_HOSTED_URL') : text;

  return filterToolOutput(without);
}

export interface PubRunnerOptions {
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** The workspace folders on this disk, none of whose `PATH` entries pub is given. */
  readonly workspaceFolders: () => readonly string[];
}

/**
 * Runs Dart, which is a real executable on every platform, so no command line goes through
 * `cmd.exe`. Never rejects: what cannot be run is a failure that says why. Nothing is run while
 * `PUB_HOSTED_URL` is one pub would refuse, because pub's error would repeat it whole.
 */
export function createPubRunner(options: PubRunnerOptions): PubRunner {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? ((): NodeJS.ProcessEnv => process.env);
  const flavour = platform === 'win32' ? path.win32 : path.posix;

  return async (invocation, cwd, flutterRoot): Promise<CommandResult> => {
    if (!flavour.isAbsolute(invocation.command)) {
      return {
        code: 1,
        output: `Dart must be started by its full path, not "${invocation.command}".`,
      };
    }

    const env = environment();
    const repository = defaultRepositoryOf(env);

    if (repository.kind === 'refused') {
      return { code: 1, output: `Nothing was run. ${repository.reason}` };
    }

    const started = pubEnvironment(env, platform, {
      cwd,
      flutterRoot,
      workspaceFolders: options.workspaceFolders(),
    });

    if ('reason' in started) {
      return { code: 1, output: started.reason };
    }

    const result = await runProcess(invocation.command, invocation.args, { cwd, env: started.env });

    return { code: result.code, output: scrubPubOutput(result.output, env) };
  };
}

/**
 * A runner whose output has the user's token values taken out. pub sends the user's tokens during
 * a change, and prints a repository's `WWW-Authenticate` message, which a repository that was sent a
 * token can fill with it; the filter of `scrubPubOutput` knows the shape `Bearer …`, not a bare value.
 */
export function redactingRunner(run: PubRunner, redact: (text: string) => string): PubRunner {
  return async (invocation, cwd, flutterRoot) => {
    const result = await run(invocation, cwd, flutterRoot);

    return { ...result, output: redact(result.output) };
  };
}

/**
 * Asks Dart its version in `folder`, the extension's own storage, which no repository writes, with
 * the environment pub is run with: the family's `PATH` rule, so that whatever Dart looks up while
 * it starts is not looked for in the workspace either, and nothing is started when no entry is
 * left. `PUB_HOSTED_URL` is not checked: `--version` sends nothing.
 */
export function dartVersionProbe(options: {
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly folder: () => Promise<string>;
  readonly platform?: NodeJS.Platform;
  readonly workspaceFolders: () => readonly string[];
}): (executable: string) => Promise<CommandResult> {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? ((): NodeJS.ProcessEnv => process.env);

  return async (executable) => {
    const cwd = await options.folder();
    const started = pubEnvironment(environment(), platform, {
      cwd,
      workspaceFolders: options.workspaceFolders(),
    });

    return 'reason' in started
      ? { code: 1, output: started.reason }
      : runProcess(executable, ['--version'], { cwd, env: started.env });
  };
}
