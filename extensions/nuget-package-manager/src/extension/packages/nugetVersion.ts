/**
 * NuGet version and version-range semantics, implemented to match `NuGet.Versioning`: one to four
 * numeric parts, SemVer 2.0.0 release labels compared identifier by identifier (numeric
 * identifiers numerically, others case-insensitively), and build metadata ignored for ordering.
 */
export interface NuGetVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly revision: number;
  readonly releaseLabels: readonly string[];
  readonly metadata?: string;
  /** The text exactly as it was parsed, trimmed. */
  readonly original: string;
}

export interface VersionRange {
  readonly floating: boolean;
  readonly max?: NuGetVersion;
  readonly maxInclusive: boolean;
  readonly min?: NuGetVersion;
  readonly minInclusive: boolean;
  readonly original: string;
}

const VERSION_PATTERN =
  /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
const MAX_VERSION_PART = 2_147_483_647;

export function parseVersion(text: string): NuGetVersion | undefined {
  const trimmed = text.trim();
  const match = VERSION_PATTERN.exec(trimmed);

  if (!match) {
    return undefined;
  }

  const parts = [match[1], match[2], match[3], match[4]].map((part) =>
    part === undefined ? 0 : Number(part),
  );

  if (parts.some((part) => !Number.isSafeInteger(part) || part > MAX_VERSION_PART)) {
    return undefined;
  }

  const [major = 0, minor = 0, patch = 0, revision = 0] = parts;
  const version: NuGetVersion = {
    major,
    minor,
    patch,
    releaseLabels: match[5] ? match[5].split('.') : [],
    revision,
    original: trimmed,
  };

  return match[6] ? { ...version, metadata: match[6] } : version;
}

export function isPrerelease(version: NuGetVersion): boolean {
  return version.releaseLabels.length > 0;
}

/** The normalized form NuGet uses for comparisons and feed URLs, without build metadata. */
export function normalizeVersion(version: NuGetVersion): string {
  const core = `${version.major}.${version.minor}.${version.patch}`;
  const revision = version.revision > 0 ? `.${version.revision}` : '';
  const release = isPrerelease(version) ? `-${version.releaseLabels.join('.')}` : '';
  return `${core}${revision}${release}`;
}

export function compareVersions(left: NuGetVersion, right: NuGetVersion): number {
  const numericComparison =
    left.major - right.major ||
    left.minor - right.minor ||
    left.patch - right.patch ||
    left.revision - right.revision;

  if (numericComparison !== 0) {
    return Math.sign(numericComparison);
  }

  if (!isPrerelease(left) || !isPrerelease(right)) {
    return Number(isPrerelease(right)) - Number(isPrerelease(left));
  }

  const length = Math.min(left.releaseLabels.length, right.releaseLabels.length);

  for (let index = 0; index < length; index += 1) {
    const comparison = compareReleaseLabel(
      left.releaseLabels[index] as string,
      right.releaseLabels[index] as string,
    );

    if (comparison !== 0) {
      return comparison;
    }
  }

  return Math.sign(left.releaseLabels.length - right.releaseLabels.length);
}

export function versionsEqual(left: NuGetVersion, right: NuGetVersion): boolean {
  return compareVersions(left, right) === 0;
}

/** Compares version strings, ordering unparseable text after every valid version. */
export function compareVersionText(left: string, right: string): number {
  const leftVersion = parseVersion(left);
  const rightVersion = parseVersion(right);

  if (leftVersion && rightVersion) {
    return compareVersions(leftVersion, rightVersion);
  }

  if (leftVersion || rightVersion) {
    return leftVersion ? -1 : 1;
  }

  return left.localeCompare(right);
}

export function parseVersionRange(text: string): VersionRange | undefined {
  const original = text.trim();

  if (original.length === 0) {
    return undefined;
  }

  const first = original[0];
  const last = original[original.length - 1];

  if (first !== '[' && first !== '(') {
    return parseRangeBound(original, original);
  }

  if (last !== ']' && last !== ')') {
    return undefined;
  }

  const inner = original.slice(1, -1);
  const commaIndex = inner.indexOf(',');

  if (commaIndex === -1) {
    // A bracketed single version means an exact match and only the inclusive form is valid.
    const exact = parseVersion(inner);
    return first === '[' && last === ']' && exact
      ? {
          floating: false,
          max: exact,
          maxInclusive: true,
          min: exact,
          minInclusive: true,
          original,
        }
      : undefined;
  }

  if (inner.indexOf(',', commaIndex + 1) !== -1) {
    return undefined;
  }

  const minText = inner.slice(0, commaIndex).trim();
  const maxText = inner.slice(commaIndex + 1).trim();
  const floating = minText.includes('*');
  const min = minText.length > 0 ? parseMinimum(minText) : undefined;
  const max = maxText.length > 0 ? parseVersion(maxText) : undefined;

  if ((minText.length > 0 && !min) || (maxText.length > 0 && !max)) {
    return undefined;
  }

  if (min && max) {
    const comparison = compareVersions(min, max);

    if (comparison > 0 || (comparison === 0 && (first !== '[' || last !== ']'))) {
      return undefined;
    }
  }

  return {
    floating,
    maxInclusive: last === ']',
    minInclusive: first === '[',
    original,
    ...(max ? { max } : {}),
    ...(min ? { min } : {}),
  };
}

