import type { DependencyKind, DependencySource } from '../shared/model';
import type { TomlTable } from './toml';
import { entriesOf, isTable, own, parseToml, stringOf, tableOf, TomlReadError } from './toml';

/** Far larger than any real manifest; a larger one is refused before it is parsed. */
export const MAX_MANIFEST_CHARACTERS = 2_000_000;

/**
 * One dependency as a manifest writes it. An address (`git`, `registry-index`) is never kept: it
 * can hold a user name and password, and what a row needs is only that it is one.
 */
export interface ManifestDependency {
  /**
   * An optional dependency that a `[features]` entry names exactly as `"dep:key"`: then
   * `cargo add` changes only its line, where otherwise it also writes `key = ["dep:key"]` (seen with
   * Cargo 1.97.0; a weak `"key?/x"` is not enough).
   */
  readonly featureNamed?: true;
  /** `name.workspace = true`: the requirement and source are the root's, resolved at discovery. */
  readonly inherited: boolean;
  readonly key: string;
  readonly kind: DependencyKind;
  readonly name: string;
  readonly optional: boolean;
  /** A `path` dependency's folder, as written; used to find path members and never shown. */
  readonly path?: string;
  /** `registry = "name"`. */
  readonly registry?: string;
  /** The dependency names its registry by address (`registry-index`), which this view never asks. */
  readonly registryIndex: boolean;
  readonly requirement?: string;
  readonly source: DependencySource;
  readonly target?: string;
}

/** An entry of `[workspace.dependencies]`, which a member inherits by key. */
export type WorkspaceDependency = Omit<ManifestDependency, 'inherited' | 'kind' | 'target'>;

export interface CargoManifest {
  readonly dependencies: readonly ManifestDependency[];
  readonly package?: {
    readonly name: string;
    /** `rust-version = "1.85"`; absent when it is not written or is inherited (`rustVersionInherited`). */
    readonly rustVersion?: string;
    /** `rust-version.workspace = true`: the root's `[workspace.package]` says. */
    readonly rustVersionInherited?: boolean;
    readonly version?: string;
  };
  readonly workspace?: {
    readonly dependencies: ReadonlyMap<string, WorkspaceDependency>;
    readonly exclude: readonly string[];
    readonly members: readonly string[];
    /**
     * `members` or `exclude` holds more entries than are kept, so which packages are members cannot
     * be told.
     */
    readonly patternsUnread: boolean;
    /** `[workspace.package] rust-version`, which a member inherits. */
    readonly rustVersion?: string;
  };
}

/** The sections Cargo reads, the underscore spellings being the old ones it still accepts. */
const SECTIONS: readonly (readonly [string, DependencyKind])[] = [
  ['dependencies', 'runtime'],
  ['dev-dependencies', 'development'],
  ['dev_dependencies', 'development'],
  ['build-dependencies', 'build'],
  ['build_dependencies', 'build'],
];

/** Throws a readable error, which never quotes the text, when the manifest cannot be read. */
export function parseManifest(text: string): CargoManifest {
  const root = parseToml(text, MAX_MANIFEST_CHARACTERS);
  assertShape(root);
  const named = featureNamedKeys(root);
  const dependencies = [
    ...sectionsOf(root, undefined),
    ...entriesOf(tableOf(root, 'target')).flatMap(([condition, table]) =>
      isTable(table) ? sectionsOf(table, condition) : [],
    ),
  ].map((dependency) =>
    dependency.optional && named.has(dependency.key)
      ? { ...dependency, featureNamed: true as const }
      : dependency,
  );
  const packageTable = tableOf(root, 'package');
  const name = stringOf(packageTable, 'name');
  const version = stringOf(packageTable, 'version');
  const rustVersion = stringOf(packageTable, 'rust-version');
  const rustVersionInherited = own(tableOf(packageTable, 'rust-version'), 'workspace') === true;
  const workspace = tableOf(root, 'workspace');
  const workspaceRustVersion = stringOf(tableOf(workspace, 'package'), 'rust-version');

  return {
    dependencies,
    ...(name
      ? {
          package: {
            name,
            ...(rustVersion ? { rustVersion } : {}),
            ...(rustVersionInherited ? { rustVersionInherited } : {}),
            ...(version ? { version } : {}),
          },
        }
      : {}),
    ...(workspace
      ? {
          workspace: {
            dependencies: new Map(
              entriesOf(tableOf(workspace, 'dependencies')).flatMap(([key, value]) => {
                const entry = readDependency(key, value);
                return entry ? [[key, entry] as const] : [];
              }),
            ),
            exclude: stringsOf(own(workspace, 'exclude')).slice(0, MAX_WORKSPACE_PATTERNS),
            members: stringsOf(own(workspace, 'members')).slice(0, MAX_WORKSPACE_PATTERNS),
            patternsUnread:
              stringsOf(own(workspace, 'exclude')).length > MAX_WORKSPACE_PATTERNS ||
              stringsOf(own(workspace, 'members')).length > MAX_WORKSPACE_PATTERNS,
            ...(workspaceRustVersion ? { rustVersion: workspaceRustVersion } : {}),
          },
        }
      : {}),
  };
}

