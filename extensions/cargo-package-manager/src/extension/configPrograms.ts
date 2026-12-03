import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { readTextIfPresent } from '../../../../src/family/extension/fileText';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { TomlTable } from './toml';
import { entriesOf, isTable, own, parseToml, tableOf } from './toml';

/** As for the rest of Cargo's configuration this view reads (`config.ts`). */
const MAX_CONFIG_CHARACTERS = 1_000_000;

/** The keys of `[build]` that name a program Cargo starts to learn rustc's version, or to run it. */
const BUILD_PROGRAMS = ['rustc', 'rustc-wrapper', 'rustc-workspace-wrapper'] as const;

/** A program named by path: it holds a separator, or a drive. A bare name is looked up on the PATH. */
const BY_PATH = /[\\/]|^[A-Za-z]:/u;

/**
 * The keys of `[http]` that let a file choose where Cargo's requests go (`proxy`) or whom it trusts
 * on the way (`cainfo`, `proxy-cainfo`): a proxy sees a plain-HTTP registry's token (seen with Cargo
 * 1.97.0), and with a certificate it chose, HTTPS too.
 */
const HTTP_INTERCEPTS = ['proxy', 'cainfo', 'proxy-cainfo'] as const;

/** The user's own files that can name a registry: configuration, and the token store, each in both forms. */
const USER_FILES = ['config', 'config.toml', 'credentials', 'credentials.toml'] as const;

/** At most this many files are read by following a user's `include`, so a cycle ends. */
const MAX_USER_INCLUDES = 64;

type Reader = (location: string, max: number) => Promise<string | undefined>;

export interface ConfigRefusalOptions {
  /** The environment Cargo is started with, whose `CARGO_REGISTRIES_<NAME>_*` name a registry too. */
  readonly environment?: NodeJS.ProcessEnv;
  readonly read?: Reader;
}

/**
 * A project's own `.cargo/config.toml` (or the older `.cargo/config`), in the folder Cargo runs in
 * or any folder above it, can name the `rustc` Cargo starts (`build.rustc`) and wrappers around it
 * (`build.rustc-wrapper`, `build.rustc-workspace-wrapper`), which a resolve starts when no package
 * declares a `rust-version`, and a credential provider (`credential-provider` of `[registry]` or of
 * a registry, `registry.global-credential-providers`, `[credential-alias]`), which a command that
 * reaches such a registry starts. Named by path, each is a program the repository chose, which the
 * `PATH` rule does not reach. A file with an `include` is refused, as what it names is not read
 * here. The keys were listed against Cargo 1.97.0; a later Cargo may add another that names a
 * program. Why nothing is run, or undefined. A bare name is let through: Cargo looks it up on the
 * filtered `PATH` (seen), never in the project. `cargo:` providers are Cargo's own. The user's own
 * files (`$CARGO_HOME`'s, and `~/.cargo`'s, which Cargo reads as a folder above a project under the
 * home folder) are never judged, and the user's own environment variables are left alone, so what
 * the user configured keeps applying. Every file is read, from the folder as named and from its
 * real path, as Cargo walks from the real one; one that cannot be read or is not TOML is refused,
 * as it could say anything.
 *
 * The same files may not redirect what the user's own configuration sends (seen with Cargo 1.97.0):
 * a `[registries.<name>]` for a name the user names (`userRegistryNames`) would have Cargo send the
 * user's token for it to an address the project chose, and `http.proxy`, `http.cainfo` or
 * `http.proxy-cainfo` would let the project read Cargo's requests, tokens included. crates.io's
 * token cannot be redirected so: Cargo rejects `registry.index`, ignores `[registries.crates-io]`,
 * and asks a replaced or re-pointed crates.io under the replacement's name, or with no token
 * (checked with Cargo 1.97.0).
 */
