import { isRange } from '../shared/coordinates';
import type { Consolidation, InstalledPackage, PackageInstall } from '../shared/model';
import { compareVersions, flavourOf } from './versions';

/**
 * One row per `groupId:artifactId` across every project, with an install for each declaration:
 * the same artifact with another type or classifier, or in a profile, is another install of the
 * same row, since it is the same library.
 */
export function groupInstalls(
  installs: readonly (PackageInstall & { readonly artifactId: string; readonly groupId: string })[],
): InstalledPackage[] {
  const grouped = new Map<
    string,
    { artifactId: string; groupId: string; installs: PackageInstall[] }
  >();

  for (const { artifactId, groupId, ...install } of installs) {
    const id = `${groupId}:${artifactId}`;
    const entry = grouped.get(id) ?? { artifactId, groupId, installs: [] };
    entry.installs.push(install);
    grouped.set(id, entry);
  }

  return [...grouped]
    .map(([id, entry]) => {
      const consolidation = consolidationOf(entry.installs);

      return {
        ...entry,
        id,
        lookup: 'notAsked' as const,
        ...(consolidation ? { consolidation } : {}),
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * The version Consolidate moves an artifact's declarations to: the highest in use, when more than
 * one version is. `1.0` and `1.0.0` are one version, so they need nothing.
 */
export function consolidationOf(installs: readonly PackageInstall[]): Consolidation | undefined {
  const versions = installs.flatMap((install) =>
    install.version === undefined || isRange(install.version) ? [] : [install.version],
  );
  const sorted = [...new Set(versions)].sort((left, right) => compareVersions(right, left));
  const highest = sorted[0];

  if (highest === undefined || sorted.every((version) => compareVersions(version, highest) === 0)) {
    return undefined;
  }

  const flavours = new Set(sorted.map(flavourOf));

  if (flavours.size > 1) {
    return {
      kind: 'unavailable',
      reason: `Its versions are different builds (${sorted.join(', ')}), so they are not made one.`,
    };
  }

  return { kind: 'needed', version: highest };
}
