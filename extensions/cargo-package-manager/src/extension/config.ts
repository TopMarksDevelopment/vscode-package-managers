import { createHash } from 'node:crypto';
import path from 'node:path';

import { samePath } from '../../../../src/family/extension/fileWrites';
import {
  folderOf,
  hostOfAddress,
  toErrorMessage,
} from '../../../../src/family/extension/sourcePlace';
import { indexBaseOf } from './registryIndex';
import { entriesOf, parseToml, stringOf, tableOf } from './toml';
import type { TomlTable } from './toml';

/** Far larger than any real configuration; a larger one is not read. */
export const MAX_CONFIG_CHARACTERS = 2_000_000;

/**
 * Where crates.io is asked for one project. `mirror` is a project whose Cargo reads crates.io
 * through a sparse index (a mirror, or a registry named as its replacement), which is asked in its
 * place, by an id the host turns back into the address. `replaced` is a replacement that cannot be
 * asked (a folder, a Git repository, an address that cannot be used): nothing is looked up for the
 * project rather than asking crates.io behind the configuration's back. `unreadable` is a project
 * that a configuration file applies to which could not be read: it may replace crates.io, so
 * crates.io is not asked in its place.
 */
export type CratesIoRoute =
  | { readonly kind: 'direct' }
  | { readonly digest: string; readonly kind: 'mirror' }
  | { readonly kind: 'replaced'; readonly reason: string }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** The most replacements followed from crates.io to a source that can be asked. */
const MAX_HOPS = 8;

/** Reads files by file-system path, which is where Cargo's configuration lives, inside or out. */
export interface ConfigFileReader {
  /**
   * The text, read to no more than one character past `maxCharacters`; undefined when nothing is
   * there. Throws when something is there that cannot be read (a folder, a pipe, a device, a link
   * to nothing, a file the user may not read): it counts as a file that was refused, not as none.
   */
  readText(location: string, maxCharacters: number): Promise<string | undefined>;
}

export interface ConfigurationOptions {
  /** `$CARGO_HOME`, else `~/.cargo`; undefined when neither can be worked out. */
  readonly cargoHome: string | undefined;
  readonly files: ConfigFileReader;
  /**
   * A path as the view shows it: relative inside a workspace folder, whole above one. The user's own
   * file is never shown by its path.
   */
  readonly relative: (location: string) => string;
  readonly trusted: boolean;
}

/** Longer than any real name; a longer one is not listed. */
const MAX_NAME = 64;
/** More than any real configuration declares; the rest of a file's list is not read. */
const MAX_ENTRIES = 200;

export type RegistryKind = 'git' | 'sparse' | 'unknown';

/** A `[registries.name]` a configuration declares: what it is and where, never its address. */
export interface ConfigRegistry {
  /** Why lookups do not ask it, when they do not: a Git index, an address that cannot be used. */
  readonly askReason?: string;
  readonly kind: RegistryKind;
  /** The file's path, which only the host holds. */
  readonly location: string;
  readonly name: string;
  /** The file, as the view names it: a workspace path, or "your own Cargo configuration". */
  readonly origin: string;
  /** The host of its address; absent when the address does not parse and so is not described. */
  readonly place?: string;
  /** A `credential-provider` or `credential-process` is named. Never run, and never read further. */
  readonly providerSet: boolean;
  /** The file sets a `token` for it. Only whether; the token stays in the file. */
  readonly tokenSet: boolean;
  readonly user: boolean;
}

export type SourceKind =
  'builtin' | 'directory' | 'git' | 'git-index' | 'local-registry' | 'sparse' | 'unknown';

/** A `[source.name]`: where Cargo reads crates from, and what replaces it, by name. */
export interface ConfigSource {
  readonly kind: SourceKind;
  readonly location: string;
  readonly name: string;
  readonly origin: string;
  readonly place?: string;
  readonly replaceWith?: string;
  readonly user: boolean;
}

/** Where a registry's lookups go: an opaque id for the host to ask for the address, or why not. */
export type RegistryRoute =
  | { readonly digest: string; readonly kind: 'registry'; readonly userDeclared: boolean }
  | { readonly kind: 'skipped'; readonly reason: string };

