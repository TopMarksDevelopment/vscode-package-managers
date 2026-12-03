import { MAX_VERSION_LENGTH, VERSION_PATTERN } from '../shared/names';

/*
 * Pub's versions and constraints, as `pub_semver` 2.2 reads and orders them (pub_semver, not npm's
 * semver, is the reference, because it differs where it matters; see "Versions" in the Dart
 * design). Every rule here is held by `versions.unit.test.ts` to the answers a Dart program gave
 * from `pub_semver` itself (`fixtures/dart/versions.json`). Text is read by one anchored regular
 * expression with no nested quantifier over the same characters, so it runs in time linear in its
 * length.
 */

/** A pre-release or build identifier: a number when it is only digits that fit, else text. */
type Identifier = bigint | string;

export interface Version {
  readonly build: readonly Identifier[];
  readonly major: bigint;
  readonly minor: bigint;
  readonly patch: bigint;
  readonly preRelease: readonly Identifier[];
  /** The text as written, which is what pub writes back and what the view shows. */
  readonly text: string;
}

/** A range of versions; `undefined` ends are open. Pub's `Version` is the range of itself alone. */
export interface VersionRange {
  readonly includeMax: boolean;
  readonly includeMin: boolean;
  readonly kind: 'range';
  readonly max?: Version;
  readonly min?: Version;
}

export type VersionConstraint =
  | VersionRange
  | { readonly kind: 'any' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'exact'; readonly version: Version };

/** Longer than any constraint a pubspec holds. */
export const MAX_CONSTRAINT_LENGTH = 1024;

/** Dart's `int` is 64 bits: `int.parse` refuses a larger number, so pub refuses the version. */
const MAX_INT = 2n ** 63n - 1n;

const START_VERSION = new RegExp(`^${VERSION_PATTERN}`, 'u');
const COMPLETE_VERSION = new RegExp(`^${VERSION_PATTERN}$`, 'u');
const START_COMPARISON = /^[<>]=?/u;
const DIGITS = /^\d+$/u;

/** A version, or undefined for text that is not one. */
export function parseVersion(text: string): Version | undefined {
  if (text.length > MAX_VERSION_LENGTH) {
    return undefined;
  }

  const match = COMPLETE_VERSION.exec(text);
  return match ? versionOf(match, text) : undefined;
}

export function isVersion(text: string): boolean {
  return parseVersion(text) !== undefined;
}

function versionOf(match: RegExpExecArray, text: string): Version | undefined {
  const [, major = '', minor = '', patch = '', preRelease, build] = match;
  const parts = [BigInt(major), BigInt(minor), BigInt(patch)] as const;

  if (parts.some((part) => part > MAX_INT)) {
    return undefined;
  }

  return {
    build: identifiersOf(build),
    major: parts[0],
    minor: parts[1],
    patch: parts[2],
    preRelease: identifiersOf(preRelease),
    text,
  };
}

/**
 * pub_semver 2.2.1 reads an identifier as a number only when it is all digits (before that,
 * `int.tryParse` also took `0x1` and `-1`), and `int.tryParse` gives nothing for one past 64 bits,
 * which then stays text.
 */
function identifiersOf(text: string | undefined): Identifier[] {
  if (text === undefined) {
    return [];
  }

  return text.split('.').map((part) => {
    if (!DIGITS.test(part)) {
      return part;
    }

    const number = BigInt(part);
    return number > MAX_INT ? part : number;
  });
}

export function isPrerelease(version: Version): boolean {
  return version.preRelease.length > 0;
}

