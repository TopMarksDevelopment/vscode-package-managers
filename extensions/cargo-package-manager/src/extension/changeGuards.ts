import type { DependencyReference, LockStatus } from '../shared/model';
import { isValidCrateName, isValidTarget } from '../shared/names';

/**
 * Why nothing in a project can be changed, or undefined. Every Cargo command that resolves
 * (`add`, `remove` and `update`) writes `Cargo.lock` when there is none, seen with Cargo 1.97.0, and a
 * library often does not keep one, so a project without one is refused rather than given a file it
 * may not want. A lock this view cannot read could not be checked after the change.
 */
export function projectBlockReason(project: {
  readonly lock: LockStatus;
  readonly virtual: boolean;
}): string | undefined {
  if (project.virtual) {
    return 'A virtual workspace root has no package to change: use one of its members.';
  }

  switch (project.lock.kind) {
    case 'none':
      return 'No Cargo.lock: every Cargo command would create one, which may be a file this project does not keep, so nothing is changed here. Create one with Create Cargo.lock (or run cargo generate-lockfile in the project) if you want changes made through this view.';
    case 'unread':
      return `${project.lock.relativePath} could not be read (${project.lock.reason}), so the result of a change could not be checked.`;
    default:
      return undefined;
  }
}

/**
 * Why a change that writes a requirement (Install over a declaration, Update past the requirement)
 * is refused, or undefined. These are all cases where `cargo add` would change more than the version
 * or something other than this project's own line: see the design's "Commands".
 */
export function requirementBlockReason(reference: DependencyReference): string | undefined {
  if (reference.kind === 'workspace' || reference.inherited) {
    return workspaceRequirementBlockReason(reference);
  }

  if (reference.source !== 'registry') {
    return 'From a path or git source, so there is no release to choose.';
  }

  if (reference.skippedReason !== undefined) {
    return reference.skippedReason;
  }

  if (reference.registry !== undefined && reference.registry !== 'crates-io') {
    return `From the registry \`${reference.registry}\`: \`cargo add\` would resolve it from the default registry, so change it in Cargo.toml.`;
  }

  // The table and the key are passed to Cargo as `--target=` and `--rename=`, which change only the
  // line asked for (seen with Cargo 1.97.0), so only text that cannot be more than that is passed.
  if (reference.target !== undefined && !isValidTarget(reference.target)) {
    return `Declared under a [target.…] table whose name this view does not pass to Cargo: change it in Cargo.toml.`;
  }

  if (reference.key !== reference.name && !isValidCrateName(reference.key)) {
    return `Renamed here to a key this view does not pass to Cargo: change it in Cargo.toml.`;
  }

  if (reference.optional && !reference.featureNamed) {
    return `An optional dependency that no feature names as "dep:${reference.key}": \`cargo add\` would also add a feature for it to Cargo.toml, so change it there.`;
  }

  return undefined;
}

/**
 * Why the requirement in `[workspace.dependencies]` that a declaration is (or inherits) cannot be
 * changed, or undefined. No Cargo command changes that table (`cargo add` in a member would replace
 * the inheritance), so it is the manager's own editor that changes the one `version` string there,
 * for every member that inherits it, and `cargo update --workspace` that moves the lock. An inherited
 * reference carries the root's source, registry and requirement, so this reads the root's entry.
 */
export function workspaceRequirementBlockReason(
  reference: DependencyReference,
): string | undefined {
  if (reference.source !== 'registry') {
    return 'Declared in [workspace.dependencies] from a path or git source, so there is no release to choose.';
  }

  if (reference.skippedReason !== undefined) {
    return reference.skippedReason;
  }

  if (reference.requirement === undefined) {
    return 'Declared in [workspace.dependencies] without a version requirement to change: edit it there.';
  }

  return undefined;
}

/** Why a dependency cannot be removed, or undefined. Removing an inherited one is allowed. */
export function removeBlockReason(reference: DependencyReference): string | undefined {
  if (reference.kind === 'workspace') {
    return 'Declared in [workspace.dependencies]: remove it there. Cargo removes that entry itself when the last member stops using it.';
  }

  if (reference.target !== undefined && !isValidTarget(reference.target)) {
    return 'Declared under a [target.…] table whose name this view does not pass to Cargo: remove it in Cargo.toml.';
  }

  if (!isValidCrateName(reference.key)) {
    return 'Its key is not one this view passes to Cargo: remove it in Cargo.toml.';
  }

  return undefined;
}
