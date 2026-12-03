import type { ParsedVersion, Stability } from './versions';
import { compareVersions, makeVersion, parseVersion } from './versions';

/**
 * A Composer constraint read as version intervals, never as text, so `^1.6` and `~1.6` are one
 * range. Expansions follow Composer's documented ones: a lower bound includes the dev release of its
 * version and an exclusive upper bound excludes it, so `^1.2` accepts 1.2.0-beta1 and rejects
 * 2.0.0-beta1. Anything that is not a range of releases (branches, stability flags, aliases) is
 * refused rather than guessed.
 */

export interface Bound {
  readonly inclusive: boolean;
  readonly version: ParsedVersion;
}

export interface Interval {
  readonly lower?: Bound;
  readonly upper?: Bound;
}

/** A union of intervals, one per `||` alternative or per gap a `!=` leaves. */
export type VersionRange = readonly Interval[];

const ANY: VersionRange = [{}];
const NUMBER = String.raw`\d{1,10}`;
const PARTIAL = String.raw`v?${NUMBER}(?:\.${NUMBER}){0,3}`;
const WILDCARD = new RegExp(String.raw`^v?(${NUMBER}(?:\.${NUMBER}){0,2})\.[*xX]$`, 'u');
const CARET_TILDE = new RegExp(
  String.raw`^(\^|~)(${PARTIAL}(?:[._-]?(?:stable|beta|b|RC|alpha|a|patch|pl|p)(?:[.-]?\d+)*)?)$`,
  'iu',
);
const COMPARISON = new RegExp(
  String.raw`^(>=|<=|<>|!=|==|>|<|=)?(${PARTIAL}(?:[._-]?(?:stable|beta|b|RC|alpha|a|patch|pl|p)(?:[.-]?\d+)*)?)$`,
  'iu',
);
const HYPHEN = /^(\S+)\s+-\s+(\S+)$/u;
const UNSUPPORTED = /[@#]|\bas\b|dev-|-dev\b|\.x-dev/iu;

/** The intervals a constraint allows, or undefined when it cannot be ordered as releases. */
export function parseConstraint(text: string): VersionRange | undefined {
  const trimmed = text.trim();

  if (!trimmed || UNSUPPORTED.test(trimmed)) {
    return undefined;
  }

  const alternatives: Interval[] = [];

  for (const alternative of splitAlternatives(trimmed)) {
    const range = parseAlternative(alternative.trim());

    if (!range) {
      return undefined;
    }

    alternatives.push(...range);
  }

  return alternatives;
}

export function satisfies(version: ParsedVersion, range: VersionRange): boolean {
  return range.some(
    (interval) =>
      (!interval.lower || above(version, interval.lower)) &&
      (!interval.upper || below(version, interval.upper)),
  );
}

function above(version: ParsedVersion, bound: Bound): boolean {
  const order = compareVersions(version, bound.version);
  return order > 0 || (order === 0 && bound.inclusive);
}

function below(version: ParsedVersion, bound: Bound): boolean {
  const order = compareVersions(version, bound.version);
  return order < 0 || (order === 0 && bound.inclusive);
}

/**
 * The text between `||` or `|`, which Composer reads alike. A pattern with white space on both sides
 * of the bars takes the square of a long run of it, and the constraint is the composer.json's.
 */
function splitAlternatives(text: string): string[] {
  const alternatives: string[] = [];
  let start = 0;

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '|') {
      alternatives.push(text.slice(start, index));
      index += text[index + 1] === '|' ? 1 : 0;
      start = index + 1;
    }
  }

  alternatives.push(text.slice(start));
  return alternatives;
}

function parseAlternative(text: string): VersionRange | undefined {
  if (!text) {
    return undefined;
  }

  const hyphen = HYPHEN.exec(text);

  if (hyphen) {
    return parseHyphen(hyphen[1] as string, hyphen[2] as string);
  }

  const tokens = text
    .replace(/(>=|<=|<>|!=|==|[<>=])\s+/gu, '$1')
    .split(/[\s,]+/u)
    .filter(Boolean);
  let range: VersionRange = ANY;

  for (const token of tokens) {
    const parsed = parseToken(token);

    if (!parsed) {
      return undefined;
    }

    range = intersect(range, parsed);
  }

  return range;
}

