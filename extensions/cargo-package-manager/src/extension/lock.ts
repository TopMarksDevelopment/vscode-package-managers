import { stringOf, isTable, own, parseToml } from './toml';
import { satisfiesText } from './requirements';

/** Far larger than the lockfile of any real workspace; a larger one is not read. */
export const MAX_LOCK_CHARACTERS = 16_000_000;

/** The lockfile formats read. 4 differs from 3 only in how a git source's address is encoded. */
const READ_VERSIONS = new Set([3, 4]);

/**
 * Where a locked package comes from, by the prefix of its `source`, which is all that is kept: the
 * rest is an address and can hold a user name and password. crates.io is named
 * `registry+https://github.com/rust-lang/crates.io-index` whichever protocol fetched it.
 */
export type LockedSource = 'crates-io' | 'git' | 'path' | 'registry';

export interface LockedPackage {
  /** As the lock lists them: `name`, or `name version` when the lock has more than one. */
  readonly dependencies: readonly { readonly name: string; readonly version?: string }[];
  readonly name: string;
  readonly source: LockedSource;
  readonly version: string;
}

export interface CargoLock {
  /** The packages of each name, so a lookup does not read the whole lock. */
  readonly byName: ReadonlyMap<string, readonly LockedPackage[]>;
  readonly kind: 'read';
  readonly packages: readonly LockedPackage[];
  readonly version: number;
}

export type LockRead = CargoLock | { readonly kind: 'unread'; readonly reason: string };

const CRATES_IO_SOURCES = new Set([
  'registry+https://github.com/rust-lang/crates.io-index',
  'sparse+https://index.crates.io/',
]);

/** A lockfile that cannot be read says why, and is never guessed at. */
export function parseLock(text: string): LockRead {
  let root;

  try {
    root = parseToml(text, MAX_LOCK_CHARACTERS);
  } catch (error) {
    return { kind: 'unread', reason: `It is not valid TOML: ${(error as Error).message}.` };
  }

  const version = own(root, 'version');

  if (typeof version !== 'number' || !Number.isInteger(version) || version < 3) {
    return {
      kind: 'unread',
      reason:
        'It is in a format older than version 3, from a Cargo before 1.53, which this view does not read. Cargo rewrites it the next time it changes the lock.',
    };
  }

  if (!READ_VERSIONS.has(version)) {
    return {
      kind: 'unread',
      reason: `It is version ${String(version)}, newer than this view reads (3 and 4).`,
    };
  }

  const entries = own(root, 'package');
  const packages = (Array.isArray(entries) ? entries : []).flatMap((entry): LockedPackage[] => {
    const name = isTable(entry) ? stringOf(entry, 'name') : undefined;
    const locked = isTable(entry) ? stringOf(entry, 'version') : undefined;

    if (!isTable(entry) || name === undefined || locked === undefined) {
      return [];
    }

    const listed = own(entry, 'dependencies');

    return [
      {
        dependencies: (Array.isArray(listed) ? listed : []).flatMap((item) => {
          const reference = typeof item === 'string' ? readReference(item) : undefined;
          return reference ? [reference] : [];
        }),
        name,
        source: sourceOf(stringOf(entry, 'source')),
        version: locked,
      },
    ];
  });
  const byName = new Map<string, LockedPackage[]>();

  for (const entry of packages) {
    const named = byName.get(entry.name);

    if (named) {
      named.push(entry);
    } else {
      byName.set(entry.name, [entry]);
    }
  }

  return { byName, kind: 'read', packages, version };
}

function sourceOf(source: string | undefined): LockedSource {
  if (source === undefined) {
    return 'path';
  }

  if (CRATES_IO_SOURCES.has(source)) {
    return 'crates-io';
  }

  return source.startsWith('git+') ? 'git' : 'registry';
}

/** `name`, `name version` or, from older Cargos, `name version (source)`; the source is dropped. */
function readReference(text: string): { name: string; version?: string } | undefined {
  const parts = text.split(' ', 4);

  if (parts.length > 3 || parts.some((part) => part === '')) {
    return undefined;
  }

  const [name = '', version] = parts;

  return version === undefined ? { name } : { name, version };
}

/**
 * The version Cargo.lock recorded for one declaration of a crate in one member, read from that
 * member's own entry and never by the crate's name alone, since incompatible versions of a crate
 * coexist. When the member locks two, the declaration's requirement decides; the lock does not say
 * which section asked for which, so one that cannot be told apart has a reason instead.
 */
export function lockedVersion(
  lock: CargoLock,
  member: string,
  crate: string,
  requirement: string | undefined,
): { readonly version: string } | { readonly reason: string } {
  const members = (lock.byName.get(member) ?? []).filter((entry) => entry.source === 'path');

  if (members.length !== 1) {
    return {
      reason:
        members.length === 0
          ? `Cargo.lock does not list ${member}; run cargo update.`
          : `Cargo.lock lists ${member} more than once, so its versions cannot be told apart.`,
    };
  }

  const references = (members[0]?.dependencies ?? []).filter((entry) => entry.name === crate);

  if (references.length === 0) {
    return { reason: `Cargo.lock does not list ${crate} for ${member}; run cargo update.` };
  }

  const candidates = references.flatMap((reference) => {
    if (reference.version !== undefined) {
      return [reference.version];
    }

    // Listed by name alone, so the lock holds exactly one package of that name.
    const only = lock.byName.get(crate) ?? [];
    return only.length === 1 && only[0] ? [only[0].version] : [];
  });

  if (candidates.length === 1 && candidates[0] !== undefined) {
    return { version: candidates[0] };
  }

  const matching = candidates.filter(
    (version) => requirement !== undefined && satisfiesText(requirement, version) === true,
  );

  if (matching.length === 1 && matching[0] !== undefined) {
    return { version: matching[0] };
  }

  return {
    reason: `Cargo.lock locks two versions of ${crate} for ${member} (${candidates.join(', ')}), and which one this declaration took cannot be told from its requirement.`,
  };
}