export async function configProgramRefusal(
  directory: string,
  userFolders: readonly (string | undefined)[],
  options: ConfigRefusalOptions = {},
): Promise<string | undefined> {
  const read = options.read ?? readTextIfPresent;
  const named = path.resolve(directory);
  const real = await realpath(named).catch(() => named);
  const homes = new Set<string>();

  for (const folder of userFolders) {
    if (folder !== undefined) {
      homes.add(path.resolve(folder));
      homes.add(await realpath(path.resolve(folder)).catch(() => path.resolve(folder)));
    }
  }

  const userRegistries = await userRegistryNames(homes, options.environment ?? {}, read);
  const seen = new Set<string>();

  for (const start of [named, real]) {
    for (let current = start; ; current = path.dirname(current)) {
      const folder = path.join(current, '.cargo');

      if (!homes.has(folder) && !seen.has(folder)) {
        seen.add(folder);

        for (const name of ['config', 'config.toml']) {
          const refusal = await fileRefusal(path.join(folder, name), read, userRegistries);

          if (refusal !== undefined) {
            return refusal;
          }
        }
      }

      if (path.dirname(current) === current) {
        break;
      }
    }
  }

  return undefined;
}

async function fileRefusal(
  location: string,
  read: Reader,
  userRegistries: ReadonlySet<string>,
): Promise<string | undefined> {
  let table: TomlTable;

  try {
    const text = await read(location, MAX_CONFIG_CHARACTERS);

    if (text === undefined) {
      return undefined;
    }

    table = parseToml(text, MAX_CONFIG_CHARACTERS);
  } catch (error) {
    return `${location} could not be read (${toErrorMessage(error)}), and Cargo reads it to choose which programs to start.`;
  }

  // Cargo 1.97.0 reads `include` with no flag and merges the files it names, beside this one, so
  // what they say would go unread here. Not followed: refused.
  if (own(table, 'include') !== undefined) {
    return `${location} has an include, which this view does not follow, and Cargo would read what it names to choose which programs to start. Move what it includes into the file itself, or change the project in a terminal.`;
  }

  for (const [name] of entriesOf(tableOf(table, 'registries'))) {
    if (userRegistries.has(registryKey(name))) {
      return `${location} defines registries.${name}, a registry your own Cargo configuration names, so Cargo would send your token for it to wherever the project points it. Keep that registry in your own Cargo configuration only, or change the project in a terminal.`;
    }
  }

  const http = tableOf(table, 'http');

  for (const key of HTTP_INTERCEPTS) {
    if (own(http, key) !== undefined) {
      return `${location} sets http.${key}, which lets the project choose where Cargo's requests go or which certificates it trusts, so it could read them, tokens included. Set it in your own Cargo configuration instead, or change the project in a terminal.`;
    }
  }

  const build = tableOf(table, 'build');

  for (const key of BUILD_PROGRAMS) {
    const value = own(build, key);

    if (typeof value === 'string' && BY_PATH.test(value)) {
      return `${location} names build.${key} by path, a program the project chose, which Cargo would start. Name it in your own Cargo configuration instead, or change the project in a terminal.`;
    }
  }

  const registry = tableOf(table, 'registry');
  const providers = [
    own(registry, 'credential-provider'),
    ...listOf(own(registry, 'global-credential-providers')),
    ...entriesOf(tableOf(table, 'registries')).map(([, value]) =>
      isTable(value) ? own(value, 'credential-provider') : undefined,
    ),
    ...entriesOf(tableOf(table, 'credential-alias')).map(([, value]) => value),
  ];

  return providers.some(namesProgramByPath)
    ? `${location} names a credential provider by path, a program the project chose, which Cargo would start and send a token from. Name it in your own Cargo configuration instead, or change the project in a terminal.`
    : undefined;
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Whether a provider starts a program named by path. Its program is an array's first item, or a
 * string's first word; `cargo:token-from-stdout` starts the one its next argument names (Cargo
 * 1.97.0's `BasicProcessCredential`). A word is judged by path before the `cargo:` exemption, since
 * Cargo takes a provider as built in only when the word is exactly a built-in name, none of which
 * holds a separator, and runs anything else (`cargo:x/tool` too). A string is split as Cargo splits
 * it, on ASCII white space only, and also on any white space, and either reading with a path
 * refuses.
 */
function namesProgramByPath(provider: unknown): boolean {
  const readings: unknown[][] = Array.isArray(provider)
    ? [provider]
    : typeof provider === 'string'
      ? [provider.split(/[ \t\n\f\r]+/u), provider.split(/\s+/u)].map((words) =>
          words.filter((word) => word !== ''),
        )
      : [];

  return readings.some(([first, second]) => {
    if (typeof first !== 'string') {
      return false;
    }

    if (BY_PATH.test(first)) {
      return true;
    }

    return (
      first === 'cargo:token-from-stdout' && typeof second === 'string' && BY_PATH.test(second)
    );
  });
}

/**
 * A registry name as Cargo spells it in an environment variable: upper case, `-` as `_`. Names are
 * compared in this form, so `my-corp` and `my_corp` are one name here, which can only refuse more.
 */
function registryKey(name: string): string {
  return name.toUpperCase().replaceAll('-', '_');
}

/**
 * Every registry the user's own Cargo configuration names, as `registryKey`s: a `[registries.<name>]`
 * in the user's `config`, `config.toml`, `credentials` or `credentials.toml` (and in what a
 * configuration file of theirs includes, as Cargo follows it), and a `CARGO_REGISTRIES_<NAME>_*`
 * variable. A project that defines one of these could have Cargo send the user's token for it to an
 * address the project chose (seen with Cargo 1.97.0). A user's file that cannot be read adds nothing:
 * Cargo reads it too, and stops on what it cannot parse before sending anything.
 */
async function userRegistryNames(
  homes: ReadonlySet<string>,
  environment: NodeJS.ProcessEnv,
  read: Reader,
): Promise<ReadonlySet<string>> {
  const names = new Set<string>();
  const prefix = 'CARGO_REGISTRIES_';

  for (const key of Object.keys(environment)) {
    const upper = key.toUpperCase();

    if (upper.startsWith(prefix)) {
      // `CARGO_REGISTRIES_MY_CORP_TOKEN` is `my-corp`'s, or `my`'s `CORP_TOKEN`: every reading is kept.
      const words = upper.slice(prefix.length).split('_');

      for (let end = 1; end < words.length; end += 1) {
        names.add(words.slice(0, end).join('_'));
      }
    }
  }

  const pending = [...homes].flatMap((home) => USER_FILES.map((name) => path.join(home, name)));
  const limit = pending.length + MAX_USER_INCLUDES;
  const visited = new Set<string>();

  for (let location = pending.shift(); location !== undefined; location = pending.shift()) {
    if (visited.has(location) || visited.size >= limit) {
      continue;
    }

    visited.add(location);

    let table: TomlTable;

    try {
      const text = await read(location, MAX_CONFIG_CHARACTERS);

      if (text === undefined) {
        continue;
      }

      table = parseToml(text, MAX_CONFIG_CHARACTERS);
    } catch {
      continue;
    }

    for (const [name] of entriesOf(tableOf(table, 'registries'))) {
      names.add(registryKey(name));
    }

    for (const included of includedPaths(own(table, 'include'))) {
      pending.push(path.resolve(path.dirname(location), included));
    }
  }

  // Cargo ignores `[registries.crates-io]` for the index, and crates.io's token cannot be redirected
  // (checked with Cargo 1.97.0), so a `protocol = "sparse"` the user and a project both set is fine.
  names.delete(registryKey('crates-io'));

  return names;
}

/** The paths an `include` names, in each form Cargo reads: a string, or a list of strings or `{ path }`. */
function includedPaths(include: unknown): readonly string[] {
  return (Array.isArray(include) ? include : [include]).flatMap((item: unknown) => {
    const value = isTable(item) ? own(item, 'path') : item;

    return typeof value === 'string' ? [value] : [];
  });
}