/** pub_semver's `compareTo`: build metadata takes part, after the pre-release. */
export function compareVersions(left: Version, right: Version): number {
  for (const [a, b] of [
    [left.major, right.major],
    [left.minor, right.minor],
    [left.patch, right.patch],
  ] as const) {
    if (a !== b) {
      return a < b ? -1 : 1;
    }
  }

  // Pre-releases always come before no pre-release string.
  if (!isPrerelease(left) && isPrerelease(right)) {
    return 1;
  }

  if (isPrerelease(left) && !isPrerelease(right)) {
    return -1;
  }

  const preRelease = compareIdentifiers(left.preRelease, right.preRelease);

  if (preRelease !== 0) {
    return preRelease;
  }

  // Builds always come after no build string.
  if (left.build.length === 0 && right.build.length > 0) {
    return -1;
  }

  if (left.build.length > 0 && right.build.length === 0) {
    return 1;
  }

  return compareIdentifiers(left.build, right.build);
}

/** Missing parts first, numbers before text, text by UTF-16 code unit as Dart compares it. */
function compareIdentifiers(left: readonly Identifier[], right: readonly Identifier[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];

    if (a === b) {
      continue;
    }

    if (a === undefined) {
      return -1;
    }

    if (b === undefined) {
      return 1;
    }

    if (typeof a === 'bigint') {
      return typeof b === 'bigint' ? (a < b ? -1 : 1) : -1;
    }

    if (typeof b === 'bigint') {
      return 1;
    }

    return a < b ? -1 : 1;
  }

  return 0;
}

export function versionsEqual(left: Version, right: Version): boolean {
  return compareVersions(left, right) === 0;
}

/** Compares two version texts; text that is not a version sorts first, as text. */
export function compareVersionText(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);

  if (a && b) {
    return compareVersions(a, b);
  }

  if (a || b) {
    return a ? 1 : -1;
  }

  return left < right ? -1 : left > right ? 1 : 0;
}

function make(major: bigint, minor: bigint, patch: bigint, preRelease: Identifier[] = []): Version {
  const pre = preRelease.length > 0 ? `-${preRelease.join('.')}` : '';

  return {
    build: [],
    major,
    minor,
    patch,
    preRelease,
    text: `${String(major)}.${String(minor)}.${String(patch)}${pre}`,
  };
}

function firstPreRelease(version: Version): Version {
  return make(version.major, version.minor, version.patch, [0n]);
}

/** The next version that may break this one's API: the major's, or the minor's under 1.0.0. */
export function nextBreaking(version: Version): Version {
  return version.major === 0n ? make(0n, version.minor + 1n, 0n) : make(version.major + 1n, 0n, 0n);
}

/** `^version`: `>=version <nextBreaking-0`, built with no pre-release rule (it is already one). */
export function compatibleWith(version: Version): VersionRange {
  return {
    includeMax: false,
    includeMin: true,
    kind: 'range',
    max: firstPreRelease(nextBreaking(version)),
    min: version,
  };
}

/**
 * pub_semver's `VersionRange` constructor, with its pre-release rule: an exclusive maximum that is a
 * release with no build becomes its first pre-release, so `<2.0.0` does not allow `2.0.0-dev.1`,
 * unless the minimum is a pre-release of that same version. The caller has made sure that the
 * minimum is not above the maximum.
 */
function range(
  min: Version | undefined,
  includeMin: boolean,
  max: Version | undefined,
  includeMax: boolean,
): VersionRange {
  let upper = max;

  if (
    upper !== undefined &&
    !includeMax &&
    !isPrerelease(upper) &&
    upper.build.length === 0 &&
    (min === undefined || !isPrerelease(min) || !sameRelease(min, upper))
  ) {
    upper = firstPreRelease(upper);
  }

  return {
    includeMax,
    includeMin,
    kind: 'range',
    ...(min ? { min } : {}),
    ...(upper ? { max: upper } : {}),
  };
}

function sameRelease(left: Version, right: Version): boolean {
  return left.major === right.major && left.minor === right.minor && left.patch === right.patch;
}

export class ConstraintError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ConstraintError';
  }
}