export function satisfiesRange(range: VersionRange, version: NuGetVersion): boolean {
  if (range.min) {
    const comparison = compareVersions(version, range.min);

    if (comparison < 0 || (comparison === 0 && !range.minInclusive)) {
      return false;
    }
  }

  if (range.max) {
    const comparison = compareVersions(version, range.max);

    if (comparison > 0 || (comparison === 0 && !range.maxInclusive)) {
      return false;
    }
  }

  return true;
}

/**
 * The version NuGet would select for a requested version when that version is available: the
 * inclusive lower bound. Floating, exclusive and unbounded requests have no fixed baseline.
 */
export function requestedBaselineVersion(requested: string): NuGetVersion | undefined {
  const range = parseVersionRange(requested);

  if (!range || range.floating || !range.min || !range.minInclusive) {
    return undefined;
  }

  return range.min;
}

/** Formats a range the way NuGet clients present dependency constraints. */
export function formatVersionRange(range: VersionRange): string {
  if (range.floating) {
    return range.original;
  }

  if (range.min && range.max && range.minInclusive && range.maxInclusive) {
    if (versionsEqual(range.min, range.max)) {
      return `= ${normalizeVersion(range.min)}`;
    }
  }

  const bounds = [
    range.min ? `${range.minInclusive ? '>=' : '>'} ${normalizeVersion(range.min)}` : undefined,
    range.max ? `${range.maxInclusive ? '<=' : '<'} ${normalizeVersion(range.max)}` : undefined,
  ].filter((bound): bound is string => bound !== undefined);

  return bounds.length > 0 ? bounds.join(' && ') : 'any version';
}

export function formatVersionRangeText(text: string): string {
  const range = parseVersionRange(text);
  return range ? formatVersionRange(range) : text;
}

function parseRangeBound(text: string, original: string): VersionRange | undefined {
  if (text.includes('*')) {
    const min = parseMinimum(text);
    return min
      ? { floating: true, maxInclusive: false, min, minInclusive: true, original }
      : undefined;
  }

  const min = parseVersion(text);
  return min
    ? { floating: false, maxInclusive: false, min, minInclusive: true, original }
    : undefined;
}

/**
 * Floating versions (`1.*`, `1.2.3-beta.*`, `*-*`) are represented by their lowest matching
 * version so they can still participate in range checks.
 */
function parseMinimum(text: string): NuGetVersion | undefined {
  if (!text.includes('*')) {
    return parseVersion(text);
  }

  const dashIndex = text.indexOf('-');
  const versionPart = dashIndex === -1 ? text : text.slice(0, dashIndex);
  const releasePart = dashIndex === -1 ? undefined : text.slice(dashIndex + 1);

  if (versionPart.includes('*')) {
    if (
      !/^(?:\d+\.){0,3}\*$/u.test(versionPart) ||
      (releasePart !== undefined && releasePart !== '*')
    ) {
      return undefined;
    }

    const prefix = versionPart.slice(0, -1).replace(/\.$/u, '');
    const base = prefix.length > 0 ? `${prefix}.0` : '0';
    return parseVersion(releasePart === undefined ? base : `${base}-0`);
  }

  if (releasePart === undefined || !/^(?:[0-9A-Za-z-]+\.)*[0-9A-Za-z-]*\*$/u.test(releasePart)) {
    return undefined;
  }

  const label = releasePart.slice(0, -1).replace(/\.$/u, '');
  return parseVersion(`${versionPart}-${label.length > 0 ? label : '0'}`);
}

function compareReleaseLabel(left: string, right: string): number {
  const leftNumeric = /^\d+$/u.test(left);
  const rightNumeric = /^\d+$/u.test(right);

  if (leftNumeric && rightNumeric) {
    return Math.sign(Number(left) - Number(right));
  }

  if (leftNumeric || rightNumeric) {
    return leftNumeric ? -1 : 1;
  }

  const leftLower = left.toLowerCase();
  const rightLower = right.toLowerCase();

  if (leftLower === rightLower) {
    return 0;
  }

  return leftLower < rightLower ? -1 : 1;
}
