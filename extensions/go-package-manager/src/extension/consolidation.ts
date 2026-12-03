import type { Consolidation, PackageInstall } from '../shared/model';
import { compareVersions, parseVersion } from './versions';

/** A project that replaces the module builds something else, so its version takes no part. */
const considered = (install: PackageInstall): boolean => install.replaced === undefined;

/**
 * What aligning one module's requirement across projects comes to, from the host's own view of its
 * installs. A requirement is an exact version, so the target is simply the highest recorded one.
 * Nothing when there is nothing to align, and a reason when the module is left out: a pseudo-version
 * is a commit, which cannot be ordered against a release.
 */
export function assessConsolidation(
  installs: readonly PackageInstall[],
): Consolidation | undefined {
  const declared = installs.filter(considered);

  if (declared.length < 2 || new Set(declared.map((install) => install.baseline)).size < 2) {
    return undefined;
  }

  const odd = declared.filter((install) => install.pseudo || !parseVersion(install.baseline));

  if (odd.length > 0) {
    return {
      kind: 'unavailable',
      reason: `It is required as a pseudo-version, a commit, in ${[...new Set(odd.map((install) => install.projectName))].join(', ')}, which cannot be ordered against a release.`,
    };
  }

  const target = declared.reduce((best, install) =>
    compareVersions(install.baseline, best.baseline) > 0 ? install : best,
  );

  return { kind: 'needed', version: target.baseline };
}

/**
 * The installs, each marked with what consolidating would do to it: moved to the target, or held
 * when the project excludes the target or the target is a retracted version. An install already on
 * the target is left unmarked, and so is one the project replaces.
 */
export function annotateInstalls(
  installs: readonly PackageInstall[],
  consolidation: Consolidation | undefined,
): PackageInstall[] {
  if (consolidation?.kind !== 'needed') {
    return [...installs];
  }

  const { version } = consolidation;
  const retracted = installs.some((install) => install.baseline === version && install.retracted);

  return installs.map((install) => {
    if (!considered(install) || install.baseline === version) {
      return install;
    }

    if (install.excluded?.includes(version)) {
      return {
        ...install,
        consolidation: {
          kind: 'hold',
          reason: `${install.projectName} excludes ${version}, so Go would refuse it.`,
        },
      };
    }

    if (retracted) {
      return {
        ...install,
        consolidation: {
          kind: 'hold',
          reason: `${version} is a retracted version, which the module's author asks nobody to use.`,
        },
      };
    }

    return { ...install, consolidation: { kind: 'move', version } };
  });
}