/** What the configuration files that reach some projects declare, by name and place only. */
export interface ConfigSources {
  /** `[registry] default`, from the closest file that sets it. */
  readonly default?: string;
  readonly registries: readonly ConfigRegistry[];
  readonly sources: readonly ConfigSource[];
}

/** What is kept of a file: its label, what it declares by name, and never the rest of it. */
interface ConfigFile {
  readonly default?: string;
  /**
   * The address a registry's `index` gives, which only the host may ask for. A function, not a map:
   * a map would be printed with the configuration, and the address can hold a credential.
   */
  readonly indexOf: (name: string) => string | undefined;
  /** The address of a `[source.name] registry = "sparse+…"`; same reason as `indexOf`. */
  readonly sourceIndexOf: (name: string) => string | undefined;
  /** The `token` a registry sets, which only the host may ask for; same reason as `indexOf`. */
  readonly tokenOf: (name: string) => string | undefined;
  readonly label: string;
  readonly location: string;
  readonly registries: readonly ConfigRegistry[];
  readonly replaceWith?: string;
  /** Sources a file replaces, by name: `[source.name] replace-with`. */
  readonly replacements: ReadonlyMap<string, string>;
  readonly sources: readonly ConfigSource[];
  readonly user: boolean;
}

/** A file that applies and was refused: too large, by bytes too, or not TOML. */
interface RefusedFile {
  readonly label: string;
  readonly refused: string;
}

/**
 * Cargo's configuration as phase 1 needs it: whether crates.io is replaced. Cargo reads
 * `.cargo/config.toml` (or the older `.cargo/config`, which wins when both exist) in the folder it
 * runs in and every parent, then in `$CARGO_HOME`, the closest first. Only the file in `$CARGO_HOME`
 * is the user's. Every other file is the repository's, inside a workspace folder or above one (a
 * repository opened at a sub-folder holds its root's file there), and is ignored until the
 * workspace is trusted. Only names are kept from a file: an index address and a token never leave
 * it.
 */
export class CargoConfiguration {
  /**
   * What each route id stands for: the address, and the registry's name when it has one. A true
   * private field, so it is not printed with the object; the address can hold a credential.
   */
  readonly #routes = new Map<
    string,
    { base: string; label: string; name?: string; userDeclared: boolean }
  >();
  public readonly warnings: string[] = [];
  private readonly read = new Map<string, Promise<ConfigFile | RefusedFile | undefined>>();

  public constructor(private readonly options: ConfigurationOptions) {}

  /** The route for a project whose folder is `directory`, a file-system path. */
  public async cratesIo(directory: string): Promise<CratesIoRoute> {
    const refused = await this.refusedFor(directory);

    if (refused !== undefined) {
      return { kind: 'unreadable', reason: refused };
    }

    for (const folder of this.folders(directory)) {
      const file = await this.fileIn(folder);
      const replacement = file?.replaceWith;

      if (file && replacement !== undefined) {
        return this.followReplacement(replacement, directory, file.label);
      }
    }

    return { kind: 'direct' };
  }

