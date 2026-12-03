import type { Version } from './versions';
import { comparePrerelease, parseVersion } from './versions';

/**
 * Cargo's version requirements, read as the `semver` crate Cargo uses reads them. The rules are
 * those of its `VersionReq`, and `requirements.unit.test.ts` holds Cargo's own answers to them.
 *
 * A comma means AND and there is no OR. A bare `1.2` is a caret requirement. A pre-release version
 * satisfies a requirement only when some comparator names a pre-release of the same
 * `major.minor.patch`. Build metadata, which Cargo allows after a whole version, is ignored.
 */
export type Operator = 'caret' | 'exact' | 'greater' | 'greaterEq' | 'less' | 'lessEq' | 'tilde';

export interface Comparator {
  readonly major: number;
  /** Absent when written `1` or `1.*`. */
  readonly minor?: number;
  readonly operator: Operator;
  /** Absent when written `1.2` or `1.2.*`. */
  readonly patch?: number;
  readonly prerelease: readonly string[];
}

/** No comparators is `*`, which matches every release and no pre-release. */
export interface Requirement {
  readonly comparators: readonly Comparator[];
}

/** Far longer than any real requirement; a longer one is not read. */
const MAX_LENGTH = 256;
const MAX_COMPARATORS = 32;
const MAX_NUMBER_DIGITS = 15;

const OPERATORS: readonly (readonly [string, Operator])[] = [
  ['>=', 'greaterEq'],
  ['<=', 'lessEq'],
  ['>', 'greater'],
  ['<', 'less'],
  ['=', 'exact'],
  ['~', 'tilde'],
  ['^', 'caret'],
];

/** Undefined for what Cargo refuses, and for what this reader does not read: never a guess. */
export function parseRequirement(text: string): Requirement | undefined {
  if (text.length > MAX_LENGTH) {
    return undefined;
  }

  const trimmed = text.trim();

  if (isWildcard(trimmed)) {
    return { comparators: [] };
  }

  const parts = trimmed.split(',');

  if (parts.length > MAX_COMPARATORS) {
    return undefined;
  }

  const comparators: Comparator[] = [];

  for (const part of parts) {
    const comparator = parseComparator(part);

    if (!comparator) {
      return undefined;
    }

    comparators.push(comparator);
  }

  return { comparators };
}

const isWildcard = (token: string | undefined): boolean =>
  token === '*' || token === 'x' || token === 'X';

function parseComparator(input: string): Comparator | undefined {
  let rest = input.trimStart();
  let operator: Operator | undefined;

  for (const [symbol, name] of OPERATORS) {
    if (rest.startsWith(symbol)) {
      operator = name;
      rest = rest.slice(symbol.length);
      break;
    }
  }

  rest = rest.trimStart();

  // A trailing space is allowed before a comma, and nothing else is.
  const whole = rest.trimEnd();
  // Build metadata follows a whole version, is ignored, and may hold leading zeros.
  const plus = whole.indexOf('+');
  const body = plus === -1 ? whole : whole.slice(0, plus);
  const dash = body.indexOf('-');
  const core = dash === -1 ? body : body.slice(0, dash);
  const parts = core.split('.');

  if (parts.length > 3) {
    return undefined;
  }

  if (plus !== -1) {
    const build = whole.slice(plus + 1).split('.');

    if (
      parts.length !== 3 ||
      !build.every((identifier) => /^[0-9A-Za-z-]{1,64}$/u.test(identifier))
    ) {
      return undefined;
    }
  }

  const major = readNumber(parts[0]);

  if (major === undefined) {
    return undefined;
  }

  // Past a wildcard nothing but wildcards may follow, and a wildcard in a bare comparator makes it
  // a wildcard requirement (`1.*` is `=1`, not `^1`); after an operator it only leaves the part out.
  const bare = operator === undefined;
  let wildcard = false;
  const numbers: number[] = [];

  for (const token of parts.slice(1)) {
    if (isWildcard(token)) {
      wildcard = true;
    } else if (wildcard) {
      return undefined;
    } else {
      const number = readNumber(token);

      if (number === undefined) {
        return undefined;
      }

      numbers.push(number);
    }
  }

  const [minor, patch] = numbers;
  let prerelease: string[] = [];

  if (dash !== -1) {
    // A pre-release needs the whole version before it.
    if (parts.length !== 3 || wildcard) {
      return undefined;
    }

    const identifiers = body.slice(dash + 1).split('.');

    if (!identifiers.every(isPrereleaseIdentifier)) {
      return undefined;
    }

    prerelease = identifiers;
  }

  return {
    major,
    operator: operator ?? (bare && wildcard ? 'exact' : 'caret'),
    prerelease,
    ...(minor === undefined ? {} : { minor }),
    ...(patch === undefined ? {} : { patch }),
  };
}

/** A number without a leading zero, as semver writes them. */
function readNumber(token: string | undefined): number | undefined {
  if (
    token === undefined ||
    token.length === 0 ||
    token.length > MAX_NUMBER_DIGITS ||
    !/^(?:0|[1-9]\d*)$/u.test(token)
  ) {
    return undefined;
  }

  return Number(token);
}

