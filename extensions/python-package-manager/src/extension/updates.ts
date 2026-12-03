import type { Tool, UpdateRoute } from '../shared/model';
import type { PoetryConstraint } from './poetryConstraints';
import { parsePoetryConstraint, satisfiesPoetry } from './poetryConstraints';
import { lowerBound, parseSpecifierSet, satisfies } from './specifiers';
import type { Version } from './versions';
import { compareParsed, parseVersion } from './versions';

/** One version of a package as an index lists it, reduced to what an update is decided by. */
export interface Release {
  readonly requiresPython?: string;
  readonly version: string;
  readonly wheel: boolean;
  readonly yanked: boolean;
}

/** A requirement, or a `requires-python`, with the syntax it is written in. */
export interface Constraint {
  readonly syntax: 'pep440' | 'poetry';
  readonly text: string;
}

export interface UpdateQuery {
  readonly baseline: string;
  readonly includePrerelease?: boolean;
  /** The requirement is an exact pin, which is the one form an update may replace. */
  readonly pinned: boolean;
  readonly releases: readonly Release[];
  /** As the file writes it; absent for a declaration with none, which every version satisfies. */
  readonly requirement?: Constraint;
  /** What the project declares; absent when it declares none, which is not taken to mean any. */
  readonly requiresPython?: Constraint;
  /** uv is run with `--no-build`, so it can take only a version that has a wheel. */
  readonly tool?: Tool;
}

export interface UpdateAnswer {
  /** Why a newer version was not chosen: it needs a newer Python, or has no wheel for uv to take. */
  readonly heldBack?: string;
  /**
   * When the update is outside the requirement, the newest version the requirement still allows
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
 * or a dev release only when asked for or when the baseline is one, only one the project's
 * `requires-python` admits, and, for a uv project, only one that has a wheel. Whether the update
 * fits the declared requirement is a separate question (`route`): an update outside it is still an
 * update, and is named even where no tool is asked to make it. Undefined when there is nothing to
 * say.
 */
export function findUpdate(query: UpdateQuery): UpdateAnswer | undefined {
  const baseline = parseVersion(query.baseline);

  if (!baseline) {
    return undefined;
  }

  const allowPrerelease = query.includePrerelease === true || isPre(baseline);
  const newer: Candidate[] = [];

  for (const release of query.releases) {
    const parsed = parseVersion(release.version);

    if (
      parsed &&
      !release.yanked &&
      (allowPrerelease || !isPre(parsed)) &&
      compareParsed(parsed, baseline) > 0
    ) {
      newer.push({ parsed, release });
    }
  }

  const floor = query.requiresPython ? pythonFloor(query.requiresPython) : undefined;
  const pythonFits = (candidate: Candidate): boolean =>
    floor === undefined || needsNewerPython(candidate.release.requiresPython, floor) !== true;
  const buildable = (candidate: Candidate): boolean =>
    query.tool !== 'uv' || candidate.release.wheel;
  const fits = (candidate: Candidate): boolean => pythonFits(candidate) && buildable(candidate);
  const newest = highest(newer);
  const best = highest(newer.filter(fits));
  const heldBack =
    newest && newest !== best
      ? !pythonFits(newest)
        ? `${newest.release.version} needs Python ${newest.release.requiresPython ?? ''}, and this project declares ${query.requiresPython?.text ?? ''}.`
        : `${newest.release.version} has no wheel, and uv is run without building, so it is not offered.`
      : undefined;

  if (!best) {
    return heldBack ? { heldBack } : undefined;
  }

  const version = best.release.version;
  const base = { version, ...(heldBack ? { heldBack } : {}) };

  if (query.pinned) {
    return {
      ...base,
      note: `Replaces the pin: the requirement becomes ==${version}.`,
      route: 'pin',
    };
  }

  const allows = allowsOf(query.requirement);

  if (!allows) {
    return {
      ...base,
      note: `Could not compare ${version} with ${query.requirement?.text ?? 'the requirement'}, so it may be outside it.`,
      route: 'unknown',
    };
  }

  if (allows(best.parsed)) {
    return { ...base, route: 'lock' };
  }

  const within = highest(newer.filter((candidate) => fits(candidate) && allows(candidate.parsed)));

  return {
    ...base,
    note: `${version} is outside ${query.requirement?.text ?? ''}: change the requirement in the file to take it.${within ? ` The lock can still move to ${within.release.version} within it.` : ''}`,
    route: 'outside',
    ...(within ? { lockVersion: within.release.version } : {}),
  };
}

function isPre(version: Version): boolean {
  return version.pre !== undefined || version.dev !== undefined;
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

/**
 * Whether a version satisfies the requirement, as a function; undefined when the requirement cannot
 * be read. No requirement at all is satisfied by every version.
 */
function allowsOf(
  requirement: Constraint | undefined,
): ((version: Version) => boolean) | undefined {
  if (!requirement) {
    return () => true;
  }

  if (requirement.syntax === 'poetry') {
    const constraint = parsePoetryConstraint(requirement.text);

    return constraint ? (version) => satisfiesPoetry(version, constraint) : undefined;
  }

  const set = parseSpecifierSet(requirement.text);

  return set ? (version) => satisfies(version, set) : undefined;
}

/**
 * Whether the requirement as written allows a version; undefined when either cannot be read, which
 * is never taken for "allows".
 */
export function requirementAllows(
  requirement: Constraint | undefined,
  version: string,
): boolean | undefined {
  const parsed = parseVersion(version);
  const allows = allowsOf(requirement);

  return parsed && allows ? allows(parsed) : undefined;
}

/**
 * The lowest Python a project says it supports: the floor of its `requires-python`, or, for a Poetry
 * constraint with alternatives, the lowest floor of any. Undefined when it sets none, and then
 * nothing is held back on its account.
 */
export function pythonFloor(declared: Constraint): Version | undefined {
  const alternatives: PoetryConstraint | undefined =
    declared.syntax === 'poetry'
      ? parsePoetryConstraint(declared.text)
      : [parseSpecifierSet(declared.text) ?? []];
  let lowest: Version | undefined;

  for (const set of alternatives ?? []) {
    const floor = lowerBound(set);

    if (!floor) {
      return undefined;
    }

    if (!lowest || compareParsed(floor, lowest) < 0) {
      lowest = floor;
    }
  }

  return lowest;
}

/**
 * Whether a version's `requires-python` starts above the project's own floor, so that the project
 * says it runs on a Python the version does not. It compares floors and resolves nothing: undefined
 * when the version's `requires-python` cannot be read or sets no floor, which holds nothing back.
 */
export function needsNewerPython(
  requiresPython: string | undefined,
  projectFloor: Version,
): boolean | undefined {
  const set = requiresPython === undefined ? undefined : parseSpecifierSet(requiresPython);
  const floor = set ? lowerBound(set) : undefined;

  return floor ? compareParsed(floor, projectFloor) > 0 : undefined;
}
