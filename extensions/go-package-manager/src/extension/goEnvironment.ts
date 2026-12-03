import path from 'node:path';

/** Real `go env` files are a few lines; one over this is not read. */
export const MAX_ENV_FILE_CHARACTERS = 100_000;

/**
 * What `GOROOT/go.env` of Go 1.24.7 sets, which is where Go's own defaults live. A distribution
 * that changes that file is not seen ([the design](../../../../docs/architecture/go-manager.md)).
 */
const DEFAULTS: ReadonlyMap<string, string> = new Map([
  ['GOAUTH', 'netrc'],
  ['GOPROXY', 'https://proxy.golang.org,direct'],
  ['GOSUMDB', 'sum.golang.org'],
]);

/**
 * The settings of Go that the user, and only the user, controls: the environment and the user's
 * `go env` file. The repository cannot set any of them (a `go.mod` has no such directive), which is
 * why they are read in a workspace that is not trusted. A value may hold a credential
 * (`GOPROXY=https://user:secret@host`), so the object keeps them in a private map and prints as
 * nothing; a caller reads one by name.
 */
export class GoEnvironment {
  readonly #origins: ReadonlyMap<string, string>;
  readonly #values: ReadonlyMap<string, string>;

  public constructor(values: ReadonlyMap<string, string>, origins: ReadonlyMap<string, string>) {
    this.#values = values;
    this.#origins = origins;
  }

  public get(name: string): string {
    return this.#values.get(name) ?? DEFAULTS.get(name) ?? '';
  }

  /** Where a setting comes from, in words that hold no value. */
  public origin(name: string): string {
    return this.#origins.get(name) ?? 'Go’s defaults';
  }

  public toJSON(): Record<string, never> {
    return {};
  }

  public toString(): string {
    return 'GoEnvironment';
  }
}

export interface EnvironmentSource {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The user’s home folder, which is where a user-config folder is looked for. */
  readonly home: string;
  readonly platform: NodeJS.Platform;
  /** The text of the file, read to no more than one character past the limit. */
  readonly readFile: (file: string, maxCharacters: number) => Promise<string | undefined>;
}

/** The settings Go reads, with the environment first (when not empty), then the user's file. */
export async function readGoEnvironment(source: EnvironmentSource): Promise<GoEnvironment> {
  const file = userEnvFile(source.env, source.platform, source.home);
  const text =
    file === undefined ? undefined : await source.readFile(file, MAX_ENV_FILE_CHARACTERS);
  const fromFile =
    text === undefined || text.length > MAX_ENV_FILE_CHARACTERS
      ? new Map<string, string>()
      : parseEnvFile(text);
  const values = new Map<string, string>();
  const origins = new Map<string, string>();

  for (const name of [...fromFile.keys(), ...Object.keys(source.env)]) {
    const fromEnvironment = source.env[name];

    if (!isSetting(name)) {
      continue;
    }

    if (fromEnvironment !== undefined && fromEnvironment !== '') {
      values.set(name, fromEnvironment);
      origins.set(name, 'the environment');
    } else if (fromFile.has(name)) {
      values.set(name, fromFile.get(name) ?? '');
      origins.set(name, 'your own Go configuration');
    }
  }

  return new GoEnvironment(values, origins);
}

/**
 * `KEY=VALUE` lines, the way Go reads its own file: a key starts with `A` to `Z`, a line without an
 * `=` or with another first character is ignored, and the last of a key wins.
 */
export function parseEnvFile(text: string): Map<string, string> {
  const values = new Map<string, string>();
  let start = 0;

  while (start <= text.length) {
    const next = text.indexOf('\n', start);
    const end = next === -1 ? text.length : next;
    const line = text.slice(start, end);
    const equals = line.indexOf('=');
    const first = line.charCodeAt(0);

    if (equals > 0 && first >= 65 && first <= 90) {
      values.set(line.slice(0, equals), line.slice(equals + 1).replace(/\r$/u, ''));
    }

    if (next === -1) {
      break;
    }

    start = end + 1;
  }

  return values;
}

/**
 * Where `go env -w` writes: `GOENV`, else `go/env` in the user-config folder (`XDG_CONFIG_HOME` or
 * `~/.config`; `~/Library/Application Support` on macOS; `%AppData%` on Windows). Undefined when
 * `GOENV` is `off`, when there is no home, or when a path is not absolute: a relative one would be
 * resolved against whichever folder the host runs in, which may be the repository's.
 */
export function userEnvFile(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  home: string,
): string | undefined {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const chosen = env.GOENV;

  if (chosen === 'off') {
    return undefined;
  }

  if (chosen) {
    return flavour.isAbsolute(chosen) ? chosen : undefined;
  }

  const base =
    platform === 'win32'
      ? env.AppData
      : platform === 'darwin'
        ? home
          ? flavour.join(home, 'Library', 'Application Support')
          : undefined
        : env.XDG_CONFIG_HOME && flavour.isAbsolute(env.XDG_CONFIG_HOME)
          ? env.XDG_CONFIG_HOME
          : home
            ? flavour.join(home, '.config')
            : undefined;

  return base && flavour.isAbsolute(base) ? flavour.join(base, 'go', 'env') : undefined;
}

/** A setting name: what Go would read from its file, and nothing that is an object's own key. */
function isSetting(name: string): boolean {
  return /^[A-Z][A-Z0-9_]{0,63}$/u.test(name);
}
