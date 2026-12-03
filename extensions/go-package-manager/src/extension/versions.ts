import { isValidVersion } from '../shared/names';

export interface ParsedVersion {
  readonly build?: string;
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

/** The last identifier of a pseudo-version's pre-release: a timestamp and the start of a commit. */
const PSEUDO_STAMP = /^\d{14}-[0-9A-Za-z]+$/u;

/**
 * A version as Go writes them, or undefined for text that is not one (see `isValidVersion`). The
 * numbers are at most ten digits, so they are exact; a pre-release identifier can be longer and is
 * kept as text.
 */
export function parseVersion(version: string): ParsedVersion | undefined {
  if (!isValidVersion(version)) {
    return undefined;
  }

  const plus = version.indexOf('+');
  const core = plus === -1 ? version.slice(1) : version.slice(1, plus);
  const dash = core.indexOf('-');
  const numbers = (dash === -1 ? core : core.slice(0, dash)).split('.').map(Number);
  const prerelease = dash === -1 ? [] : core.slice(dash + 1).split('.');

  return {
    major: numbers[0] ?? 0,
    minor: numbers[1] ?? 0,
    patch: numbers[2] ?? 0,
    prerelease,
    ...(plus === -1 ? {} : { build: version.slice(plus + 1) }),
  };
}

/** -1, 0 or 1 as semantic versioning orders them: build metadata takes no part, as in Go. */
export function compareVersions(left: string, right: string): -1 | 0 | 1 {
  const a = parseVersion(left);
  const b = parseVersion(right);

  if (!a || !b) {
    // Not versions: an order that is stable and says nothing. Callers hold valid versions.
    return left === right ? 0 : left < right ? -1 : 1;
  }

  return (
    compareNumber(a.major, b.major) ||
    compareNumber(a.minor, b.minor) ||
    compareNumber(a.patch, b.patch) ||
    comparePrerelease(a.prerelease, b.prerelease)
  );
}

export function isPrerelease(version: string): boolean {
  return (parseVersion(version)?.prerelease.length ?? 0) > 0;
}

/** `v2.0.0+incompatible`: a v2 or later release of a module that has no `/v2` in its path. */
export function isIncompatible(version: string): boolean {
  return parseVersion(version)?.build?.split('.').includes('incompatible') ?? false;
}

/**
 * The version Go makes of a commit that has no tag: `vX.0.0-<time>-<commit>`, or after a tag
 * `vX.Y.Z-0.<time>-<commit>` and `vX.Y.Z-pre.0.<time>-<commit>`. It is a commit, so it is shown as
 * what the file says and never compared with a release as if it were one.
 */
export function isPseudoVersion(version: string): boolean {
  const parsed = parseVersion(version);
  const last = parsed?.prerelease.at(-1);

  if (!parsed || last === undefined || !PSEUDO_STAMP.test(last)) {
    return false;
  }

  return parsed.prerelease.length === 1
    ? parsed.minor === 0 && parsed.patch === 0
    : parsed.prerelease.at(-2) === '0';
}

/**
 * When the commit a pseudo-version names was made, in milliseconds since the epoch: the fourteen
 * digits in it are a UTC time (`yyyymmddhhmmss`). Undefined for a version that is not a
 * pseudo-version and for digits that are not a real time, which Go would refuse as well.
 */
export function pseudoVersionTime(version: string): number | undefined {
  const stamp = isPseudoVersion(version)
    ? parseVersion(version)?.prerelease.at(-1)?.slice(0, 14)
    : undefined;

  if (stamp === undefined) {
    return undefined;
  }

  const [year, month, day, hour, minute, second] = [
    stamp.slice(0, 4),
    stamp.slice(4, 6),
    stamp.slice(6, 8),
    stamp.slice(8, 10),
    stamp.slice(10, 12),
    stamp.slice(12, 14),
  ].map(Number);
  const time = Date.UTC(year ?? 0, (month ?? 0) - 1, day, hour, minute, second);
  const back = new Date(time);

  // `Date.UTC` carries a month 13 or a 30th of February into the next one: a real time reads back
  // as the digits it was made from.
  return back.getUTCFullYear() === year &&
    back.getUTCMonth() === (month ?? 0) - 1 &&
    back.getUTCDate() === day &&
    back.getUTCHours() === hour &&
    back.getUTCMinutes() === minute &&
    back.getUTCSeconds() === second
    ? time
    : undefined;
}

function compareNumber(left: number, right: number): -1 | 0 | 1 {
  return left === right ? 0 : left < right ? -1 : 1;
}

/** A version with a pre-release is lower than the release; identifiers are compared one by one. */
function comparePrerelease(left: readonly string[], right: readonly string[]): -1 | 0 | 1 {
  if (left.length === 0 || right.length === 0) {
    return left.length === right.length ? 0 : left.length === 0 ? 1 : -1;
  }

  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const order = compareIdentifier(left[index] ?? '', right[index] ?? '');

    if (order !== 0) {
      return order;
    }
  }

  return compareNumber(left.length, right.length);
}

/** Numbers below text; numbers by value (by length, then digits, so any length is exact). */
function compareIdentifier(left: string, right: string): -1 | 0 | 1 {
  const leftNumeric = /^\d+$/u.test(left);
  const rightNumeric = /^\d+$/u.test(right);

  if (leftNumeric && rightNumeric) {
    return compareNumber(left.length, right.length) || compareText(left, right);
  }

  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1;
  }

  return compareText(left, right);
}

function compareText(left: string, right: string): -1 | 0 | 1 {
  return left === right ? 0 : left < right ? -1 : 1;
}
