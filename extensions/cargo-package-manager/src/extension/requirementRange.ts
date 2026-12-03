import { parseRequirement } from './requirements';
import type { Comparator } from './requirements';
import { compareParsed } from './versions';
import type { Version } from './versions';

/** The versions a requirement allows, as one interval: from `lower`, up to `upper` (or no ceiling). */
export interface VersionRange {
  readonly lower: Version;
  readonly upper: UpperBound | undefined;
}

export interface UpperBound {
  readonly inclusive: boolean;
  readonly version: Version;
}

const at = (major: number, minor: number, patch: number): Version => ({
  numbers: [major, minor, patch],
  prerelease: [],
});

/**
 * The interval a requirement stands for, for the plain forms (bare, caret, tilde and exact) that
 * Consolidate compares and writes. Anything with a comma or a comparison operator, a wildcard that
 * is the whole requirement and what cannot be read has no single interval here, so is undefined,
 * never guessed. `requirementRange.unit.test.ts` checks it against the requirement reader.
 */
export function rangeOf(text: string): VersionRange | undefined {
  const requirement = parseRequirement(text);
  const [comparator, ...rest] = requirement?.comparators ?? [];

  if (!comparator || rest.length > 0) {
    return undefined;
  }

  const lower: Version = {
    numbers: [comparator.major, comparator.minor ?? 0, comparator.patch ?? 0],
    prerelease: comparator.prerelease,
  };

  switch (comparator.operator) {
    case 'caret':
      return { lower, upper: { inclusive: false, version: caretCeiling(comparator) } };
    case 'tilde':
      return { lower, upper: { inclusive: false, version: tildeCeiling(comparator) } };
    case 'exact':
      return comparator.patch === undefined
        ? { lower, upper: { inclusive: false, version: tildeCeiling(comparator) } }
        : { lower, upper: { inclusive: true, version: lower } };
    default:
      return undefined;
  }
}

function caretCeiling({ major, minor, patch }: Comparator): Version {
  if (major > 0) {
    return at(major + 1, 0, 0);
  }

  if (minor === undefined) {
    return at(1, 0, 0);
  }

  if (minor > 0 || patch === undefined) {
    return at(0, minor + 1, 0);
  }

  return at(0, 0, patch + 1);
}

function tildeCeiling({ major, minor }: Comparator): Version {
  return minor === undefined ? at(major + 1, 0, 0) : at(major, minor + 1, 0);
}

export function inRange(range: VersionRange, version: Version): boolean {
  return compareParsed(version, range.lower) >= 0 && !aboveRange(version, range);
}

/** Whether the range allows nothing at or over the version: over its ceiling, or at one it excludes. */
export function aboveRange(version: Version, range: VersionRange): boolean {
  if (!range.upper) {
    return false;
  }

  const order = compareParsed(version, range.upper.version);

  return range.upper.inclusive ? order > 0 : order >= 0;
}

/** A missing ceiling is the widest; at the same version, one that allows it is wider. */
export function compareUpperBounds(
  left: UpperBound | undefined,
  right: UpperBound | undefined,
): number {
  if (!left || !right) {
    return left ? -1 : right ? 1 : 0;
  }

  const order = compareParsed(left.version, right.version);

  return order !== 0 ? order : Number(left.inclusive) - Number(right.inclusive);
}

export function sameRange(left: VersionRange, right: VersionRange): boolean {
  return (
    compareParsed(left.lower, right.lower) === 0 &&
    compareUpperBounds(left.upper, right.upper) === 0
  );
}
