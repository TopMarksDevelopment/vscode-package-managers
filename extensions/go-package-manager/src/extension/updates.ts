import { compareGoVersions, isValidGoVersion } from './goVersions';
import {
  compareVersions,
  isPrerelease,
  isPseudoVersion,
  parseVersion,
  pseudoVersionTime,
} from './versions';

export interface Retraction {
  readonly high: string;
  readonly low: string;
}

export interface UpdateQuery {
  readonly baseline: string;
  /** Versions this project's `exclude` forbids, which Go refuses (seen). */
  readonly excluded?: ReadonlySet<string>;
  /** The `go` line of the versions whose `go.mod` was read. */
  readonly goLines: ReadonlyMap<string, string>;
  readonly includePrerelease: boolean;
  /** The project's own `go` line, when it has one. */
  readonly projectGo?: string;
  /**
   * When each release was made, as the proxy's `.info` says (an ISO time), for the versions an
   * update from a pseudo-version could move to. Only a pseudo-version baseline reads it.
   */
  readonly releaseTimes?: ReadonlyMap<string, string>;
  /** Read from the `go.mod` of the module's newest version, which is where Go reads them. */
  readonly retractions: readonly Retraction[];
  /** The proxy's versions, without pseudo-versions or anything that is not a version. */
  readonly versions: readonly string[];
}

export interface UpdateAnswer {
  /** The `go` line of the version's `go.mod`, when it was read and is one Go can read. */
  readonly needsGo?: string;
  /** What to know before the update is made, for example that it raises the project's `go` line. */
  readonly note?: string;
  readonly version: string;
}

export function isRetracted(version: string, retractions: readonly Retraction[]): boolean {
  return retractions.some(
    (range) =>
      compareVersions(version, range.low) >= 0 && compareVersions(version, range.high) <= 0,
  );
}

/** Whether a version may be offered at all: not retracted, not excluded, a pre-release only if allowed. */
function offerable(query: UpdateQuery, version: string, allowPrerelease: boolean): boolean {
  return (
    (allowPrerelease || !isPrerelease(version)) &&
    !query.excluded?.has(version) &&
    !isRetracted(version, query.retractions)
  );
}

/**
 * What to say of an update to `best`: the `go` line it needs, and, when that is higher than the
 * project's, that Go raises it and adds a `toolchain` line (seen: `go get` does both). A `lead`
 * sentence, if there is one, comes first.
 */
function answerFor(query: UpdateQuery, best: string, lead?: string): UpdateAnswer {
  const needs = query.goLines.get(best);
  const raises =
    needs !== undefined &&
    query.projectGo !== undefined &&
    isValidGoVersion(needs) &&
    isValidGoVersion(query.projectGo) &&
    compareGoVersions(needs, query.projectGo) > 0;
  const note = [
    lead,
    raises && needs !== undefined && query.projectGo !== undefined
      ? `It raises the go line of go.mod from ${query.projectGo} to ${needs}, and Go adds a toolchain line.`
      : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join(' ');

  return {
    version: best,
    ...(needs !== undefined && isValidGoVersion(needs) ? { needsGo: needs } : {}),
    ...(note === '' ? {} : { note }),
  };
}

/**
 * The highest version newer than the baseline that may be offered: not retracted, not excluded by
 * the project, and a pre-release only when asked for or when the baseline is one. A pseudo-version
 * baseline is a commit and is compared by `findPinnedUpdate`, so it has no update here. There is one
 * kind of update, since a requirement is an exact version. When the version's `go.mod` is known and
 * says a higher `go` line than the project's, the answer says the update raises it (seen: `go get`
 * moves the line, and adds a `toolchain` one).
 */
export function findUpdate(query: UpdateQuery): UpdateAnswer | undefined {
  if (!parseVersion(query.baseline) || isPseudoVersion(query.baseline)) {
    return undefined;
  }

  const allowPrerelease = query.includePrerelease || isPrerelease(query.baseline);
  let best: string | undefined;

  for (const version of query.versions) {
    if (
      offerable(query, version, allowPrerelease) &&
      compareVersions(version, query.baseline) > 0 &&
      (best === undefined || compareVersions(version, best) > 0)
    ) {
      best = version;
    }
  }

  return best === undefined ? undefined : answerFor(query, best);
}

/**
 * What a requirement pinned to a commit (a pseudo-version) is offered. Seen with Go 1.24.7
 * (`go list -m -u`, a folder proxy): Go looks at the highest release only, and offers it if it is
 * higher by version than the pseudo-version and was made at or after the commit the pseudo-version
 * names (to the second; a release that is older than the commit is not offered, even when a lower
 * release is newer). It does not fall back to a lower release, and neither does this. What it
 * cannot know, from a proxy, is whether the release contains the commit; Go accepts that too, and
 * the note says so.
 *
 * `unknown` is a release whose time was not read: it is said, never taken as "nothing newer".
 */
export type PinnedUpdate =
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown'; readonly reason: string }
  | { readonly kind: 'update'; readonly update: UpdateAnswer };

export function findPinnedUpdate(query: UpdateQuery): PinnedUpdate {
  const committed = pseudoVersionTime(query.baseline);

  if (!isPseudoVersion(query.baseline)) {
    return { kind: 'none' };
  }

  if (committed === undefined) {
    return {
      kind: 'unknown',
      reason:
        'The time in this pseudo-version is not a real time, so it is not compared with a release.',
    };
  }

  // The baseline's own pre-release part is the commit's, not a road the module is on.
  let best: string | undefined;

  for (const version of query.versions) {
    if (
      offerable(query, version, query.includePrerelease) &&
      (best === undefined || compareVersions(version, best) > 0)
    ) {
      best = version;
    }
  }

  if (best === undefined || compareVersions(best, query.baseline) <= 0) {
    return { kind: 'none' };
  }

  const read = query.releaseTimes?.get(best);
  const released = read === undefined ? Number.NaN : Date.parse(read);

  if (!Number.isFinite(released)) {
    return {
      kind: 'unknown',
      reason: `The proxy's date for ${best} could not be read, so it is not compared with the commit.`,
    };
  }

  return released < committed
    ? { kind: 'none' }
    : {
        kind: 'update',
        update: answerFor(
          query,
          best,
          `This requirement is a commit made on ${day(committed)}. ${best} was published on ${day(released)}, so Go would move to it; the proxy cannot say whether it contains that commit.`,
        ),
      };
}

function day(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}
