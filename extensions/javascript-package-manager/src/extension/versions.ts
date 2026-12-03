import semver from 'semver';

export interface Baseline {
  readonly source: 'installed' | 'lockfile' | 'range';
  readonly version: string;
}

export interface RegistryVersion {
  readonly deprecated: boolean;
  readonly version: string;
}

const UNBOUNDED = new Set(['', '*', 'x', 'X', 'latest']);

/**
 * Whether a specifier names registry versions. Workspace links, file paths, git URLs, aliases and
 * dist-tags are all resolved by the package manager, not by comparing version numbers.
 */
export function isRegistryRange(range: string): boolean {
  const trimmed = range.trim();
  return !UNBOUNDED.has(trimmed) && semver.validRange(trimmed) !== null;
}

/**
 * A version a lockfile or an installed copy gives for a dependency, when it is one that the
 * dependency's range allows. A range that is not a registry range (a link, a git address, an
 * alias) allows no comparison, so a version it resolved to is taken as it is.
 */
export function plausibleVersion(range: string, candidate: string | undefined): string | undefined {
  const version = candidate === undefined ? null : semver.valid(candidate);

  if (version === null) {
    return undefined;
  }

  return !isRegistryRange(range) ||
    semver.satisfies(version, range.trim(), { includePrerelease: true })
    ? version
    : undefined;
}

/**
 * The lowest version a registry range permits: what a project declares, which is not a promise of
 * what it has installed, and so is never compared against the registry. It is what Consolidate
 * lines projects up by.
 */
export function floorOf(range: string): string | undefined {
  return isRegistryRange(range)
    ? (semver.minVersion(range.trim())?.version ?? undefined)
    : undefined;
}

/**
 * The version to compare against the registry: what is installed, as a lockfile or the installed
 * copy says, or a range that names exactly one version. Any other range does not say which version
 * a project has, so there is no baseline and the package is neither offered an update nor checked
 * for vulnerabilities: a guess from the range would report advisories already fixed in what is
 * installed, and offer updates to a version already in use.
 */
export function baselineOf(
  range: string,
  resolved: string | undefined,
  resolvedFrom: 'installed' | 'lockfile' = 'lockfile',
): Baseline | undefined {
  if (resolved && semver.valid(resolved)) {
    return { source: resolvedFrom, version: resolved };
  }

  const exact = isRegistryRange(range) ? semver.valid(range.trim()) : null;

  return exact ? { source: 'range', version: exact } : undefined;
}

/**
 * The highest newer version, or nothing when the baseline is already current. Prereleases are only
 * offered when requested or already in use, and deprecated versions are never offered.
 */
export function findUpdate(
  baseline: string,
  versions: readonly RegistryVersion[],
  includePrerelease: boolean,
): string | undefined {
  const allowPrerelease = includePrerelease || semver.prerelease(baseline) !== null;
  const candidates = versions
    .filter((entry) => !entry.deprecated && semver.valid(entry.version))
    .filter((entry) => allowPrerelease || semver.prerelease(entry.version) === null)
    .filter((entry) => semver.gt(entry.version, baseline))
    .map((entry) => entry.version);

  return candidates.sort(semver.rcompare)[0];
}

/** Highest version first; text that is not a version sorts last, so odd ranges never lead a list. */
export function compareVersionsDescending(left: string, right: string): number {
  const leftValid = semver.valid(left) !== null;
  const rightValid = semver.valid(right) !== null;

  if (leftValid && rightValid) {
    return semver.rcompare(left, right);
  }

  return Number(rightValid) - Number(leftValid) || left.localeCompare(right);
}

export function isPrerelease(version: string): boolean {
  return semver.prerelease(version) !== null;
}

/** Whether an advisory's affected range covers a version. */
export function isAffected(version: string, vulnerableRange: string): boolean {
  return semver.satisfies(version, vulnerableRange, { includePrerelease: true });
}
