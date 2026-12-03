import { isValidPackageName } from '../shared/names';
import type { YamlValue } from './yaml';
import { entriesOf, isYamlMap, own, parseYaml, stringOf } from './yaml';

/** A pubspec or an overrides file is read to at most this many characters (1 MB of text). */
export const MAX_PUBSPEC_CHARACTERS = 1024 * 1024;
/** More dependencies than any section holds; past it the rest are named and not read. */
export const MAX_DEPENDENCIES = 5000;
/** More workspace entries than any workspace has. */
export const MAX_WORKSPACE_ENTRIES = 1000;
/** Longer than any constraint, SDK name or note a pubspec holds in earnest. */
const MAX_TEXT = 1024;

export type DependencySection = 'dependencies' | 'dev_dependencies';

/**
 * One declaration, read from the pubspec without asking anyone: where it comes from is what the
 * declaration says. A `hosted:` address is kept as written, to be checked and normalised by the
 * caller; a git URL and a path are never kept, only that the declaration has one.
 */
export type Declaration =
  | {
      /** The constraint as written; `any` when the declaration has none. */
      readonly constraint: string;
      /** The address a `hosted:` key names, as written; absent for the default repository. */
      readonly hostedUrl?: string;
      readonly kind: 'hosted';
      readonly name: string;
    }
  | { readonly constraint?: string; readonly kind: 'git'; readonly name: string }
  | { readonly constraint?: string; readonly kind: 'path'; readonly name: string }
  | {
      readonly constraint?: string;
      readonly kind: 'sdk';
      readonly name: string;
      /** The SDK, as written: `flutter`, almost always. */
      readonly sdk: string;
    }
  /** A declaration pub would refuse, with the reason; it becomes a row that says so. */
  | { readonly kind: 'invalid'; readonly name: string; readonly reason: string };

export interface Pubspec {
  readonly dependencies: readonly Declaration[];
  readonly devDependencies: readonly Declaration[];
  /** `environment`'s constraints, as written. */
  readonly environment: { readonly flutter?: string; readonly sdk?: string };
  /** The advisories pub is told to ignore; shown, never written. */
  readonly ignoredAdvisories: readonly string[];
  readonly name?: string;
  /** What pub would read in `dependency_overrides`, before an overrides file is applied. */
  readonly overrides?: readonly Declaration[];
  /** What bears on reading the file that is not a declaration, phrased. */
  readonly problems: readonly string[];
  readonly resolution?: string;
  /** The `workspace:` entries, as written, when the file has the key. */
  readonly workspace?: readonly string[];
}

/** What a `pubspec_overrides.yaml` may hold: each key replaces the pubspec's when it is present. */
export interface PubspecOverrides {
  readonly overrides?: readonly Declaration[];
  readonly problems: readonly string[];
  readonly resolution?: string;
  readonly workspace?: readonly string[];
}

/** Reads a `pubspec.yaml`. Throws a `YamlReadError` for text that is not YAML this reader reads. */
export function parsePubspec(text: string): Pubspec {
  const document = parseYaml(text, MAX_PUBSPEC_CHARACTERS);
  const problems: string[] = [];

  if (!isYamlMap(document)) {
    return {
      dependencies: [],
      devDependencies: [],
      environment: {},
      ignoredAdvisories: [],
      problems: ['The file is not a mapping, so it declares nothing.'],
    };
  }

  const name = stringOf(document, 'name');
  const environment = own(document, 'environment');
  const sdk = stringOf(environment, 'sdk');
  const flutter = stringOf(environment, 'flutter');
  const overrides = sectionOf(document, 'dependency_overrides', problems);
  const workspace = workspaceOf(document, problems);
  const resolution = stringOf(document, 'resolution');

  if (name !== undefined && !isValidPackageName(name)) {
    problems.push('Its name is not a valid package name.');
  }

  return {
    dependencies: sectionOf(document, 'dependencies', problems) ?? [],
    devDependencies: sectionOf(document, 'dev_dependencies', problems) ?? [],
    environment: {
      ...(sdk === undefined ? {} : { sdk: sdk.slice(0, MAX_TEXT) }),
      ...(flutter === undefined ? {} : { flutter: flutter.slice(0, MAX_TEXT) }),
    },
    ignoredAdvisories: stringsOf(own(document, 'ignored_advisories')).slice(0, MAX_DEPENDENCIES),
    problems,
    ...(name !== undefined && isValidPackageName(name) ? { name } : {}),
    ...(overrides ? { overrides } : {}),
    ...(resolution === undefined ? {} : { resolution: resolution.slice(0, MAX_TEXT) }),
    ...(workspace ? { workspace } : {}),
  };
}

