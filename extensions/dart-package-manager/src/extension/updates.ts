import type { VersionConstraint, VersionRange } from './versions';
import { allows, compareVersions, isPrerelease, parseConstraint, parseVersion } from './versions';
import type { Version } from './versions';

/** One version of a package as its repository lists it, reduced to what an update is decided by. */
export interface Release {
  /** Its pubspec's `environment.flutter`, as written. */
  readonly flutter?: string;
  readonly retracted: boolean;
  /** Its pubspec's `environment.sdk`, as written. */
  readonly sdk?: string;
  readonly version: string;
}

export interface UpdateQuery {
  /** The locked version: the baseline an update is newer than. */
  readonly baseline: string;
  /** As the pubspec writes it; absent for a declaration with none, which is `any`. */
  readonly constraint?: string;
  /** What the project declares of the SDKs; absent ends hold nothing back. */
  readonly environment: { readonly flutter?: string; readonly sdk?: string };
  readonly includePrerelease?: boolean;
  /**
   * The SDKs that would run this project's changes, when they were asked (a trusted workspace with
   * Dart found). Each one known replaces the project's declared lower bound, as pub's solver
   * compares a version's SDK constraint with the SDK it runs on.
   */
  readonly installed?: InstalledSdks;
  readonly releases: readonly Release[];
}

/** The Dart and Flutter versions that run a project's changes, as they reported them. */
export interface InstalledSdks {
  readonly dart?: string;
  readonly flutter?: string;
}

export type UpdateRoute =
  /** The constraint allows it, so only the lock moves (`pub upgrade name`). */
  | 'within'
  /** It is outside the constraint, which becomes `^version` (`pub add`). */
  | 'past'
  /** The constraint could not be read, so whether it is inside it is not known. */
  | 'unknown';