  /**
   * Follows `replace-with` from crates.io to where Cargo would actually read, and asks a sparse index
   * in its place. A folder, a Git repository, an address that cannot be used, a cycle, a name nothing
   * declares and a chain longer than any real one are `replaced`, with the reason and no address.
   */
  private async followReplacement(
    first: string,
    directory: string,
    label: string,
  ): Promise<CratesIoRoute> {
    const seen = new Set(['crates-io']);
    let target = first;

    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      if (seen.has(target)) {
        return replacedBy(first, label, 'the chain leads back to itself');
      }

      seen.add(target);

      let next: string | undefined;
      let address: string | undefined;
      let blocked: string | undefined;
      let named = false;

      for (const folder of this.folders(directory)) {
        const file = await this.fileIn(folder);

        if (!file) {
          continue;
        }

        const replacement = file.replacements.get(target);
        const index = file.sourceIndexOf(target);
        const kind = file.sources.find((entry) => entry.name === target)?.kind;

        if (replacement !== undefined) {
          next = replacement;
        } else if (index !== undefined) {
          address = index;
        } else if (file.indexOf(target) !== undefined) {
          named = true;
        } else if (kind !== undefined && kind !== 'sparse' && kind !== 'builtin') {
          blocked = kind === 'git' || kind === 'git-index' ? 'a Git repository' : 'a folder';
        } else {
          continue;
        }

        break;
      }

      if (next !== undefined) {
        target = next;
        continue;
      }

      if (blocked !== undefined) {
        return replacedBy(first, label, `${BT}${target}${BT} reads from ${blocked}`);
      }

      if (named) {
        const route = await this.registryRoute(target, directory);

        return route.kind === 'registry'
          ? { digest: route.digest, kind: 'mirror' }
          : {
              kind: 'replaced',
              reason: `crates.io is replaced by the source ${BT}${first}${BT} in ${label}, but the registry ${BT}${target}${BT} is not asked: ${route.reason}`,
            };
      }

      if (address !== undefined) {
        const answer = indexBaseOf(address);

        if ('reason' in answer) {
          return {
            kind: 'replaced',
            reason: `crates.io is replaced by the source ${BT}${first}${BT} in ${label}, but ${BT}${target}${BT}: ${answer.reason}`,
          };
        }

        return {
          digest: this.remember(
            target,
            answer.base,
            undefined,
            false,
            `the source ${BT}${target}${BT}`,
          ),
          kind: 'mirror',
        };
      }

      return replacedBy(
        first,
        label,
        `${BT}${target}${BT} is not declared in a Cargo configuration this view reads`,
      );
    }

