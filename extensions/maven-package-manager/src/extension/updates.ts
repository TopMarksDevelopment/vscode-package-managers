import { isRange, isSnapshot } from '../shared/coordinates';
import { compareVersions, flavourOf, isPrerelease } from './versions';

export interface UpdateQuery {
  /** The version the POM comes to once worked out; never a range. */
  readonly baseline: string;
  readonly includePrerelease: boolean;
  /** Central's versions, oldest first, in Maven's order (`readMetadata` gives them so). */
  readonly versions: readonly string[];
}

/**
 * The highest version above the baseline that may be offered. Maven's order decides what is above
 * (`1.0` and `1.0.0` are the same version, so neither is an update of the other), with three rules
 * of the view's own:
 *
 * - a pre-release (alpha, beta, milestone, release candidate) is offered only when asked for or
 *   when the baseline is one;
 * - a version is offered within its flavour: Guava's `-jre` and `-android` are two builds of one
 *   library, which Maven orders as one line, so `31.1-jre` is never offered `33.8.0-android`;
 * - a snapshot is never offered (Central has none).
 *
 * There is one kind of update, as a version is written exactly; whether it is a major one is the
 * reader's to judge from the two numbers.
 */
export function findUpdate(query: UpdateQuery): string | undefined {
  const allowPrerelease = query.includePrerelease || isPrerelease(query.baseline);
  const flavour = flavourOf(query.baseline);

  for (let index = query.versions.length - 1; index >= 0; index--) {
    const version = query.versions[index];

    if (
      version !== undefined &&
      !isSnapshot(version) &&
      (allowPrerelease || !isPrerelease(version)) &&
      compareVersions(version, query.baseline) > 0 &&
      flavourOf(version) === flavour
    ) {
      return version;
    }
  }

  return undefined;
}

/**
 * Why a version is not looked up for an update or advisories, phrased, or undefined when it can be:
 * it was not worked out, is a range (which version is used is the resolver's choice), is a snapshot
 * (Central has none) or is not a version a request could carry.
 */
export function versionGap(version: string | undefined): string | undefined {
  if (version === undefined) {
    return 'Its version was not worked out.';
  }

  if (isRange(version)) {
    return 'Its version is a range, and which version Maven uses is decided when it builds.';
  }

  if (isSnapshot(version)) {
    return 'Its version is a snapshot, which Maven Central does not hold.';
  }

  return undefined;
}
