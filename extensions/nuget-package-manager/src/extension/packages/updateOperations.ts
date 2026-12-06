import type { InstalledPackage } from '../../shared/model';
import type { PackageOperation } from './packageOperations';

/**
 * The installs that updating the named packages changes, in the chosen projects only, one operation
 * per package and version. The webview's project picker narrows what it lists, so an update names
 * the projects it was shown, and an install in any other project is left as it is. A project outside
 * the choice can still change through a shared version file; the plan reports that before writing.
 */
export function planUpdateOperations(request: {
  readonly ids: readonly string[];
  readonly packages: readonly InstalledPackage[];
  readonly projectLocations: readonly string[];
}): PackageOperation[] {
  const wanted = new Set(request.ids.map((id) => id.toLowerCase()));
  const chosen = new Set(request.projectLocations);

  return request.packages
    .filter((installedPackage) => wanted.has(installedPackage.id.toLowerCase()))
    .flatMap((installedPackage) => {
      const byVersion = new Map<string, string[]>();

      for (const install of installedPackage.installs) {
        if (
          chosen.has(install.projectUri) &&
          install.updateVersion &&
          !install.reference.updateBlockedReason
        ) {
          byVersion.set(install.updateVersion, [
            ...(byVersion.get(install.updateVersion) ?? []),
            install.projectUri,
          ]);
        }
      }

      return [...byVersion].map(([version, projectLocations]): PackageOperation => ({
        id: installedPackage.id,
        kind: 'install',
        projectLocations: [...new Set(projectLocations)],
        version,
      }));
    });
}

/**
 * Whether an update asks before writing. Today: only when it is more than one operation (several
 * packages, or one package moving to different versions); a single operation is written at once,
 * even across several projects. A change through a shared version file always asks, whatever this
 * says, since it reaches projects outside the choice.
 */
export function updateNeedsConfirmation(operations: readonly PackageOperation[]): boolean {
  return operations.length > 1;
}

/**
 * What the user is told when a Consolidate or Updates install leaves held projects out while it
 * changes the rest: each project left, by name, so a project the user ticked again is not dropped
 * silently. None when nothing was left out.
 */
export function heldLeftNote(id: string, left: readonly string[]): string | undefined {
  if (left.length === 0) {
    return undefined;
  }

  return left.length === 1
    ? `${id} is held in ${left[0] ?? ''}, so that project is left as it is.`
    : `${id} is held in ${left.join(', ')}, so those projects are left as they are.`;
}