function isPrereleaseIdentifier(identifier: string): boolean {
  return (
    identifier.length > 0 &&
    identifier.length <= 64 &&
    /^[0-9A-Za-z-]+$/u.test(identifier) &&
    !/^0\d/u.test(identifier)
  );
}

/** Whether the version satisfies every comparator, and the pre-release rule. */
export function satisfies(requirement: Requirement, version: Version): boolean {
  const { comparators } = requirement;

  if (!comparators.every((comparator) => matches(comparator, version))) {
    return false;
  }

  return (
    version.prerelease.length === 0 ||
    comparators.some(
      (comparator) =>
        comparator.prerelease.length > 0 &&
        comparator.major === version.numbers[0] &&
        comparator.minor === version.numbers[1] &&
        comparator.patch === version.numbers[2],
    )
  );
}

/** Whether a version text satisfies a requirement text; undefined when either cannot be read. */
export function satisfiesText(requirement: string, version: string): boolean | undefined {
  const parsedRequirement = parseRequirement(requirement);
  const parsedVersion = parseVersion(version);

  return parsedRequirement && parsedVersion
    ? satisfies(parsedRequirement, parsedVersion)
    : undefined;
}

function matches(comparator: Comparator, version: Version): boolean {
  switch (comparator.operator) {
    case 'exact':
      return matchesExact(comparator, version);
    case 'greater':
      return matchesGreater(comparator, version);
    case 'greaterEq':
      return matchesExact(comparator, version) || matchesGreater(comparator, version);
    case 'less':
      return matchesLess(comparator, version);
    case 'lessEq':
      return matchesExact(comparator, version) || matchesLess(comparator, version);
    case 'tilde':
      return matchesTilde(comparator, version);
    case 'caret':
      return matchesCaret(comparator, version);
  }
}

function matchesExact(comparator: Comparator, version: Version): boolean {
  const [major, minor, patch, prerelease] = partsOf(version);

  return (
    comparator.major === major &&
    (comparator.minor === undefined || comparator.minor === minor) &&
    (comparator.patch === undefined || comparator.patch === patch) &&
    comparePrerelease(comparator.prerelease, prerelease) === 0
  );
}

function matchesGreater(comparator: Comparator, version: Version): boolean {
  const [major, minor, patch, prerelease] = partsOf(version);

  if (comparator.major !== major) {
    return major > comparator.major;
  }

  if (comparator.minor === undefined) {
    return false;
  }

  if (comparator.minor !== minor) {
    return minor > comparator.minor;
  }

  if (comparator.patch === undefined) {
    return false;
  }

  if (comparator.patch !== patch) {
    return patch > comparator.patch;
  }

  return comparePrerelease(prerelease, comparator.prerelease) > 0;
}

function matchesLess(comparator: Comparator, version: Version): boolean {
  const [major, minor, patch, prerelease] = partsOf(version);

  if (comparator.major !== major) {
    return major < comparator.major;
  }

  if (comparator.minor === undefined) {
    return false;
  }

  if (comparator.minor !== minor) {
    return minor < comparator.minor;
  }

  if (comparator.patch === undefined) {
    return false;
  }

  if (comparator.patch !== patch) {
    return patch < comparator.patch;
  }

  return comparePrerelease(prerelease, comparator.prerelease) < 0;
}

function matchesTilde(comparator: Comparator, version: Version): boolean {
  const [major, minor, patch, prerelease] = partsOf(version);

  if (
    comparator.major !== major ||
    (comparator.minor !== undefined && comparator.minor !== minor)
  ) {
    return false;
  }

  if (comparator.patch !== undefined) {
    if (comparator.patch !== patch) {
      return patch > comparator.patch;
    }

    return comparePrerelease(prerelease, comparator.prerelease) >= 0;
  }

  return true;
}

function matchesCaret(comparator: Comparator, version: Version): boolean {
  const [major, minor, patch, prerelease] = partsOf(version);

  if (comparator.major !== major) {
    return false;
  }

  if (comparator.minor === undefined) {
    return true;
  }

  if (comparator.patch === undefined) {
    return comparator.major > 0 ? minor >= comparator.minor : minor === comparator.minor;
  }

  if (comparator.major > 0) {
    if (minor !== comparator.minor) {
      return minor > comparator.minor;
    }

    if (patch !== comparator.patch) {
      return patch > comparator.patch;
    }
  } else if (comparator.minor > 0) {
    if (minor !== comparator.minor) {
      return false;
    }

    if (patch !== comparator.patch) {
      return patch > comparator.patch;
    }
  } else if (minor !== comparator.minor || patch !== comparator.patch) {
    return false;
  }

  return comparePrerelease(prerelease, comparator.prerelease) >= 0;
}

type Parts = readonly [number, number, number, readonly string[]];

function partsOf(version: Version): Parts {
  return [version.numbers[0], version.numbers[1], version.numbers[2], version.prerelease];
}
