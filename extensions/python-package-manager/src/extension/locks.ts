import { httpGitAddresses } from './gitAddresses';
import { isValidPackageName, normalizeName } from '../shared/names';
import type { Section } from './pyproject';
import type { TomlTable } from './toml';
import { entriesOf, isTable, own, parseToml, stringOf, tableOf, TomlReadError } from './toml';
import { normalizeVersion } from './versions';

export const MAX_LOCK_CHARACTERS = 16 * 1024 * 1024;
/** More packages than any real lock holds; past it the lock is not read, and says so. */
const MAX_LOCK_PACKAGES = 100_000;

/**
 * Where a lock says a package came from. Only a registry can be asked; its address is kept for
 * routing a lookup and never leaves the host. `none` is a `poetry.lock` entry with no source table,
 * which is how Poetry writes a package from PyPI.
 */
export type LockedSource =
  | { readonly kind: 'local' }
  | { readonly kind: 'none' }
  | { readonly address: string; readonly kind: 'registry' };

/** What a lock says of one declared dependency. */
export type Locked =
  | { readonly kind: 'locked'; readonly source: LockedSource; readonly version: string }
  | { readonly kind: 'unknown'; readonly reason: string };

/** A lock that was read: it answers for a dependency of a project, and nothing else of it is kept. */
export interface Lock {
  /**
   * The version locked for a dependency declared in a section of a project. `projectPath` is the
   * project's folder relative to the lock's, with `/` and no leading `./` (`''` for the same folder).
   */
  locked(
    project: { readonly name?: string; readonly path: string },
    section: Section,
    name: string,
  ): Locked;
  /** The `http` and `https` git addresses the lock names; they stay in the host. */
  readonly gitAddresses?: readonly string[];
  readonly tool: 'poetry' | 'uv';
}

interface Reference {
  readonly name: string;
  readonly version?: string;
}

interface UvPackage {
  readonly dependencies: readonly Reference[];
  readonly dev: ReadonlyMap<string, readonly Reference[]>;
  /** For a project's own entry: its folder, relative to the lock. */
  readonly folder?: string;
  readonly name: string;
  readonly optional: ReadonlyMap<string, readonly Reference[]>;
  readonly source: LockedSource;
  readonly version?: string;
}

/**
 * Reads a `uv.lock`. A project's own entry lists what each of its tables locked, by name and, when
 * the lock holds several versions of a name, by version; the baseline is read from there, for the
 * project and the table, never by name alone.
 */
export function parseUvLock(text: string): Lock {
  const root = parseToml(text, MAX_LOCK_CHARACTERS);
  const version = own(root, 'version');

  if (version !== 1) {
    throw new TomlReadError(
      typeof version === 'number'
        ? `it is lock version ${String(version)}, and this view reads version 1`
        : 'it has no lock version',
    );
  }

  const packages = packagesOf(root).map(uvPackage).filter(isDefined);
  const byName = groupByName(packages);

  return {
    locked: (project, section, name) => {
      const own_ = packages.find(
        (entry) =>
          entry.folder === project.path &&
          (project.name === undefined ||
            !isValidPackageName(project.name) ||
            entry.name === normalizeName(project.name)),
      );

      if (!own_) {
        return { kind: 'unknown', reason: 'uv.lock has no entry for this project.' };
      }

      const references =
        section.kind === 'runtime'
          ? own_.dependencies
          : ((section.kind === 'optional' ? own_.optional : own_.dev).get(section.name ?? '') ??
            []);
      const wanted = normalizeName(name);
      const matching = references.filter((reference) => reference.name === wanted);
      const [first] = matching;

      if (!first) {
        return {
          kind: 'unknown',
          reason: 'uv.lock does not hold it for this table; the lock is out of date.',
        };
      }

      if (matching.length > 1) {
        return {
          kind: 'unknown',
          reason: 'uv.lock holds more than one version of it, each for its own marker.',
        };
      }

      const candidates = (byName.get(wanted) ?? []).filter(
        (entry) => first.version === undefined || entry.version === first.version,
      );
      const [found] = candidates;

      if (!found || candidates.length > 1 || found.version === undefined) {
        return { kind: 'unknown', reason: 'uv.lock does not say which version of it is locked.' };
      }

      return { kind: 'locked', source: found.source, version: found.version };
    },
    tool: 'uv',
  };
}

