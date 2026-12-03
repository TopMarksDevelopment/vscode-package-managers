import type { Consolidation, PackageInstall, ProjectSummary } from '../shared/model';
import { requirementAllows } from './updates';
import { compareVersions, parseVersion } from './versions';

/**
 * A declaration takes part when it comes from an index and a version is known for it: the version a
 * lock records, or the one a requirements file pins. A local package has no release to align to.
 */
const considered = (install: PackageInstall): install is PackageInstall & { baseline: string } =>
  install.source === 'index' && install.baseline !== undefined;

/**
 * What aligning one package across the projects that declare it comes to. Projects are compared by
 * the version each has (the lock's, which is what is installed from), not by the text of their
 * requirements, and the target is the highest of them: nothing is asked of an index, so nothing
 * newer than what a project already has is ever chosen. Nothing when there is nothing to align, and
 * a reason when a version cannot be ordered.
 */
export function assessConsolidation(
  installs: readonly PackageInstall[],
): Consolidation | undefined {
  const known = installs.filter(considered);

  if (new Set(known.map((install) => install.baseline)).size < 2) {
    return undefined;
  }

  const odd = known.filter((install) => !parseVersion(install.baseline));

  if (odd.length > 0) {
    return {
      kind: 'unavailable',
      reason: `Its version in ${[...new Set(odd.map((install) => install.projectName))].join(', ')} is not one that can be ordered.`,
    };
  }

  const target = known.reduce((best, install) =>
    compareVersions(install.baseline, best.baseline) > 0 ? install : best,
  );

  return { kind: 'needed', version: target.baseline };
}

/**
 * The installs, each marked with what consolidating would do to it: moved to the target, or held
 * with the reason. A pin becomes a pin of the target; a range is kept, so it is held when it does
 * not allow the target, and in a Poetry project when the target is not the one version Poetry's
 * `update` would move to. An install already on the target is left unmarked.
 */
export function annotateInstalls(
  installs: readonly PackageInstall[],
  consolidation: Consolidation | undefined,
  projects: readonly ProjectSummary[],
): PackageInstall[] {
  if (consolidation?.kind !== 'needed') {
    return [...installs];
  }

  const { version } = consolidation;
  const yanked = installs.some((install) => install.baseline === version && install.yanked);

  return installs.map((install) => {
    if (!considered(install) || install.baseline === version) {
      return install;
    }

    const project = projects.find((candidate) => candidate.uri === install.projectUri);
    const reason = yanked
      ? `${version} is yanked: the index has withdrawn it, so nothing is moved to it.`
      : (project?.changeBlockedReason ?? holdReason(install, version, project?.tool));

    return {
      ...install,
      consolidation: reason === undefined ? { kind: 'move', version } : { kind: 'hold', reason },
    };
  });
}

function holdReason(
  install: PackageInstall,
  version: string,
  tool: ProjectSummary['tool'],
): string | undefined {
  if (install.pinned) {
    return install.requirementBlockedReason;
  }

  const allowed = requirementAllows(
    install.requirement === undefined
      ? undefined
      : { syntax: install.syntax, text: install.requirement },
    version,
  );

  if (allowed !== true) {
    return allowed === undefined
      ? `${version} could not be compared with ${install.requirement ?? 'the requirement'}.`
      : `${install.projectName} requires ${install.requirement ?? ''}, which does not allow ${version}, and a range is never rewritten from here.`;
  }

  if (tool === 'poetry') {
    const reachable =
      install.updateRoute === 'lock' ? install.updateVersion : install.lockUpdateVersion;

    if (reachable !== version) {
      return `Poetry cannot be told which version to lock: its update moves to the highest ${install.requirement ?? 'the requirement'} allows, not to ${version}.`;
    }
  }

  return undefined;
}
