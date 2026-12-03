import type { Consolidation, PackageInstall } from '../shared/model';
import { isValidConstraint } from '../shared/names';
import {
  aboveRange,
  compareLowerBounds,
  compareUpperBounds,
  lowerBound,
  parseConstraint,
  sameRange,
  upperBound,
} from './constraints';
import type { VersionRange } from './constraints';
import { parseVersion } from './versions';

/**
 * What aligning one package's declared constraint across projects comes to, from the host's own view
 * of its installs; see the design's account of consolidation. Nothing when there is nothing to
 * align, and a reason when the package is left out.
 */
export function assessConsolidation(
  installs: readonly PackageInstall[],
): Consolidation | undefined {
  if (installs.length < 2) {
    return undefined;
  }

  const unreadable = unreadableDeclarations(installs);

  if (unreadable) {
    return { kind: 'unavailable', reason: unreadable };
  }

  const entries = installs.map((install) => ({
    install,
    range: parseConstraint(install.constraint) as VersionRange,
  }));
  const first = entries[0];

  if (!first || entries.every((entry) => sameRange(entry.range, first.range))) {
    return undefined;
  }

  // Strictly better replaces, so on a full tie the first project's own spelling is the target.
  const target = entries.reduce((best, entry) =>
    outranks(entry.range, best.range) ? entry : best,
  );

  return { constraint: target.install.constraint, kind: 'needed' };
}

/**
 * The installs, each marked with what consolidating would do to it: moved to the target, or held
 * when its lock is already above what the target allows. An install already on the target's range
 * is left unmarked.
 */
export function annotateInstalls(
  installs: readonly PackageInstall[],
  consolidation: Consolidation | undefined,
): PackageInstall[] {
  const target =
    consolidation?.kind === 'needed' ? parseConstraint(consolidation.constraint) : undefined;

  if (consolidation?.kind !== 'needed' || !target) {
    return [...installs];
  }

  return installs.map((install) => {
    const range = parseConstraint(install.constraint);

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
              reason: `It is locked at ${install.baseline ?? ''}, which ${consolidation.constraint} does not allow, so consolidating would downgrade it.`,
            }
          : { constraint: consolidation.constraint, kind: 'move' },
    };
  });
}

/** The highest floor wins, and the widest ceiling when floors tie. */
function outranks(candidate: VersionRange, best: VersionRange): boolean {
  const floors = compareLowerBounds(lowerBound(candidate), lowerBound(best));

  return floors !== 0
    ? floors > 0
    : compareUpperBounds(upperBound(candidate), upperBound(best)) > 0;
}

function unreadableDeclarations(installs: readonly PackageInstall[]): string | undefined {
  const parts: string[] = [];
  const local = installs.filter((install) => install.local);
  const odd = installs.filter((install) => !install.local && !isComparable(install.constraint));

  if (local.length > 0) {
    parts.push(
      `It is a local path package in ${local.map((install) => install.projectName).join(', ')}.`,
    );
  }

  if (odd.length > 0) {
    parts.push(
      `${odd.map((install) => `${install.constraint || '(empty)'} in ${install.projectName}`).join(', ')} cannot be compared or written, because only exact, caret, tilde and wildcard constraints can.`,
    );
  }

  return parts.length > 0 ? parts.join(' ') : undefined;
}

function isComparable(constraint: string): boolean {
  const range = parseConstraint(constraint);

  return isValidConstraint(constraint) && range !== undefined && range.length > 0;
}