/**
 * Reads a `pubspec_overrides.yaml`, which pub reads for `dependency_overrides`, `workspace` and
 * `resolution` only; any other key is named and has no effect.
 */
export function parsePubspecOverrides(text: string): PubspecOverrides {
  const document = parseYaml(text, MAX_PUBSPEC_CHARACTERS);
  const problems: string[] = [];

  if (document === null) {
    return { problems };
  }

  if (!isYamlMap(document)) {
    return { problems: ['pubspec_overrides.yaml is not a mapping, so it changes nothing.'] };
  }

  const others = entriesOf(document)
    .map(([key]) => key)
    .filter((key) => !['dependency_overrides', 'resolution', 'workspace'].includes(key));

  if (others.length > 0) {
    problems.push(
      `pubspec_overrides.yaml has keys pub does not allow there (${String(others.length)}), so pub refuses the file.`,
    );
  }

  const overrides = sectionOf(document, 'dependency_overrides', problems);
  const workspace = workspaceOf(document, problems);
  const resolution = stringOf(document, 'resolution');

  return {
    problems,
    ...(overrides ? { overrides } : {}),
    ...(resolution === undefined ? {} : { resolution: resolution.slice(0, MAX_TEXT) }),
    ...(workspace ? { workspace } : {}),
  };
}

function stringsOf(value: YamlValue | undefined): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function workspaceOf(document: YamlValue, problems: string[]): string[] | undefined {
  const value = own(document, 'workspace');

  if (value === undefined || value === null) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    problems.push('Its workspace is not a list, so it has no members.');
    return [];
  }

  if (value.length > MAX_WORKSPACE_ENTRIES) {
    problems.push(
      `Its workspace lists more than ${String(MAX_WORKSPACE_ENTRIES)} entries; only the first ${String(MAX_WORKSPACE_ENTRIES)} are read.`,
    );
  }

  return stringsOf(value.slice(0, MAX_WORKSPACE_ENTRIES)).map((entry) => entry.slice(0, MAX_TEXT));
}

/**
 * One section, as pub reads it: a mapping of names to declarations, or nothing. A name that is not
 * a valid package name is named and skipped, since it cannot become a row, a lookup or an argument.
 */
function sectionOf(
  document: YamlValue,
  section: string,
  problems: string[],
): Declaration[] | undefined {
  const value = own(document, section);

  if (value === undefined || value === null) {
    return undefined;
  }

  if (!isYamlMap(value)) {
    problems.push(`Its ${section} is not a mapping, so it declares nothing.`);
    return [];
  }

  const entries = entriesOf(value);
  const declarations: Declaration[] = [];
  let invalidNames = 0;

  if (entries.length > MAX_DEPENDENCIES) {
    problems.push(
      `Its ${section} has more than ${String(MAX_DEPENDENCIES)} entries; only the first ${String(MAX_DEPENDENCIES)} are read.`,
    );
  }

  for (const [name, specification] of entries.slice(0, MAX_DEPENDENCIES)) {
    if (!isValidPackageName(name)) {
      invalidNames += 1;
      continue;
    }

    declarations.push(declarationOf(name, specification));
  }

  if (invalidNames > 0) {
    problems.push(
      `Its ${section} has ${String(invalidNames)} ${invalidNames === 1 ? 'name that is' : 'names that are'} not a valid package name, which pub refuses and this view skips.`,
    );
  }

  return declarations;
}

