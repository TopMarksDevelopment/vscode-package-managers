import type { Version } from './versions';
import { compareParsed, parseVersion, publicVersion } from './versions';

/**
 * PEP 440 version specifiers: `==`, `!=`, `<=`, `>=`, `<`, `>`, `~=` and `===`, separated by commas,
 * all of which must hold. Read by a scanner that looks at each character once, and matched the way
 * `packaging` matches them (the fixtures hold its answers).
 */
export type Operator = '!=' | '<' | '<=' | '==' | '===' | '>' | '>=' | '~=';

export interface Clause {
  readonly operator: Operator;
  /** `===` compares text; every other operator compares versions. */
  readonly text: string;
  readonly version?: Version;
  /** `==1.2.*` and `!=1.2.*`: every version whose release starts with these numbers. */
  readonly wildcard: boolean;
}

export type SpecifierSet = readonly Clause[];

const OPERATORS: readonly Operator[] = ['===', '==', '!=', '<=', '>=', '~=', '<', '>'];
const MAX_SPECIFIER = 1024;
const MAX_CLAUSES = 32;

/** The clauses of a specifier set, or undefined when the text is not one. An empty set is every version. */
export function parseSpecifierSet(text: string): SpecifierSet | undefined {
  if (text.length > MAX_SPECIFIER) {
    return undefined;
  }

  const trimmed = text.trim();

  if (trimmed.length === 0) {
    return [];
  }

  // An empty piece between or after commas is passed over, as `packaging` passes over it.
  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length > MAX_CLAUSES) {
    return undefined;
  }

  const clauses: Clause[] = [];

  for (const part of parts) {
    const clause = parseClause(part);

    if (!clause) {
      return undefined;
    }

    clauses.push(clause);
  }

  return clauses;
}

function parseClause(text: string): Clause | undefined {
  const operator = OPERATORS.find((candidate) => text.startsWith(candidate));

  if (!operator) {
    return undefined;
  }

  const operand = text.slice(operator.length).trim();

  if (operator === '===') {
    // Arbitrary equality takes any text without a space; it is compared, never read as a version.
    return operand.length > 0 && !/[\s,;]/u.test(operand)
      ? { operator, text: operand.toLowerCase(), wildcard: false }
      : undefined;
  }

  const wildcard = operand.endsWith('.*');

  if (wildcard && operator !== '==' && operator !== '!=') {
    return undefined;
  }

  const version = parseVersion(wildcard ? operand.slice(0, -2) : operand);

  if (!version) {
    return undefined;
  }

  // A prefix is numbers only, and a local label means something only where versions are equal.
  if (
    (wildcard &&
      (version.pre !== undefined ||
        version.post !== undefined ||
        version.dev !== undefined ||
        version.local !== undefined)) ||
    (version.local !== undefined && operator !== '==' && operator !== '!=') ||
    (operator === '~=' && version.release.length < 2)
  ) {
    return undefined;
  }

  return { operator, text: operand, version, wildcard };
}

/**
 * Whether a version satisfies every clause. Pre-releases are admitted, as `packaging` admits them
 * when asked to: whether one is offered is the caller's decision, not the matcher's.
 */
export function satisfies(version: Version, set: SpecifierSet, text?: string): boolean {
  return set.every((clause) => satisfiesClause(version, clause, text));
}

/** The same for text: undefined when either cannot be read, which is never "no". */
export function satisfiesText(specifiers: string, version: string): boolean | undefined {
  const set = parseSpecifierSet(specifiers);
  const parsed = parseVersion(version);

  return set && parsed ? satisfies(parsed, set, version) : undefined;
}

function satisfiesClause(version: Version, clause: Clause, text: string | undefined): boolean {
  const spec = clause.version;

  if (clause.operator === '===' || !spec) {
    return (text ?? '').trim().toLowerCase() === clause.text;
  }

  switch (clause.operator) {
    case '==':
      return equals(version, spec, clause.wildcard);
    case '!=':
      return !equals(version, spec, clause.wildcard);
    case '<=':
      return compareParsed(publicVersion(version), spec) <= 0;
    case '>=':
      return compareParsed(publicVersion(version), spec) >= 0;
    case '<':
      // `<2.0` does not admit a pre-release of 2.0, unless the specifier itself names one.
      return (
        compareParsed(version, spec) < 0 &&
        !(
          !isPre(spec) &&
          isPre(version) &&
          compareParsed(version, { ...publicVersion(spec), dev: 0 }) >= 0
        )
      );
    case '>':
      // `>1.7` admits neither `1.7.post1` nor `1.7+local`: both are 1.7 to someone who wrote that.
      return (
        compareParsed(version, spec) > 0 &&
        !(
          spec.post === undefined &&
          version.post !== undefined &&
          compareParsed(postBase(version), spec) === 0
        ) &&
        !(version.local !== undefined && compareParsed(publicVersion(version), spec) === 0)
      );
    case '~=':
      return (
        compareParsed(publicVersion(version), spec) >= 0 &&
        startsWith(version, { ...spec, release: spec.release.slice(0, -1) })
      );
  }
}

function equals(version: Version, spec: Version, wildcard: boolean): boolean {
  if (wildcard) {
    return startsWith(version, spec);
  }

  // A specifier without a local label matches the version whatever its label; one with a label
  // matches only that label.
  return compareParsed(spec.local === undefined ? publicVersion(version) : version, spec) === 0;
}

/** The release of `version`, padded with zeros, begins with the release of `prefix`. */
function startsWith(version: Version, prefix: Version): boolean {
  return (
    version.epoch === prefix.epoch &&
    prefix.release.every((part, index) => (version.release[index] ?? 0) === part)
  );
}

function isPre(version: Version): boolean {
  return version.pre !== undefined || version.dev !== undefined;
}

/** The version this one is a post-release of: `1.0.post1` and `1.0.post0.dev1` are of `1.0`. */
function postBase(version: Version): Version {
  const { dev: _dev, local: _local, post: _post, ...rest } = version;
  return rest;
}

/**
 * The version an exact pin names: a set of one `==` clause with no wildcard, or one `===`. A pin is
 * the only requirement that says which version is meant without a lock.
 */
export function pinnedVersion(set: SpecifierSet): string | undefined {
  const [clause] = set;

  if (set.length !== 1 || !clause || clause.wildcard) {
    return undefined;
  }

  return clause.operator === '==' || clause.operator === '===' ? clause.text : undefined;
}

/**
 * The lowest release a set admits, from its `>=`, `>`, `~=` and `==` clauses: the highest of them,
 * since all must hold. It is what a `requires-python` is compared by; undefined when no clause sets
 * a floor.
 */
export function lowerBound(set: SpecifierSet): Version | undefined {
  let floor: Version | undefined;

  for (const clause of set) {
    if (
      clause.version &&
      (clause.operator === '>=' ||
        clause.operator === '>' ||
        clause.operator === '~=' ||
        clause.operator === '==') &&
      (!floor || compareParsed(clause.version, floor) > 0)
    ) {
      floor = clause.version;
    }
  }

  return floor;
}
