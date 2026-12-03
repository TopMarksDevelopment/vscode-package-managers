import type { UpdateRoute } from '../shared/model';
import { parseRequirement, satisfies } from './requirements';
import { needsNewerRust } from './rustVersion';
import type { Version } from './versions';
import { compareParsed, parseVersion } from './versions';

/** One version of a crate as the index lists it, reduced to what an update is decided by. */
export interface Release {
  readonly rustVersion?: string;
  readonly version: string;
  readonly yanked: boolean;
}

export interface UpdateQuery {
  readonly baseline: string;
  readonly includePrerelease?: boolean;
  readonly releases: readonly Release[];
  /** As the manifest writes it; absent for a declaration whose requirement is not known. */
  readonly requirement?: string;
  /** What the project declares; absent when it declares none, which is not taken to mean any. */
  readonly rustVersion?: string;
}

export interface UpdateAnswer {
  /** Why a newer version was not chosen: it needs a newer Rust than the project declares. */
  readonly heldBack?: string;
  /**
   * When the update needs a new requirement, the newest version the current one still allows and
   * that is newer than the baseline: where the lock alone can move.
   */
  readonly lockVersion?: string;
  /** What to tell the user before anything runs; nothing for one that only moves the lock. */
  readonly note?: string;
  readonly route?: UpdateRoute;
  /** The newest version that is newer than the baseline and may be offered. */
  readonly version?: string;
}

interface Candidate {
  readonly parsed: Version;
  readonly release: Release;
}

/**
 * The newest release newer than the baseline that may be offered: never a yanked one, a pre-release
 * only when asked for or when the baseline is one, and, when the project declares a `rust-version`,
 * only one that fits it. Whether the update fits the declared requirement is a separate question
 * (`route`): an update outside it is still an update. Undefined when there is nothing to say.
 */
export function findUpdate(query: UpdateQuery): UpdateAnswer | undefined {
  const baseline = parseVersion(query.baseline);

  if (!baseline) {
    return undefined;
  }

  const allowPrerelease = query.includePrerelease === true || baseline.prerelease.length > 0;
  const requirement =
    query.requirement === undefined ? undefined : parseRequirement(query.requirement);
  const newer: Candidate[] = [];

  for (const release of query.releases) {
    const parsed = parseVersion(release.version);

    if (
      parsed &&
      !release.yanked &&
      (allowPrerelease || parsed.prerelease.length === 0) &&
      compareParsed(parsed, baseline) > 0
    ) {
      newer.push({ parsed, release });
    }
  }

  const fits = (candidate: Candidate): boolean =>
    query.rustVersion === undefined ||
    candidate.release.rustVersion === undefined ||
    needsNewerRust(candidate.release.rustVersion, query.rustVersion) !== true;
  const newest = highest(newer);
  const best = highest(newer.filter(fits));
  const heldBack =
    newest && newest !== best && query.rustVersion !== undefined
      ? `${newest.release.version} needs Rust ${newest.release.rustVersion ?? ''}, and this project declares ${query.rustVersion}.`
      : undefined;

  if (!best) {
    return heldBack ? { heldBack } : undefined;
  }

  const version = best.release.version;
  const base = { version, ...(heldBack ? { heldBack } : {}) };

  if (!requirement) {
    return {
      ...base,
      note: `Could not compare ${version} with ${query.requirement ?? 'a requirement that is not known'}, so it may need a new requirement.`,
      route: 'unknown',
    };
  }

  if (satisfies(requirement, best.parsed)) {
    return { ...base, route: 'lock' };
  }

  const within = highest(
    newer.filter((candidate) => fits(candidate) && satisfies(requirement, candidate.parsed)),
  );

  return {
    ...base,
    note: `Needs a new requirement: ${version} is outside ${query.requirement ?? ''}.${within ? ` The lock can still move to ${within.release.version} within it.` : ''}`,
    route: 'requirement',
    ...(within ? { lockVersion: within.release.version } : {}),
  };
}

function highest(candidates: readonly Candidate[]): Candidate | undefined {
  let best: Candidate | undefined;

  for (const candidate of candidates) {
    if (!best || compareParsed(candidate.parsed, best.parsed) > 0) {
      best = candidate;
    }
  }

  return best;
}
