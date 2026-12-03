import { posix, win32 } from 'node:path';

import { NO_AUTH, parseAuth } from './credentials';
import type { AuthData } from './credentials';
import { stripByteOrderMark } from './manifest';
import { parseRepositories } from './repositories';
import type { RepositoryDirective } from './repositories';

/** What the user's own files and environment say, which no workspace can change. */
export interface UserFiles {
  isDirectory(path: string): boolean;
  readFile(path: string): Promise<string | undefined>;
}

/**
 * Composer's home folder, located the way its own `Factory::getHomeDir` does: `COMPOSER_HOME`, else
 * `%APPDATA%\Composer` on Windows, else the XDG config folder when the system uses XDG and
 * `~/.composer` when it does not. Undefined when none of those can be worked out. A variable that is
 * not an absolute path is ignored, as if unset: it would be read in whichever folder the extension
 * host runs in, which can be the workspace, and make the workspace's files the user's own.
 */
export function composerHome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  isDirectory: (path: string) => boolean,
): string | undefined {
  const flavour = platform === 'win32' ? win32 : posix;
  const absolute = (value: string | undefined): string | undefined =>
    value && flavour.isAbsolute(value) ? value : undefined;
  const configured = absolute(env.COMPOSER_HOME);

  if (configured) {
    return configured;
  }

  if (platform === 'win32') {
    const appData = absolute(env.APPDATA);
    return appData ? `${trimSlashes(appData)}/Composer` : undefined;
  }

  const home = absolute(env.HOME);

  if (!home) {
    return undefined;
  }

  const user = trimSlashes(home);
  const xdg = Object.keys(env).some((key) => key.startsWith('XDG_')) || isDirectory('/etc/xdg');
  const candidates = [
    ...(xdg ? [`${absolute(env.XDG_CONFIG_HOME) ?? `${user}/.config`}/composer`] : []),
    `${user}/.composer`,
  ];

  return candidates.find((candidate) => isDirectory(candidate)) ?? candidates[0];
}

function trimSlashes(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/u, '');
}

export interface UserConfiguration {
  /** `COMPOSER_AUTH`, which Composer applies after every file. */
  readonly environmentAuth: AuthData;
  /** The global `auth.json`, which a project's own and `COMPOSER_AUTH` override. */
  readonly globalAuth: AuthData;
  readonly home?: string;
  /** The `repositories` of the global `config.json`. */
  readonly repositories: readonly RepositoryDirective[];
  readonly warnings: readonly string[];
}

/**
 * Reads the global `config.json` and `auth.json` and `COMPOSER_AUTH`. A file that cannot be read as
 * JSON is ignored with a warning that does not quote it: the parser's own message can include part
 * of the text, which here may be a secret.
 */
export async function readUserConfiguration(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  files: UserFiles,
): Promise<UserConfiguration> {
  const home = composerHome(env, platform, (path) => files.isDirectory(path));
  const warnings: string[] = [];
  const read = async (name: string): Promise<unknown> => {
    const text = home === undefined ? undefined : await files.readFile(`${home}/${name}`);

    if (text === undefined) {
      return undefined;
    }

    const value = parseJson(text);

    if (value === undefined) {
      warnings.push(`The global ${name} is not valid JSON, so it is ignored.`);
    }

    return value;
  };

  const config = await read('config.json');
  const auth = await read('auth.json');
  const fromEnvironment = env.COMPOSER_AUTH ? parseJson(env.COMPOSER_AUTH) : undefined;

  if (env.COMPOSER_AUTH && fromEnvironment === undefined) {
    warnings.push('COMPOSER_AUTH is not valid JSON, so it is ignored.');
  }

  return {
    environmentAuth: fromEnvironment === undefined ? NO_AUTH : parseAuth(fromEnvironment),
    globalAuth: auth === undefined ? NO_AUTH : parseAuth(auth),
    repositories: parseRepositories(asRecord(config).repositories),
    warnings,
    ...(home === undefined ? {} : { home }),
  };
}

/** Undefined when the text is not JSON; the error is dropped because it may quote the text. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(stripByteOrderMark(text)) as unknown;
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
