import type { Consolidation, PackageInstall, ProjectSummary } from '../shared/model';
import type { Listing } from './repository';
import type { InstalledSdks } from './updates';
import { newestAllowed } from './updates';
import { allows, compareVersionText, parseConstraint, parseVersion } from './versions';

/** One declaration of a package, with what is known of where it comes from. */
export interface ConsolidationInput {
  readonly install: PackageInstall;
  /** The listing of the repository it routes to, once answered. */
  readonly listing?: Listing;
  readonly project: ProjectSummary;
  /** The repository it is looked up in, normalised; absent for one looked up nowhere. */
  readonly routeUrl?: string;
}

export interface ConsolidationOptions {
  readonly includePrerelease?: boolean;
  readonly installedSdks?: (project: ProjectSummary) => InstalledSdks | undefined;
}

/**
 * A declaration takes part when it is hosted, not overridden, routed to a repository and locked:
 * the lock's version is what is compared, as Python's Consolidate compares locks.
 */
const considered = (
  input: ConsolidationInput,
): input is ConsolidationInput & { install: { locked: string }; routeUrl: string } =>
  input.install.source === 'hosted' &&
  !input.install.overridden &&
  input.install.locked !== undefined &&
  input.routeUrl !== undefined;

function constraintAllows(constraint: string | undefined, version: string): boolean | undefined {
  const parsed = parseVersion(version);

  if (!parsed) {
    return undefined;
  }

  try {
    return allows(parseConstraint(constraint ?? 'any'), parsed);
  } catch {
    return undefined;
  }
}

/**
 * What aligning one package across the projects that declare it comes to, and each install marked
 * with what that does to it. The target is the highest locked version; nothing newer is chosen.
 * Members of one workspace share a lock, so they never differ; this is for lone packages and
 * several workspaces. Because pub always takes the newest version a constraint allows, an install
 * is moved only where pub would land on the target exactly: through the lock (`pub upgrade name`)
 * when its constraint allows the target and nothing newer, else by raising its constraint to
 * `^target` (`pub add`) when that allows nothing newer. Anything else is held, with the reason.
 */
export function assessConsolidation(
  inputs: readonly ConsolidationInput[],
  options: ConsolidationOptions = {},
): { readonly consolidation?: Consolidation; readonly installs: PackageInstall[] } {
  const known = inputs.filter(considered);
  const unchanged = { installs: inputs.map((input) => input.install) };

  if (new Set(known.map((input) => input.install.locked)).size < 2) {
    return unchanged;
  }

  const unavailable = (reason: string) => ({
    ...unchanged,
    consolidation: { kind: 'unavailable' as const, reason },
  });

  if (new Set(known.map((input) => input.routeUrl)).size > 1) {
    const hosts = [...new Set(known.map((input) => input.install.repository ?? 'a repository'))];

    return unavailable(
      `Projects take it from different repositories (${hosts.join(', ')}); one name in two repositories may be two packages, so they are not aligned.`,
    );
  }

  if (known.some((input) => !parseVersion(input.install.locked))) {
    return unavailable('A locked version of it is not one that can be ordered.');
  }

  const target = known.reduce((best, input) =>
    compareVersionText(input.install.locked, best.install.locked) > 0 ? input : best,
  ).install.locked;
  const listing = known.find((input) => input.listing)?.listing;

  if (listing?.versions.some((entry) => entry.version === target && entry.retracted)) {
    return unavailable(
      `${target} is retracted: its publisher has withdrawn it, so nothing is moved to it.`,
    );
  }

  return {
    consolidation: { kind: 'needed', version: target },
    installs: inputs.map((input) =>
      considered(input) && input.install.locked !== target
        ? { ...input.install, consolidation: mark(input, target, options) }
        : input.install,
    ),
  };
}

function mark(
  input: ConsolidationInput,
  target: string,
  options: ConsolidationOptions,
): NonNullable<PackageInstall['consolidation']> {
  const { install, listing, project } = input;
  const hold = (reason: string) => ({ kind: 'hold' as const, reason });
  const blocked = project.changeBlockedReason ?? install.changeBlockedReason;

  if (blocked !== undefined) {
    return hold(blocked);
  }

  if (!listing) {
    return hold('It has not been looked up yet, so where pub would move it is not known.');
  }

  const installed = options.installedSdks?.(project);
  const newest = (constraint: string | undefined): string | undefined =>
    newestAllowed(constraint, {
      environment: project.environment,
      floor: target,
      releases: listing.versions,
      ...(installed ? { installed } : {}),
      ...(options.includePrerelease === undefined
        ? {}
        : { includePrerelease: options.includePrerelease }),
    });
  const allowed = constraintAllows(install.constraint, target);

  if (allowed === undefined) {
    return hold(`${target} could not be compared with ${install.constraint ?? 'its constraint'}.`);
  }

  if (allowed) {
    if (project.lockStale !== undefined) {
      return hold(project.lockStale);
    }

    const lands = newest(install.constraint);

    return lands === target
      ? { kind: 'move', version: target, via: 'upgrade' }
      : hold(
          lands === undefined
            ? `${target} is not one pub would choose here (retracted, a pre-release or needing a newer SDK).`
            : `pub upgrade would move it to ${lands}, the newest ${install.constraint ?? 'any'} allows, not ${target}: change the constraint in pubspec.yaml to stop there.`,
        );
  }

  const lands = newest(`^${target}`);

  return lands === target
    ? { kind: 'move', version: target, via: 'add' }
    : hold(
        lands === undefined
          ? `${target} is not one pub would choose here (retracted, a pre-release or needing a newer SDK).`
          : `Raising its constraint to ^${target} would take ${lands}, the newest it allows, not ${target}.`,
      );
}