const SOURCES = ['git', 'hosted', 'path', 'sdk'] as const;

/**
 * A declaration as pub's pubspec reader reads it: nothing (any version of the default repository), a
 * constraint, or a mapping of an optional `version` and at most one source.
 */
function declarationOf(name: string, specification: YamlValue): Declaration {
  const invalid = (reason: string): Declaration => ({ kind: 'invalid', name, reason });

  if (specification === null) {
    return { constraint: 'any', kind: 'hosted', name };
  }

  if (typeof specification === 'string') {
    return { constraint: specification.slice(0, MAX_TEXT), kind: 'hosted', name };
  }

  if (!isYamlMap(specification)) {
    return invalid('Its declaration is not a constraint or a mapping, which pub refuses.');
  }

  const keys = entriesOf(specification).map(([key]) => key);
  const sources = keys.filter((key) => key !== 'version');
  const version = own(specification, 'version');

  if (version !== undefined && version !== null && typeof version !== 'string') {
    return invalid('Its version is not text, which pub refuses.');
  }

  const constraint = typeof version === 'string' ? version.slice(0, MAX_TEXT) : undefined;

  if (sources.length > 1) {
    return invalid('It names more than one source, which pub refuses.');
  }

  const [source] = sources;

  if (source === undefined) {
    return { constraint: constraint ?? 'any', kind: 'hosted', name };
  }

  if (!(SOURCES as readonly string[]).includes(source)) {
    return invalid('It names a source pub does not know.');
  }

  const description = own(specification, source);

  switch (source as (typeof SOURCES)[number]) {
    case 'hosted':
      return hostedOf(name, constraint ?? 'any', description);
    case 'git':
      return typeof description === 'string' || isYamlMap(description)
        ? { kind: 'git', name, ...(constraint === undefined ? {} : { constraint }) }
        : invalid('Its git source is not an address or a mapping, which pub refuses.');
    case 'path':
      return typeof description === 'string'
        ? { kind: 'path', name, ...(constraint === undefined ? {} : { constraint }) }
        : invalid('Its path is not text, which pub refuses.');
    case 'sdk':
      return typeof description === 'string'
        ? {
            kind: 'sdk',
            name,
            sdk: description.slice(0, MAX_TEXT),
            ...(constraint === undefined ? {} : { constraint }),
          }
        : invalid('Its SDK is not named, which pub refuses.');
  }
}

/** `hosted: <url>`, or `hosted: {name, url}` where either may be left out. */
function hostedOf(
  name: string,
  constraint: string,
  description: YamlValue | undefined,
): Declaration {
  if (description === null || description === undefined) {
    return { constraint, kind: 'hosted', name };
  }

  if (typeof description === 'string') {
    return { constraint, hostedUrl: description, kind: 'hosted', name };
  }

  if (!isYamlMap(description)) {
    return {
      kind: 'invalid',
      name,
      reason: 'Its hosted source is not an address or a mapping, which pub refuses.',
    };
  }

  const url = own(description, 'url');
  const remoteName = own(description, 'name');

  if (
    (url !== undefined && typeof url !== 'string') ||
    (remoteName !== undefined && typeof remoteName !== 'string')
  ) {
    return {
      kind: 'invalid',
      name,
      reason: 'Its hosted source has a name or an address that is not text, which pub refuses.',
    };
  }

  // Pub 3.14 asks the repository for the key, whatever `name` says, so a different name cannot
  // resolve (seen: "could not find package"); it is shown as a declaration pub refuses.
  if (remoteName !== undefined && remoteName !== name) {
    return {
      kind: 'invalid',
      name,
      reason: 'Its hosted source names another package than its key, which pub cannot resolve.',
    };
  }

  return { constraint, kind: 'hosted', name, ...(url === undefined ? {} : { hostedUrl: url }) };
}