function parseToken(token: string): VersionRange | undefined {
  if (token === '*' || token === 'x' || token === 'X') {
    return ANY;
  }

  const wildcard = WILDCARD.exec(token);

  if (wildcard) {
    const parts = (wildcard[1] as string).split('.').map(Number);
    return [
      { lower: bound(makeVersion(parts, 'dev'), true), upper: bumped(parts, parts.length - 1) },
    ];
  }

  const caretOrTilde = CARET_TILDE.exec(token);

  if (caretOrTilde) {
    return parseCaretOrTilde(caretOrTilde[1] === '^', caretOrTilde[2] as string);
  }

  const comparison = COMPARISON.exec(token);

  return comparison ? parseComparison(comparison[1] ?? '', comparison[2] as string) : undefined;
}

function parseCaretOrTilde(caret: boolean, text: string): VersionRange | undefined {
  const version = parseVersion(text);

  if (!version) {
    return undefined;
  }

  const parts = version.numbers.slice(0, version.specified);
  const firstNonZero = parts.findIndex((part) => part !== 0);
  const index = caret
    ? firstNonZero === -1
      ? parts.length - 1
      : firstNonZero
    : Math.max(0, parts.length - 2);
  const lowerStability: Stability = version.stability === 'stable' ? 'dev' : version.stability;

  return [
    {
      lower: bound({ ...version, stability: lowerStability }, true),
      upper: bumped(parts, index),
    },
  ];
}

function parseComparison(operator: string, text: string): VersionRange | undefined {
  const version = parseVersion(text);

  if (!version) {
    return undefined;
  }

  const floor: ParsedVersion =
    version.stability === 'stable' ? { ...version, stability: 'dev' } : version;

  switch (operator) {
    case '>=':
      return [{ lower: bound(floor, true) }];
    case '>':
      return [{ lower: bound(version, false) }];
    case '<=':
      return [{ upper: bound(version, true) }];
    case '<':
      return [{ upper: bound(floor, false) }];
    case '!=':
    case '<>':
      return [{ upper: bound(version, false) }, { lower: bound(version, false) }];
    default:
      return [{ lower: bound(version, true), upper: bound(version, true) }];
  }
}

function parseHyphen(from: string, to: string): VersionRange | undefined {
  const lower = parseVersion(from);
  const upper = parseVersion(to);

  if (!lower || !upper) {
    return undefined;
  }

  const parts = upper.numbers.slice(0, upper.specified);

  return [
    {
      lower: bound(
        { ...lower, stability: lower.stability === 'stable' ? 'dev' : lower.stability },
        true,
      ),
      upper: upper.specified < 3 ? bumped(parts, parts.length - 1) : bound(upper, true),
    },
  ];
}

/** The exclusive dev-release upper bound that adds one at `index`: `1.2` bumped at 0 is `<2.0`. */
function bumped(parts: readonly number[], index: number): Bound {
  const next = parts
    .slice(0, index + 1)
    .map((part, position) => (position === index ? part + 1 : part));
  return bound(makeVersion(next, 'dev'), false);
}

function bound(version: ParsedVersion, inclusive: boolean): Bound {
  return { inclusive, version };
}

function intersect(left: VersionRange, right: VersionRange): VersionRange {
  const result: Interval[] = [];

  for (const a of left) {
    for (const b of right) {
      const lower = tighter(a.lower, b.lower, 1);
      const upper = tighter(a.upper, b.upper, -1);

      if (!isEmpty(lower, upper)) {
        result.push({ ...(lower ? { lower } : {}), ...(upper ? { upper } : {}) });
      }
    }
  }

  return result;
}

/** The more restrictive of two bounds: the higher lower bound or the lower upper bound. */
function tighter(
  left: Bound | undefined,
  right: Bound | undefined,
  direction: 1 | -1,
): Bound | undefined {
  if (!left || !right) {
    return left ?? right;
  }

  const order = compareVersions(left.version, right.version) * direction;

  return order > 0
    ? left
    : order < 0
      ? right
      : { inclusive: left.inclusive && right.inclusive, version: left.version };
}

function isEmpty(lower: Bound | undefined, upper: Bound | undefined): boolean {
  if (!lower || !upper) {
    return false;
  }

  const order = compareVersions(lower.version, upper.version);
  return order > 0 || (order === 0 && !(lower.inclusive && upper.inclusive));
}