function sectionsOf(table: TomlTable, target: string | undefined): ManifestDependency[] {
  return SECTIONS.flatMap(([section, kind]) =>
    entriesOf(tableOf(table, section)).flatMap(([key, value]): ManifestDependency[] => {
      if (isTable(value) && own(value, 'workspace') === true) {
        return [
          {
            inherited: true,
            key,
            kind,
            name: key,
            optional: own(value, 'optional') === true,
            registryIndex: false,
            source: 'registry',
            ...(target === undefined ? {} : { target }),
          },
        ];
      }

      const entry = readDependency(key, value);

      return entry
        ? [{ ...entry, inherited: false, kind, ...(target === undefined ? {} : { target }) }]
        : [];
    }),
  );
}

/** A requirement string, or a table with a version, a path or a git address. */
function readDependency(key: string, value: unknown): WorkspaceDependency | undefined {
  if (typeof value === 'string') {
    return {
      key,
      name: key,
      optional: false,
      registryIndex: false,
      requirement: value,
      source: 'registry',
    };
  }

  if (!isTable(value)) {
    return undefined;
  }

  const requirement = stringOf(value, 'version');
  const renamed = stringOf(value, 'package');
  const path = stringOf(value, 'path');
  const registry = stringOf(value, 'registry');
  const source: DependencySource =
    path !== undefined ? 'path' : own(value, 'git') !== undefined ? 'git' : 'registry';

  return {
    key,
    name: renamed ?? key,
    optional: own(value, 'optional') === true,
    registryIndex: own(value, 'registry-index') !== undefined,
    source,
    ...(path === undefined ? {} : { path }),
    ...(registry === undefined ? {} : { registry }),
    ...(requirement === undefined ? {} : { requirement }),
  };
}

/**
 * Refuses, as Cargo does, a manifest where a table this reader reads has another shape: a
 * `[[package]]` copied from a lockfile, `workspace = 1`, a dependency section written as an array.
 * Read past, such a root would look like a valid workspace whose every change Cargo then refuses.
 * The message names the table, never the text a key or value holds.
 */
function assertShape(root: TomlTable): void {
  const expectTable = (table: TomlTable | undefined, key: string, name: string): void => {
    const value = own(table, key);

    if (value !== undefined && !isTable(value)) {
      throw new TomlReadError(`[${name}] is not a table, as Cargo requires`);
    }
  };
  const sections = (table: TomlTable | undefined, prefix: string): void => {
    for (const [section] of SECTIONS) {
      expectTable(table, section, `${prefix}${section}`);
    }
  };

  for (const key of ['package', 'workspace', 'features', 'target']) {
    expectTable(root, key, key);
  }

  sections(root, '');
  expectTable(tableOf(root, 'workspace'), 'dependencies', 'workspace.dependencies');
  expectTable(tableOf(root, 'workspace'), 'package', 'workspace.package');

  for (const [, table] of entriesOf(tableOf(root, 'target'))) {
    if (!isTable(table)) {
      throw new TomlReadError('a [target.…] entry is not a table, as Cargo requires');
    }

    sections(table, 'target.….');
  }
}

/** The keys `[features]` names as `"dep:key"`. */
function featureNamedKeys(root: TomlTable): ReadonlySet<string> {
  const keys = new Set<string>();

  for (const [, members] of entriesOf(tableOf(root, 'features'))) {
    for (const member of stringsOf(members)) {
      if (member.startsWith('dep:')) {
        keys.add(member.slice('dep:'.length));
      }
    }
  }

  return keys;
}

/** More `members` or `exclude` entries than any real workspace has. */
const MAX_WORKSPACE_PATTERNS = 200;

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