export interface UpdateAnswer {
  /** Why a newer version was not chosen: it needs a newer Dart or Flutter than the project declares. */
  readonly heldBack?: string;
  /** For `past`: the newest version the constraint still allows that is newer than the lock. */
  readonly lockVersion?: string;
  /** What to tell the user before anything runs; nothing for an update that only moves the lock. */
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
 * The newest release newer than the baseline that may be offered: never a retracted one, a
 * pre-release only when asked for or when the baseline is one, and never one whose Dart or Flutter
 * the SDK rules out, which is how pub's solver skips it: the SDK that runs the project's changes
 * when it is known, else the project's declared lower bound. Whether
 * the update is inside the declared constraint is a separate question (`route`): one outside it is
 * still an update, offered as a new `^` constraint. Undefined when there is nothing to say.
 */
export function findUpdate(query: UpdateQuery): UpdateAnswer | undefined {
  const baseline = parseVersion(query.baseline);

  if (!baseline) {
    return undefined;
  }

  const allowPrerelease = query.includePrerelease === true || isPrerelease(baseline);
  const newer: Candidate[] = [];

  for (const release of query.releases) {
    const parsed = parseVersion(release.version);

    if (
      parsed &&
      !release.retracted &&
      (allowPrerelease || !isPrerelease(parsed)) &&
      compareVersions(parsed, baseline) > 0
    ) {
      newer.push({ parsed, release });
    }
  }

  const reasons = new Map<Candidate, string>();
  const fits = (candidate: Candidate): boolean => {
    const reason = sdkReason(candidate.release, query.environment, query.installed);

    if (reason) {
      reasons.set(candidate, reason);
    }

    return reason === undefined;
  };
  const usable = newer.filter(fits);
  const newest = highest(newer);
  const best = highest(usable);
  const heldBack =
    newest && newest !== best
      ? `${newest.release.version} needs ${reasons.get(newest) ?? 'a newer SDK'}.`
      : undefined;

  if (!best) {
    return heldBack ? { heldBack } : undefined;
  }

  const version = best.release.version;
  const base = { version, ...(heldBack ? { heldBack } : {}) };
  const allowed = allowsOf(query.constraint);

  if (!allowed) {
    return {
      ...base,
      note: `Could not compare ${version} with ${query.constraint ?? 'the constraint'}, so it may be outside it.`,
      route: 'unknown',
    };
  }

  if (allowed(best.parsed)) {
    return { ...base, route: 'within' };
  }

  const within = highest(usable.filter((candidate) => allowed(candidate.parsed)));

  return {
    ...base,
    note: `${version} is outside ${query.constraint ?? ''}: this changes the constraint to ^${version}.${within ? ` The lock can still move to ${within.release.version} within it.` : ''}`,
    route: 'past',
    ...(within ? { lockVersion: within.release.version } : {}),
  };
}

/**
 * The newest release a constraint allows that pub would choose: not retracted, a pre-release only
 * when asked for or when `floor` is one, and fitting the SDK as `findUpdate` decides. Undefined
 * when the constraint cannot be read or allows none. This is where `pub upgrade name` and
 * `pub add name:^x` land when nothing else holds the package back.
 */
export function newestAllowed(
  constraint: string | undefined,
  query: Omit<UpdateQuery, 'baseline' | 'constraint'> & { readonly floor: string },
): string | undefined {
  const allowed = allowsOf(constraint);
  const floor = parseVersion(query.floor);

  if (!allowed || !floor) {
    return undefined;
  }

  const allowPrerelease = query.includePrerelease === true || isPrerelease(floor);
  const usable: Candidate[] = [];

  for (const release of query.releases) {
    const parsed = parseVersion(release.version);

    if (
      parsed &&
      !release.retracted &&
      (allowPrerelease || !isPrerelease(parsed)) &&
      allowed(parsed) &&
      sdkReason(release, query.environment, query.installed) === undefined
    ) {
      usable.push({ parsed, release });
    }
  }

  return highest(usable)?.release.version;
}

function highest(candidates: readonly Candidate[]): Candidate | undefined {
  let best: Candidate | undefined;

  for (const candidate of candidates) {
    if (!best || compareVersions(candidate.parsed, best.parsed) > 0) {
      best = candidate;
    }
  }

  return best;
}

/** A constraint as a function, undefined when it cannot be read; none is `any`. */
function allowsOf(text: string | undefined): ((version: Version) => boolean) | undefined {
  if (text === undefined) {
    return () => true;
  }

  const constraint = tryParse(text);

  return constraint ? (version) => allows(constraint, version) : undefined;
}

function tryParse(text: string): VersionConstraint | undefined {
  try {
    return parseConstraint(text);
  } catch {
    return undefined;
  }
}

/**
 * What a release needs that the SDK it would run on does not give, phrased; undefined when it fits.
 * The installed SDK is the one pub compares with; without it, the project's declared lower bound
 * stands for it.
 */
function sdkReason(
  release: Release,
  environment: UpdateQuery['environment'],
  installed: InstalledSdks | undefined,
): string | undefined {
  if (release.sdk !== undefined && installed?.dart !== undefined) {
    if (sdkAllowsVersion(release.sdk, installed.dart) === false) {
      return `Dart ${release.sdk}, and the Dart that runs this project's changes is ${installed.dart}`;
    }
  } else if (release.sdk !== undefined && environment.sdk !== undefined) {
    if (sdkAllows(release.sdk, environment.sdk) === false) {
      return `Dart ${release.sdk}, and this project declares ${environment.sdk}`;
    }
  }

  if (release.flutter !== undefined && installed?.flutter !== undefined) {
    if (flutterAllowsVersion(release.flutter, installed.flutter) === false) {
      return `Flutter ${release.flutter}, and the Flutter that runs this project's changes is ${installed.flutter}`;
    }
  } else if (release.flutter !== undefined && environment.flutter !== undefined) {
    if (flutterAllows(release.flutter, environment.flutter) === false) {
      return `Flutter ${release.flutter}, and this project declares ${environment.flutter}`;
    }
  }

  return undefined;
}

/** The lowest version a range allows, when it has one: where the project says it starts. */
function floorOf(constraint: VersionConstraint | undefined): Version | undefined {
  if (constraint?.kind === 'exact') {
    return constraint.version;
  }

  return constraint?.kind === 'range' && constraint.min && constraint.includeMin
    ? constraint.min
    : undefined;
}

/** pub's `LanguageVersion.fromSdkConstraint`: the major and minor of the lower bound, else 2.0. */
function languageVersionOf(range: VersionRange): readonly [bigint, bigint] {
  return range.min ? [range.min.major, range.min.minor] : [2n, 0n];
}

/**
 * The Dart constraint as pub interprets a dependency's (read in `pubspec.dart`, as written by
 * `interpretDartSdkConstraint`): no upper bound is `<2.0.0` when the lower bound is below 2.0.0,
 * and a null-safe package (language version 2.12 or later) that says `<3.0.0` is taken to say
 * `<4.0.0`, which is what lets such a package run on Dart 3.
 */
function interpretDart(constraint: VersionConstraint): VersionConstraint {
  if (constraint.kind !== 'range') {
    return constraint;
  }

  const [major, minor] = languageVersionOf(constraint);

  if (!constraint.max) {
    return !constraint.min || constraint.min.major < 2n
      ? { ...constraint, includeMax: false, max: parseVersion('2.0.0-0') as Version }
      : constraint;
  }

  const isThreeZero =
    !constraint.includeMax &&
    constraint.max.major === 3n &&
    constraint.max.minor === 0n &&
    constraint.max.patch === 0n &&
    constraint.max.preRelease.length === 1 &&
    constraint.max.preRelease[0] === 0n;

  return isThreeZero && (major > 2n || (major === 2n && minor >= 12n))
    ? { ...constraint, max: parseVersion('4.0.0-0') as Version }
    : constraint;
}

/**
 * Whether a Dart constraint, as pub interprets it, allows one Dart version; undefined when either
 * cannot be read. Used for a dependency's constraint against the Dart that runs a change, and for
 * the project's own (pub refuses a project whose constraint excludes the Dart it runs on).
 */
export function sdkAllowsVersion(required: string, version: string): boolean | undefined {
  const needs = tryParse(required);
  const have = parseVersion(version);

  return needs && have ? allows(interpretDart(needs), have) : undefined;
}

/** The same for Flutter, whose upper bound in a dependency's pubspec pub ignores. */
export function flutterAllowsVersion(required: string, version: string): boolean | undefined {
  const needs = tryParse(required);
  const have = parseVersion(version);

  return needs && have ? allows(lowerOnly(needs), have) : undefined;
}

function lowerOnly(constraint: VersionConstraint): VersionConstraint {
  if (constraint.kind !== 'range') {
    return constraint;
  }

  const { includeMax: _includeMax, max: _max, ...rest } = constraint;

  return { ...rest, includeMax: false };
}

/**
 * Whether the Dart a version's pubspec asks for includes the lowest Dart the project says it
 * supports; undefined when either cannot be read or the project names no lower bound, which holds
 * nothing back.
 */
export function sdkAllows(required: string, declared: string): boolean | undefined {
  const needs = tryParse(required);
  const floor = floorOf(tryParse(declared));

  return needs && floor ? allows(interpretDart(needs), floor) : undefined;
}

/**
 * The same for Flutter, whose upper bound a dependency's pubspec does not get to set (read in
 * `interpretFlutterSdkConstraint`: only the lower bound counts).
 */
export function flutterAllows(required: string, declared: string): boolean | undefined {
  const needs = tryParse(required);
  const floor = floorOf(tryParse(declared));

  return needs && floor ? allows(lowerOnly(needs), floor) : undefined;
}