    return replacedBy(first, label, 'it goes through too many sources');
  }

  private remember(
    name: string,
    base: string,
    registry: string | undefined,
    userDeclared: boolean,
    label: string,
  ): string {
    const digest = createHash('sha256').update(`${name}\n${base}`).digest('hex').slice(0, 16);

    this.#routes.set(digest, {
      base,
      label,
      userDeclared,
      ...(registry === undefined ? {} : { name: registry }),
    });
    return digest;
  }

  /** How a route's registry or source is named in a message, never by its address. */
  public labelOf(digest: string): string | undefined {
    return this.#routes.get(digest)?.label;
  }

  /** The registry's name, when the route is a registry and not a source known by address only. */
  public nameOf(digest: string): string | undefined {
    return this.#routes.get(digest)?.name;
  }

  /**
   * Where the lookups for a registry a dependency names go, for a project whose folder is
   * `directory`: the closest file that declares it wins, as in Cargo. The id stands for the address,
   * which `indexBase` gives back to the host and to nothing else.
   */
  public async registryRoute(name: string, directory: string): Promise<RegistryRoute> {
    const refused = await this.refusedFor(directory);

    if (refused !== undefined) {
      return { kind: 'skipped', reason: refused };
    }

    let index: string | undefined;
    let declaredByUser = false;

    for (const folder of this.folders(directory)) {
      const file = await this.fileIn(folder);
      const replacement = file?.replacements.get(name);

      if (replacement !== undefined) {
        return {
          kind: 'skipped',
          reason: `The registry \`${name}\` is replaced by the source \`${replacement}\` in ${file?.label ?? 'a configuration'}, which this version does not ask.`,
        };
      }

      if (index === undefined && file?.indexOf(name) !== undefined) {
        index = file.indexOf(name);
        declaredByUser = file.user;
      }
    }

    if (index === undefined) {
      return {
        kind: 'skipped',
        reason: `The registry \`${name}\` is not declared in a Cargo configuration this view reads${this.options.trusted ? '' : " (the workspace's own is ignored until the workspace is trusted)"}.`,
      };
    }

    const answer = indexBaseOf(index);

    if ('reason' in answer) {
      return { kind: 'skipped', reason: `The registry \`${name}\`: ${answer.reason}` };
    }

    const digest = this.remember(
      name,
      answer.base,
      name,
      declaredByUser,
      `the registry ${BT}${name}${BT}`,
    );

    return { digest, kind: 'registry', userDeclared: declaredByUser };
  }

  /**
   * The token for a registry a dependency names, or nothing. Only a registry that the user's own
   * configuration declares can have one: a token is keyed by the registry's name, so a workspace that
   * declared the same name at an address of its own would otherwise be sent the user's token. The
   * environment variable Cargo reads, `CARGO_REGISTRIES_<NAME>_TOKEN`, wins over a `token` in the
   * user's configuration, as in Cargo. A value that could not be one header value is not used.
   */
  public async tokenFor(
    name: string,
    directory: string,
    environment: NodeJS.ProcessEnv,
  ): Promise<string | undefined> {
    const route = await this.registryRoute(name, directory);

    return route.kind === 'registry'
      ? this.tokenForId(route.digest, directory, environment)
      : undefined;
  }

  /**
   * The token for a route the host holds an id for: a registry (by name) or a source that replaces
   * crates.io. A source known only by its address has no name for a token to be keyed by, so it is
   * asked without one. Nothing before the workspace is trusted, whoever asks: the family's
   * before-trust rule sends no credential, and checking here, where a token is chosen, keeps that
   * true of every caller.
   */
  public async tokenForId(
    digest: string,
    directory: string,
    environment: NodeJS.ProcessEnv,
  ): Promise<string | undefined> {
    return this.options.trusted ? this.chosenToken(digest, directory, environment) : undefined;
  }

  /**
   * Whether the route would have had a token in a trusted workspace and is asked without one now.
   * Such a registry's "not found" may only be what it says to a stranger, so it is not believed.
   */
  public async withholdsTokenForId(
    digest: string,
    directory: string,
    environment: NodeJS.ProcessEnv,
  ): Promise<boolean> {
    return (
      !this.options.trusted &&
      (await this.chosenToken(digest, directory, environment)) !== undefined
    );
  }

  private async chosenToken(
    digest: string,
    directory: string,
    environment: NodeJS.ProcessEnv,
  ): Promise<string | undefined> {
    const route = this.#routes.get(digest);

    if (route?.name === undefined || !route.userDeclared) {
      return undefined;
    }

    const name = route.name;
    let token = environment[`CARGO_REGISTRIES_${name.toUpperCase().replaceAll('-', '_')}_TOKEN`];

    if (token === undefined) {
      for (const folder of this.folders(directory)) {
        const file = await this.fileIn(folder);

        if (file?.user && file.tokenOf(name) !== undefined) {
          token = file.tokenOf(name);
          break;
        }
      }
    }

    return token !== undefined && isHeaderValue(token) ? token : undefined;
  }

  /** The address a route's id stands for, for the host to ask; nothing for an id it did not give. */
  public indexBase(digest: string): string | undefined {
    return this.#routes.get(digest)?.base;
  }

  /**
   * The registries and sources declared by the files that reach any of these project folders, each
   * file once. Names and places only: an address, a token and a provider's arguments stay in the
   * file. The workspace's own files are left out until it is trusted, as for a lookup.
   */
  public async sources(directories: readonly string[]): Promise<ConfigSources> {
    const seen = new Set<string>();
    const files: ConfigFile[] = [];

    for (const directory of directories) {
      for (const folder of this.folders(directory)) {
        const file = await this.fileIn(folder);

        if (file && !seen.has(file.location)) {
          seen.add(file.location);
          files.push(file);
        }
      }
    }

    const closest = files.find((file) => file.default !== undefined)?.default;

    return {
      registries: files.flatMap((file) => file.registries),
      sources: files.flatMap((file) => file.sources),
      ...(closest === undefined ? {} : { default: closest }),
    };
  }

  /** The `.cargo` folders Cargo reads for a project, the closest first, `$CARGO_HOME` last. */
  private folders(directory: string): string[] {
    const folders: string[] = [];

    for (let current = path.resolve(directory); ; current = path.dirname(current)) {
      folders.push(path.join(current, '.cargo'));

      if (path.dirname(current) === current) {
        break;
      }
    }

    const home =
      this.options.cargoHome === undefined ? undefined : path.resolve(this.options.cargoHome);

    return home === undefined || folders.includes(home) ? folders : [...folders, home];
  }

  /**
   * Why a project's lookups stop, when a file that applies to it was refused. Any one of them may
   * say `replace-with` or declare a registry, so none is skipped to ask crates.io instead.
   */
  private async refusedFor(directory: string): Promise<string | undefined> {
    for (const folder of this.folders(directory)) {
      const file = await this.loaded(folder);

      if (file !== undefined && 'refused' in file) {
        return `${file.label} could not be read (${file.refused}), and it may replace crates.io or declare a registry, so crates in this project are not looked up.`;
      }
    }

    return undefined;
  }

  /** A file that was read; a refused one counts as none here, after `refusedFor` has stopped it. */
  private async fileIn(folder: string): Promise<ConfigFile | undefined> {
    const file = await this.loaded(folder);

    return file === undefined || 'refused' in file ? undefined : file;
  }

  private loaded(folder: string): Promise<ConfigFile | RefusedFile | undefined> {
    let entry = this.read.get(folder);

    if (!entry) {
      entry = this.load(folder);
      this.read.set(folder, entry);
    }

    return entry;
  }

  private async load(folder: string): Promise<ConfigFile | RefusedFile | undefined> {
    const { files, relative, trusted } = this.options;

    for (const name of ['config', 'config.toml']) {
      const location = path.join(folder, name);
      let text: string | undefined;
      let unreadable: string | undefined;

      try {
        text = await files.readText(location, MAX_CONFIG_CHARACTERS);
      } catch (error) {
        unreadable = toErrorMessage(error);
      }

      if (text === undefined && unreadable === undefined) {
        continue;
      }

      const user = this.isCargoHome(folder);
      const label = user ? 'your own Cargo configuration' : relative(location);

      if (!user && !trusted) {
        this.warnings.push(
          `${label} is ignored until the workspace is trusted, so the registries and sources it declares do not apply.`,
        );
        return undefined;
      }

      if (text === undefined) {
        this.warnings.push(
          `${label} is there but could not be read (${String(unreadable)}), so no crate of a project it applies to is looked up.`,
        );
        return { label, refused: String(unreadable) };
      }

      try {
        const table = parseToml(text, MAX_CONFIG_CHARACTERS);
        const replaceWith = stringOf(
          tableOf(tableOf(table, 'source'), 'crates-io'),
          'replace-with',
        );

        return {
          label,
          location,
          user,
          ...readRegistries(table, label, location, user),
          ...(replaceWith === undefined ? {} : { replaceWith }),
        };
      } catch (error) {
        const refused = toErrorMessage(error);
        this.warnings.push(
          `${label} is not valid TOML (${refused}), so it is not read, and no crate of a project it applies to is looked up.`,
        );
        return { label, refused };
      }
    }

    return undefined;
  }

  /**
   * Whether a `.cargo` folder is `$CARGO_HOME`, the one place the user's own configuration lives.
   * Being outside the workspace folders is not enough: a folder above one is the repository's too.
   */
  private isCargoHome(folder: string): boolean {
    const home = this.options.cargoHome;

    return home !== undefined && samePath(folder, home);
  }
}

