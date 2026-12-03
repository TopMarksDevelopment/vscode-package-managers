import { isValidVersion } from '../shared/names';

/**
 * Semver 2.0, which is what Cargo versions are: three numbers, an optional pre-release and build
 * metadata that does not take part in ordering. Requirements are read by `requirements.ts`.
 */
export interface Version {
  readonly numbers: readonly [number, number, number];
  readonly prerelease: readonly string[];
}

export function parseVersion(text: string): Version | undefined {
  if (!isValidVersion(text)) {
    return undefined;
  }

  const [core = '', rest] = splitOnce(text.split('+', 1)[0] ?? '', '-');
  const [major = 0, minor = 0, patch = 0] = core.split('.').map(Number);

  return {
    numbers: [major, minor, patch],
    prerelease: rest === undefined ? [] : rest.split('.'),
  };
}

export function isPrerelease(text: string): boolean {
  return (parseVersion(text)?.prerelease.length ?? 0) > 0;
}

/** Semver precedence; a version that cannot be read sorts below every one that can. */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);

  return a && b ? compareParsed(a, b) : a ? 1 : b ? -1 : 0;
}

export function compareParsed(a: Version, b: Version): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);

    if (difference !== 0) {
      return Math.sign(difference);
    }
  }

  return comparePrerelease(a.prerelease, b.prerelease);
}

/**
 * Semver's order of pre-release parts: none ranks above any (a release is later than its own
 * pre-releases), then identifier by identifier, a shorter list below a longer one it starts.
 */
export function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) {
    return Math.sign(b.length - a.length);
  }

  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index];
    const y = b[index];

    if (x === undefined || y === undefined) {
      return x === undefined ? -1 : 1;
    }

    const order = compareIdentifiers(x, y);

    if (order !== 0) {
      return order;
    }
  }

  return 0;
}

/** Numeric identifiers rank by value and below alphanumeric ones, which rank as ASCII text. */
function compareIdentifiers(x: string, y: string): number {
  const xNumeric = /^\d+$/u.test(x);
  const yNumeric = /^\d+$/u.test(y);

  if (xNumeric && yNumeric) {
    return Math.sign(Number(x) - Number(y));
  }

  if (xNumeric !== yNumeric) {
    return xNumeric ? -1 : 1;
  }

  return x < y ? -1 : x > y ? 1 : 0;
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const at = text.indexOf(separator);
  return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}
