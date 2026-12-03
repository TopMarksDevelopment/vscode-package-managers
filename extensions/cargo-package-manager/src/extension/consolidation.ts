import type { Consolidation, PackageInstall } from '../shared/model';
import { isValidRequirement } from '../shared/names';
import { aboveRange, compareUpperBounds, rangeOf, sameRange } from './requirementRange';
import type { VersionRange } from './requirementRange';
import { compareParsed, parseVersion } from './versions';

/** The entries of a root's `[workspace.dependencies]` are carried by the members that inherit them. */
const considered = (install: PackageInstall): boolean => install.kind !== 'workspace';

/**
 * What aligning one crate's declared requirement across projects comes to, from the host's own view
 * of its installs. Nothing when there is nothing to align, and a reason when the crate is left out:
 * a requirement that is not one of the plain forms `cargo add` writes back verbatim, or a source that
 * has no release to compare.
 */
export function assessConsolidation(
  installs: readonly PackageInstall[],
): Consolidation | undefined {
  const declared = installs.filter(considered);

  if (declared.length < 2) {
    return undefined;
  }

  const registries = new Set(declared.map((install) => install.registry ?? 'crates-io'));

  if (registries.size > 1) {
    return {
      kind: 'unavailable',
      reason: 'It is declared from different registries, so these are not the same crate.',
    };
  }

  const unreadable = unreadableDeclarations(declared);

  if (unreadable) {
    return { kind: 'unavailable', reason: unreadable };
  }

  const entries = declared.map((install) => ({
    install,
    range: rangeOf(install.requirement ?? '') as VersionRange,
  }));
  const first = entries[0];

  if (!first || entries.every((entry) => sameRange(entry.range, first.range))) {
    return undefined;
  }

  // Strictly better replaces, so on a full tie the first project's own spelling is the target.
  const target = entries.reduce((best, entry) =>
    outranks(entry.range, best.range) ? entry : best,
  );

  return { kind: 'needed', requirement: target.install.requirement ?? '' };
}

/**
 * The installs, each marked with what consolidating would do to it: moved to the target, or held
 * when its lock is already above what the target allows. An install already on the target's range
 * is left unmarked, and so is the workspace's own table.
 */
export function annotateInstalls(
  installs: readonly PackageInstall[],
  consolidation: Consolidation | undefined,
): PackageInstall[] {
  const target = consolidation?.kind === 'needed' ? rangeOf(consolidation.requirement) : undefined;

  if (consolidation?.kind !== 'needed' || !target) {
    return [...installs];
  }

  return installs.map((install) => {
    const range = considered(install) ? rangeOf(install.requirement ?? '') : undefined;

    if (!range || sameRange(range, target)) {
      return install;
    }

    const lock = install.baseline ? parseVersion(install.baseline) : undefined;

    return {
      ...install,
      consolidation:
        lock && aboveRange(lock, target)
          ? {
              kind: 'hold',
              reason: `It is locked at ${install.baseline ?? ''}, which ${consolidation.requirement} does not allow, so consolidating would downgrade it.`,
            }
          : { kind: 'move', requirement: consolidation.requirement },
    };
  });
}

/** The higher floor wins, and the wider ceiling when floors tie. */
function outranks(candidate: VersionRange, best: VersionRange): boolean {
  const floors = compareParsed(candidate.lower, best.lower);

  return floors !== 0 ? floors > 0 : compareUpperBounds(candidate.upper, best.upper) > 0;
}

function unreadableDeclarations(installs: readonly PackageInstall[]): string | undefined {
  const parts: string[] = [];
  const local = installs.filter((install) => install.source !== 'registry');
  const odd = installs.filter(
    (install) => install.source === 'registry' && !isComparable(install.requirement),
  );

  if (local.length > 0) {
    parts.push(
      `It is a path or git dependency in ${local.map((install) => install.projectName).join(', ')}.`,
    );
  }

  if (odd.length > 0) {
    parts.push(
      `${odd.map((install) => `${install.requirement || '(empty)'} in ${install.projectName}`).join(', ')} cannot be compared or written, because only plain, caret, tilde and exact requirements can.`,
    );
  }

  return parts.length > 0 ? parts.join(' ') : undefined;
}

function isComparable(requirement: string | undefined): boolean {
  return (
    requirement !== undefined &&
    isValidRequirement(requirement) &&
    rangeOf(requirement) !== undefined
  );
}
