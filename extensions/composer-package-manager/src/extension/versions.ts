/**
 * Composer versions are not semver: they have up to four numeric parts, calendar versions exist, a
 * `v` prefix is common and stability ranks dev < alpha < beta < RC < stable < patch. This is the
 * subset of Composer's own parser that releases use; branches (`dev-main`, `1.x-dev`) are not
 * versions here, so parsing them fails and callers treat the package as having no baseline.
 */

export type Stability = 'alpha' | 'beta' | 'dev' | 'patch' | 'RC' | 'stable';

const STABILITY_RANK: Readonly<Record<Stability, number>> = {
  dev: 0,
  alpha: 1,
  beta: 2,
  RC: 3,
  stable: 4,
  patch: 5,
};

export interface ParsedVersion {
  /** Digits after the stability name, such as the 2 of `RC2`; compared part by part. */
  readonly modifier: readonly number[];
  readonly numbers: readonly [number, number, number, number];
  /** How many numeric parts the text gave, which decides how `^`, `~` and `-` expand it. */
  readonly specified: number;
  readonly stability: Stability;
}

const VERSION =
  /^v?(\d{1,10})(?:\.(\d{1,10}))?(?:\.(\d{1,10}))?(?:\.(\d{1,10}))?(?:[._-]?(stable|beta|b|RC|alpha|a|patch|pl|p)((?:[.-]?\d+)*))?$/iu;

const STABILITY_NAMES: Readonly<Record<string, Stability>> = {
  a: 'alpha',
  alpha: 'alpha',
  b: 'beta',
  beta: 'beta',
  p: 'patch',
  patch: 'patch',
  pl: 'patch',
  rc: 'RC',
  stable: 'stable',
};

export function parseVersion(text: string): ParsedVersion | undefined {
  const match = VERSION.exec(text.trim());

  if (!match) {
    return undefined;
  }

  const parts = [match[1], match[2], match[3], match[4]].filter(
    (part): part is string => part !== undefined,
  );
  const numbers = [...parts.map(Number), 0, 0, 0, 0].slice(0, 4) as [
    number,
    number,
    number,
    number,
  ];
  const stability = match[5] ? (STABILITY_NAMES[match[5].toLowerCase()] ?? 'stable') : 'stable';

  return {
    modifier: (match[6] ?? '').match(/\d+/gu)?.map(Number) ?? [],
    numbers,
    specified: parts.length,
    stability,
  };
}

export function makeVersion(
  numbers: readonly number[],
  stability: Stability = 'stable',
): ParsedVersion {
  return {
    modifier: [],
    numbers: [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0],
    specified: numbers.length,
    stability,
  };
}

export function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (let index = 0; index < 4; index += 1) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);

    if (difference !== 0) {
      return Math.sign(difference);
    }
  }

  const rank = STABILITY_RANK[left.stability] - STABILITY_RANK[right.stability];

  if (rank !== 0) {
    return Math.sign(rank);
  }

  for (let index = 0; index < Math.max(left.modifier.length, right.modifier.length); index += 1) {
    const a = left.modifier[index];
    const b = right.modifier[index];

    if (a === undefined || b === undefined) {
      return a === undefined ? -1 : 1;
    }

    if (a !== b) {
      return Math.sign(a - b);
    }
  }

  return 0;
}

/** Alpha, beta and RC releases; a patch release is as stable as the release it patches. */
export function isPrerelease(version: ParsedVersion): boolean {
  return version.stability !== 'stable' && version.stability !== 'patch';
}

/** Newest first; text that is not a release sorts last, in its given order. */
export function compareVersionTextsDescending(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);

  return a && b ? compareVersions(b, a) : a ? -1 : b ? 1 : 0;
}

export function isPrereleaseText(text: string): boolean {
  const version = parseVersion(text);
  return version !== undefined && isPrerelease(version);
}