/**
 * pub_semver's `VersionConstraint.parse`: `any`; `^version` alone; or any number of bare versions
 * and `<`, `<=`, `>`, `>=` comparisons, with or without spaces between them, intersected. An empty
 * text is an error, and a range whose minimum is above its maximum is empty, not an error. The
 * message never quotes the text: a pubspec chose it.
 */
export function parseConstraint(input: string): VersionConstraint {
  if (input.length > MAX_CONSTRAINT_LENGTH) {
    throw new ConstraintError(`it is longer than ${String(MAX_CONSTRAINT_LENGTH)} characters`);
  }

  // Dart's `trim` removes what `\s` matches here and the BOM; a constraint holds neither in earnest.
  let text = input.trim();

  if (text === 'any') {
    return { kind: 'any' };
  }

  const matchVersion = (): Version | undefined => {
    const match = START_VERSION.exec(text);

    if (!match) {
      return undefined;
    }

    const version = versionOf(match, match[0]);

    if (!version) {
      throw new ConstraintError('a version number in it is too large');
    }

    text = text.slice(match[0].length);
    return version;
  };

  if (text.startsWith('^')) {
    text = text.slice(1).trim();
    const version = matchVersion();

    if (!version) {
      throw new ConstraintError('"^" is not followed by a version');
    }

    if (text.length > 0) {
      throw new ConstraintError('"^" cannot be combined with another constraint');
    }

    return compatibleWith(version);
  }

  let min: Version | undefined;
  let includeMin = false;
  let max: Version | undefined;
  let includeMax = false;

  for (;;) {
    text = text.trim();

    if (text.length === 0) {
      break;
    }

    let lower: { readonly include: boolean; readonly version: Version } | undefined;
    let upper: { readonly include: boolean; readonly version: Version } | undefined;
    const bare = matchVersion();

    if (bare) {
      lower = { include: true, version: bare };
      upper = { include: true, version: bare };
    } else {
      const comparison = START_COMPARISON.exec(text);

      if (!comparison) {
        throw new ConstraintError('it holds text that is not a version or a comparison');
      }

      const operator = comparison[0];
      text = text.slice(operator.length).trim();
      const version = matchVersion();

      if (!version) {
        throw new ConstraintError(`"${operator}" is not followed by a version`);
      }

      if (operator.startsWith('>')) {
        lower = { include: operator === '>=', version };
      } else {
        upper = { include: operator === '<=', version };
      }
    }

    if (lower) {
      if (min === undefined || compareVersions(lower.version, min) > 0) {
        min = lower.version;
        includeMin = lower.include;
      } else if (versionsEqual(lower.version, min) && !lower.include) {
        includeMin = false;
      }
    }

    if (upper) {
      if (max === undefined || compareVersions(upper.version, max) < 0) {
        max = upper.version;
        includeMax = upper.include;
      } else if (versionsEqual(upper.version, max) && !upper.include) {
        includeMax = false;
      }
    }
  }

  if (min === undefined && max === undefined) {
    throw new ConstraintError('it is empty');
  }

  if (min !== undefined && max !== undefined) {
    const order = compareVersions(min, max);

    if (order > 0) {
      return { kind: 'empty' };
    }

    if (order === 0) {
      return includeMin && includeMax ? { kind: 'exact', version: min } : { kind: 'empty' };
    }
  }

  return range(min, includeMin, max, includeMax);
}

/** Whether a constraint allows a version, as pub_semver's `allows` answers. */
export function allows(constraint: VersionConstraint, version: Version): boolean {
  switch (constraint.kind) {
    case 'any':
      return true;
    case 'empty':
      return false;
    case 'exact':
      return versionsEqual(constraint.version, version);
    case 'range': {
      const { includeMax, includeMin, max, min } = constraint;

      if (min) {
        const order = compareVersions(version, min);

        if (order < 0 || (order === 0 && !includeMin)) {
          return false;
        }
      }

      if (max) {
        const order = compareVersions(version, max);

        if (order > 0 || (order === 0 && !includeMax)) {
          return false;
        }
      }

      return true;
    }
  }
}
