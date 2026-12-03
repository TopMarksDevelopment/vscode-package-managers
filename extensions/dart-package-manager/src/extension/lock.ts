import { isValidPackageName, isValidVersion } from '../shared/names';
import { entriesOf, isYamlMap, mapOf, own, parseYaml, stringOf } from './yaml';

/** A lock is read to at most this many characters (16 MB of text). */
export const MAX_LOCK_CHARACTERS = 16 * 1024 * 1024;
/** More packages than any resolution holds; past it the rest are not read, and the lock says so. */
export const MAX_LOCK_ENTRIES = 10_000;

export type LockSource = 'git' | 'hosted' | 'path' | 'sdk';

/** What `pubspec.lock` records of one package. */
export interface LockedPackage {
  /** `direct main`, `direct dev`, `direct overridden` or `transitive`, as written. */
  readonly dependency?: string;
  /** For a hosted package, the address it was resolved from, as written: the lookup's first word. */
  readonly hostedUrl?: string;
  readonly source: LockSource;
  readonly version: string;
}

export interface Lock {
  readonly packages: ReadonlyMap<string, LockedPackage>;
  /** What bears on reading the lock, phrased. */
  readonly problems: readonly string[];
  /** The SDK constraints of the resolution, as written. */
  readonly sdks: { readonly dart?: string; readonly flutter?: string };
}

const SOURCES: readonly string[] = ['git', 'hosted', 'path', 'sdk'];

/**
 * Reads a `pubspec.lock` as pub's `lock_file.dart` writes it: `packages.<name>` with `version`,
 * `source`, `description` and `dependency`, and `sdks`. An entry whose name, version or source
 * cannot be read is skipped and counted, never guessed. Throws a `YamlReadError` for text that is
 * not YAML this reader reads.
 */
export function parseLock(text: string): Lock {
  const document = parseYaml(text, MAX_LOCK_CHARACTERS);
  const problems: string[] = [];
  const packages = new Map<string, LockedPackage>();
  const sdks = mapOf(document, 'sdks');
  const dart = stringOf(sdks, 'dart');
  const flutter = stringOf(sdks, 'flutter');
  const entries = entriesOf(mapOf(document, 'packages'));
  let unread = 0;

  if (entries.length > MAX_LOCK_ENTRIES) {
    problems.push(
      `The lock has more than ${String(MAX_LOCK_ENTRIES)} packages; only the first ${String(MAX_LOCK_ENTRIES)} are read.`,
    );
  }

  for (const [name, entry] of entries.slice(0, MAX_LOCK_ENTRIES)) {
    const version = stringOf(entry, 'version');
    const source = stringOf(entry, 'source');

    if (
      !isValidPackageName(name) ||
      version === undefined ||
      !isValidVersion(version) ||
      source === undefined ||
      !SOURCES.includes(source)
    ) {
      unread += 1;
      continue;
    }

    const description = own(entry, 'description');
    const dependency = stringOf(entry, 'dependency');
    const hostedUrl = source === 'hosted' ? stringOf(description, 'url') : undefined;

    packages.set(name, {
      source: source as LockSource,
      version,
      ...(dependency === undefined ? {} : { dependency: dependency.slice(0, 64) }),
      ...(hostedUrl === undefined ? {} : { hostedUrl }),
    });
  }

  if (unread > 0) {
    problems.push(
      `The lock has ${String(unread)} ${unread === 1 ? 'entry' : 'entries'} this view cannot read, which ${unread === 1 ? 'is' : 'are'} left out.`,
    );
  }

  if (!isYamlMap(document)) {
    problems.push('The lock is not a mapping, so it records nothing.');
  }

  return {
    packages,
    problems,
    sdks: {
      ...(dart === undefined ? {} : { dart: dart.slice(0, 1024) }),
      ...(flutter === undefined ? {} : { flutter: flutter.slice(0, 1024) }),
    },
  };
}
