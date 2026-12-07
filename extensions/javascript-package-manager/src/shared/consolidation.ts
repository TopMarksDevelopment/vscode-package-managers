import type { PackageInstall } from './model';

/*
 * One rule for which installs Consolidate moves, read by the host's plan and the webview's list, so
 * the list never offers a Consolidate that the plan would turn into nothing.
 */

/** Whether an install declares a version other than the one the package is consolidated on. */
export function isOffTarget(install: PackageInstall, target: string | undefined): boolean {
  return target !== undefined && install.declaredVersion !== target;
}

/**
 * Whether Consolidate moves an install: off the target, not a peer, and nothing blocks the edit or
 * the target (for `@types/vscode`, a target past the project's `engines.vscode`).
 */
export function canConsolidate(install: PackageInstall, target: string | undefined): boolean {
  return (
    isOffTarget(install, target) &&
    install.kind !== 'peer' &&
    !install.updateBlockedReason &&
    !install.consolidateBlockedReason
  );
}

/**
 * Why none of these installs can be moved to the target when some are off it, or undefined when one
 * can. The reason is the first blocked install's own, so the row says it in the package's words.
 */
export function consolidationBlock(
  installs: readonly PackageInstall[],
  target: string | undefined,
): string | undefined {
  if (installs.some((install) => canConsolidate(install, target))) {
    return undefined;
  }

  const blocked = installs.find((install) => isOffTarget(install, target));
  return blocked
    ? (blocked.updateBlockedReason ??
        blocked.consolidateBlockedReason ??
        'Peer dependencies are edited in package.json.')
    : undefined;
}
