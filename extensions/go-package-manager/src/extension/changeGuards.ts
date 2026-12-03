import type { DependencyReference, LockStatus } from '../shared/model';

/** What the guards read of a project: not the whole summary, so a test can say only this. */
export interface GuardedProject {
  readonly indirectCount: number;
  readonly lock: LockStatus;
  readonly packages: readonly unknown[];
  readonly vendored: boolean;
}

const hasRequirements = (project: GuardedProject): boolean =>
  project.packages.length > 0 || project.indirectCount > 0;

const VENDORED =
  'It has a vendor/modules.txt, so Go builds from the vendor folder, and a change to go.mod would leave the folder inconsistent with it (Go refuses to build: "inconsistent vendoring", seen). Run go mod vendor yourself after changing go.mod.';

const REPLACED =
  'A replace directive in go.mod decides what is built, so a change to this requirement would build the same code. Edit the replace line instead.';

/**
 * Why a requirement cannot be added or raised in a project, or undefined. `go get` resolves, so it
 * writes the hashes of whatever the proxy answers at that moment: in a project that has requirements
 * and no `go.sum` that would be the user's click vouching for them, so it is refused and Create
 * go.sum is offered. A project with no requirements needs none: its first Install creates the file.
 * A `go.sum` this view cannot read could not be checked after the change.
 */
export function projectBlockReason(project: GuardedProject): string | undefined {
  if (project.vendored) {
    return VENDORED;
  }

  switch (project.lock.kind) {
    case 'none':
      return hasRequirements(project)
        ? 'No go.sum: the first go get would write the hashes of whatever the proxy answers at that moment, as your click, with nobody having reviewed them, so nothing is changed here. Create go.sum (or run go mod download all in the project) to record them first.'
        : undefined;
    case 'unread':
      return `${project.lock.relativePath} could not be read (${project.lock.reason}), so the result of a change could not be checked.`;
    default:
      return undefined;
  }
}

/** Whether Create go.sum is offered: it is the way out of the first reason above, and only that one. */
export function canCreateLock(project: GuardedProject): boolean {
  return project.lock.kind === 'none' && hasRequirements(project) && !project.vendored;
}

/** Why one requirement cannot be changed by Install or Update, or undefined. */
export function installBlockReason(
  project: GuardedProject,
  reference: DependencyReference | undefined,
): string | undefined {
  return projectBlockReason(project) ?? (reference?.replaced ? REPLACED : undefined);
}

/**
 * Why a requirement cannot be removed, or undefined. Removing is `go mod edit -droprequire`, which
 * edits go.mod and nothing else and needs no network (seen), so a missing go.sum does not stop it.
 */
export function removeBlockReason(
  project: GuardedProject,
  reference: DependencyReference | undefined,
): string | undefined {
  if (project.vendored) {
    return VENDORED;
  }

  return reference?.replaced ? REPLACED : undefined;
}