function uvPackage(table: TomlTable): UvPackage | undefined {
  const name = nameOf(table);

  if (name === undefined) {
    return undefined;
  }

  const source = tableOf(table, 'source');
  const registry = stringOf(source, 'registry');
  const folder = stringOf(source, 'editable') ?? stringOf(source, 'virtual');
  const version = versionOf(table);

  return {
    dependencies: references(own(table, 'dependencies')),
    dev: referenceLists(tableOf(table, 'dev-dependencies')),
    name,
    optional: referenceLists(tableOf(table, 'optional-dependencies')),
    source: registry === undefined ? { kind: 'local' } : { address: registry, kind: 'registry' },
    ...(folder === undefined ? {} : { folder: relativeFolder(folder) }),
    ...(version === undefined ? {} : { version }),
  };
}

/** `.` and `./a/b/` as `''` and `a/b`, so a folder is compared however the lock spells it. */
function relativeFolder(folder: string): string {
  return folder
    .replaceAll('\\', '/')
    .split('/')
    .filter((part) => part.length > 0 && part !== '.')
    .join('/');
}

function references(value: unknown): Reference[] {
  const result: Reference[] = [];

  for (const entry of Array.isArray(value) ? (value as unknown[]) : []) {
    const name = isTable(entry) ? nameOf(entry) : undefined;

    if (isTable(entry) && name !== undefined) {
      const version = versionOf(entry);

      result.push({ name, ...(version === undefined ? {} : { version }) });
    }
  }

  return result;
}

function referenceLists(table: TomlTable | undefined): Map<string, Reference[]> {
  return new Map(entriesOf(table).map(([key, value]) => [key, references(value)]));
}

/**
 * Reads a `poetry.lock`. It does not say which table of the project asked for a package, so the
 * baseline is by name, and a name locked at more than one version has none.
 */
export function parsePoetryLock(text: string): Lock {
  const root = parseToml(text, MAX_LOCK_CHARACTERS);
  const lockVersion = stringOf(tableOf(root, 'metadata'), 'lock-version');

  if (lockVersion === undefined || !/^[12]\.\d{1,3}$/u.test(lockVersion)) {
    throw new TomlReadError(
      lockVersion === undefined
        ? 'it has no lock version'
        : `it is lock version ${lockVersion.slice(0, 16)}, and this view reads versions 1 and 2`,
    );
  }

  const byName = groupByName(
    packagesOf(root)
      .map((table) => {
        const name = nameOf(table);
        const version = versionOf(table);
        const source = tableOf(table, 'source');
        const type = stringOf(source, 'type');
        const address = stringOf(source, 'url');

        return name === undefined
          ? undefined
          : {
              name,
              source:
                source === undefined
                  ? ({ kind: 'none' } as const)
                  : type === 'legacy' && address !== undefined
                    ? ({ address, kind: 'registry' } as const)
                    : ({ kind: 'local' } as const),
              ...(version === undefined ? {} : { version }),
            };
      })
      .filter(isDefined),
  );

  return {
    gitAddresses: httpGitAddresses(root),
    locked: (_project, _section, name) => {
      const entries = byName.get(normalizeName(name)) ?? [];
      const [found] = entries;

      if (!found) {
        return {
          kind: 'unknown',
          reason: 'poetry.lock does not hold it; the lock is out of date.',
        };
      }

      if (entries.length > 1 || found.version === undefined) {
        return {
          kind: 'unknown',
          reason: 'poetry.lock holds more than one version of it, each for its own marker.',
        };
      }

      return { kind: 'locked', source: found.source, version: found.version };
    },
    tool: 'poetry',
  };
}

function packagesOf(root: TomlTable): TomlTable[] {
  const value = own(root, 'package');
  const list = Array.isArray(value) ? (value as unknown[]) : [];

  if (list.length > MAX_LOCK_PACKAGES) {
    throw new TomlReadError(`it holds more than ${String(MAX_LOCK_PACKAGES)} packages`);
  }

  return list.filter(isTable);
}

/** The normalised name of an entry, when it has one that is a package name. */
function nameOf(table: TomlTable): string | undefined {
  const name = stringOf(table, 'name');

  return name !== undefined && isValidPackageName(name) ? normalizeName(name) : undefined;
}

/** The version in its one spelling; an entry whose version is not one has none. */
function versionOf(table: TomlTable): string | undefined {
  const version = stringOf(table, 'version');

  return version === undefined ? undefined : normalizeVersion(version);
}

function groupByName<Entry extends { readonly name: string }>(
  entries: readonly Entry[],
): Map<string, Entry[]> {
  const result = new Map<string, Entry[]>();

  for (const entry of entries) {
    const list = result.get(entry.name);

    if (list) {
      list.push(entry);
    } else {
      result.set(entry.name, [entry]);
    }
  }

  return result;
}

function isDefined<Value>(value: Value | undefined): value is Value {
  return value !== undefined;
}