const BT = '`';

/** A replacement that cannot be followed to something this version can ask, said without an address. */
function replacedBy(first: string, label: string, detail: string): CratesIoRoute {
  return {
    kind: 'replaced',
    reason: `crates.io is replaced by the source ${BT}${first}${BT} in ${label}, but ${detail}. This version does not ask it, so crates in this project are not looked up.`,
  };
}

/** A token sent as one header value: printable, on one line, and not longer than any real one. */
function isHeaderValue(value: string): boolean {
  return (
    value.length > 0 && value.length <= 4096 && /^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/u.test(value)
  );
}

/** A name that can be listed: not empty, not long, and text. Everything in a file is the repository's. */
const isListable = (name: string): boolean => name !== '' && name.length <= MAX_NAME;

function readRegistries(
  table: TomlTable,
  origin: string,
  location: string,
  user: boolean,
): Pick<
  ConfigFile,
  'default' | 'indexOf' | 'registries' | 'replacements' | 'sourceIndexOf' | 'sources' | 'tokenOf'
> {
  const indexes = new Map<string, string>();
  const sourceIndexes = new Map<string, string>();
  const tokens = new Map<string, string>();
  const registries = entriesOf(tableOf(table, 'registries'))
    .filter(([name]) => isListable(name))
    .slice(0, MAX_ENTRIES)
    .map(([name, value]): ConfigRegistry => {
      const entry = tableOf({ value } as TomlTable, 'value');
      const index = stringOf(entry, 'index');
      const kind = registryKind(index);
      const place = index === undefined ? undefined : hostOfAddress(withoutPrefix(index));
      const answer = indexBaseOf(index ?? '');

      if (index !== undefined) {
        indexes.set(name, index);
      }

      const token = stringOf(entry, 'token');

      if (token !== undefined) {
        tokens.set(name, token);
      }

      return {
        ...('reason' in answer ? { askReason: answer.reason } : {}),
        kind: place === undefined ? 'unknown' : kind,
        location,
        name,
        origin,
        providerSet:
          entry !== undefined && ('credential-provider' in entry || 'credential-process' in entry),
        tokenSet: token !== undefined,
        user,
        ...(place === undefined ? {} : { place }),
      };
    });
  const sources = entriesOf(tableOf(table, 'source'))
    .filter(([name]) => isListable(name))
    .slice(0, MAX_ENTRIES)
    .map(([name, value]): ConfigSource => {
      const entry = tableOf({ value } as TomlTable, 'value');
      const replaceWith = stringOf(entry, 'replace-with');
      const described = describeSource(entry);
      const registry = stringOf(entry, 'registry');

      if (registry !== undefined) {
        sourceIndexes.set(name, registry);
      }

      return {
        kind: described.kind,
        location,
        name,
        origin,
        user,
        ...(described.place === undefined ? {} : { place: described.place }),
        ...(replaceWith === undefined || !isListable(replaceWith) ? {} : { replaceWith }),
      };
    });
  const registryDefault = stringOf(tableOf(table, 'registry'), 'default');

  const replacements = new Map(
    sources.flatMap((entry) =>
      entry.replaceWith === undefined ? [] : [[entry.name, entry.replaceWith] as const],
    ),
  );

  return {
    // A function, so printing the configuration never prints an address.
    indexOf: (name) => indexes.get(name),
    sourceIndexOf: (name) => sourceIndexes.get(name),
    tokenOf: (name) => tokens.get(name),
    registries,
    replacements,
    sources,
    ...(registryDefault === undefined || !isListable(registryDefault)
      ? {}
      : { default: registryDefault }),
  };
}

function withoutPrefix(index: string): string {
  return index.replace(/^(?:sparse|registry)\+/u, '');
}

function registryKind(index: string | undefined): RegistryKind {
  return index === undefined ? 'unknown' : index.startsWith('sparse+') ? 'sparse' : 'git';
}

function describeSource(entry: TomlTable | undefined): { kind: SourceKind; place?: string } {
  const registry = stringOf(entry, 'registry');
  const directory = stringOf(entry, 'directory');
  const local = stringOf(entry, 'local-registry');
  const git = stringOf(entry, 'git');

  if (registry !== undefined) {
    const place = hostOfAddress(withoutPrefix(registry));

    return {
      kind: registry.startsWith('sparse+') ? 'sparse' : 'git-index',
      ...(place ? { place } : {}),
    };
  }

  if (directory !== undefined || local !== undefined) {
    const place = folderOf(directory ?? local ?? '');

    return {
      kind: directory === undefined ? 'local-registry' : 'directory',
      ...(place ? { place } : {}),
    };
  }

  if (git !== undefined) {
    const place = hostOfAddress(git, { scp: true });

    return { kind: 'git', ...(place ? { place } : {}) };
  }

  return { kind: entry === undefined ? 'unknown' : 'builtin' };
}