/**
 * The lowest version a range allows, or undefined when it has no floor. Composer's own zero
 * (`>=0.0.0.0-dev`) is no floor, so `^0` and `*` have none. An empty range (nothing satisfies it)
 * also gives undefined, so a caller that cares must ask for its length first.
 */
export function lowerBound(range: VersionRange): Bound | undefined {
  let lowest: Bound | undefined;

  for (const interval of range) {
    const lower = floorOf(interval);

    if (!lower) {
      return undefined;
    }

    if (!lowest || compareLowerBounds(lower, lowest) < 0) {
      lowest = lower;
    }
  }

  return lowest;
}

/** The highest version a range allows, or undefined when it has no ceiling. */
export function upperBound(range: VersionRange): Bound | undefined {
  let highest: Bound | undefined;

  for (const interval of range) {
    if (!interval.upper) {
      return undefined;
    }

    if (!highest || compareUpperBounds(interval.upper, highest) > 0) {
      highest = interval.upper;
    }
  }

  return highest;
}

/** Orders floors: none is lowest, and at one version an inclusive floor allows more than an exclusive. */
export function compareLowerBounds(left: Bound | undefined, right: Bound | undefined): number {
  if (!left || !right) {
    return left === right ? 0 : left ? 1 : -1;
  }

  const order = compareVersions(left.version, right.version);

  return order !== 0 ? order : left.inclusive === right.inclusive ? 0 : left.inclusive ? -1 : 1;
}

/** Orders ceilings: none is highest, and at one version an inclusive ceiling allows more. */
export function compareUpperBounds(left: Bound | undefined, right: Bound | undefined): number {
  if (!left || !right) {
    return left === right ? 0 : left ? -1 : 1;
  }

  const order = compareVersions(left.version, right.version);

  return order !== 0 ? order : left.inclusive === right.inclusive ? 0 : left.inclusive ? 1 : -1;
}

/**
 * Whether two ranges allow exactly the same versions, however they are spelled: alternatives that
 * touch or overlap are joined first, so `^1.0 || ^2.0` is `>=1.0 <3.0`.
 */
export function sameRange(left: VersionRange, right: VersionRange): boolean {
  const a = joined(left);
  const b = joined(right);

  return (
    a.length === b.length &&
    a.every(
      (interval, index) =>
        compareLowerBounds(interval.lower, b[index]?.lower) === 0 &&
        compareUpperBounds(interval.upper, b[index]?.upper) === 0,
    )
  );
}

/** Whether a version is beyond everything the range allows, such as a lock above `~1.8.0`. */
export function aboveRange(version: ParsedVersion, range: VersionRange): boolean {
  return (
    range.length > 0 &&
    range.every((interval) => interval.upper !== undefined && !below(version, interval.upper))
  );
}

function floorOf(interval: Interval): Bound | undefined {
  const { lower } = interval;
  const zero =
    lower?.inclusive &&
    lower.version.stability === 'dev' &&
    lower.version.numbers.every((part) => part === 0);

  return zero ? undefined : lower;
}

function joined(range: VersionRange): Interval[] {
  const sorted = range
    .map((interval) => {
      const lower = floorOf(interval);
      return { ...(lower ? { lower } : {}), ...(interval.upper ? { upper: interval.upper } : {}) };
    })
    .sort((a, b) => compareLowerBounds(a.lower, b.lower));
  const result: Interval[] = [];

  for (const interval of sorted) {
    const last = result.at(-1);

    if (last && reaches(last.upper, interval.lower)) {
      const upper =
        compareUpperBounds(last.upper, interval.upper) >= 0 ? last.upper : interval.upper;
      result[result.length - 1] = {
        ...(last.lower ? { lower: last.lower } : {}),
        ...(upper ? { upper } : {}),
      };
    } else {
      result.push(interval);
    }
  }

  return result;
}

/** Whether a ceiling meets or passes the next floor, leaving no gap between the two intervals. */
function reaches(upper: Bound | undefined, lower: Bound | undefined): boolean {
  if (!upper || !lower) {
    return true;
  }

  const order = compareVersions(upper.version, lower.version);

  return order > 0 || (order === 0 && (upper.inclusive || lower.inclusive));
}
