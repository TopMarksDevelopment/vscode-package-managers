import { button, el } from './dom';

export type PackageListKind = 'consolidate' | 'installed' | 'updates' | 'vulnerable';

/** The parts of one install that choosing and labelling a list's rows depends on. */
export interface ListedInstall {
  readonly projectName: string;
  readonly updateVersion?: string | undefined;
  readonly vulnerabilities: readonly unknown[];
}

export function listLabel(kind: PackageListKind): string {
  return kind === 'installed'
    ? 'Installed packages'
    : kind === 'updates'
      ? 'Packages with updates'
      : kind === 'vulnerable'
        ? 'Packages with known vulnerabilities'
        : 'Packages to consolidate';
}

/** The list element every tab uses; rows are phrased by the manager and rendered by `packageRow`. */
export function renderRowList(label: string, rows: readonly HTMLElement[]): HTMLElement {
  return el('ul', { attributes: { 'aria-label': label }, className: 'package-list' }, ...rows);
}

/**
 * The installs a row speaks for, within the chosen projects. The vulnerable list names the affected
 * versions and projects, not every install of the package.
 */
export function listedInstalls<Install extends ListedInstall>(
  installs: readonly Install[],
  kind: PackageListKind,
  inScope: (install: Install) => boolean,
): { readonly installs: Install[]; readonly updateVersion: string | undefined } {
  const listed = installs.filter(
    (install) => inScope(install) && (kind !== 'vulnerable' || install.vulnerabilities.length > 0),
  );

  return {
    installs: listed,
    updateVersion: listed.find((install) => install.updateVersion)?.updateVersion,
  };
}

export function uniqueProjectNames(installs: readonly ListedInstall[]): string[] {
  return [...new Set(installs.map((install) => install.projectName))];
}

/**
 * The Update button on the updates list, and on the vulnerable list when an update would move the
 * package off the affected version. Whether every install is blocked is the manager's rule. A
 * manager that cannot change anything yet passes a `readOnlyReason`, which becomes the tooltip of
 * the disabled button, so it always says why.
 */
export function renderUpdateAction(
  kind: PackageListKind,
  update: {
    readonly allBlocked: boolean;
    readonly id: string;
    readonly onUpdate: () => void;
    readonly readOnlyReason?: string | undefined;
    readonly version: string | undefined;
    readonly writable: boolean;
  },
): HTMLElement | undefined {
  if (kind !== 'updates' && !(kind === 'vulnerable' && update.version)) {
    return undefined;
  }

  const disabled = !update.writable || update.allBlocked;

  return button('Update', update.onUpdate, {
    className: 'row-action',
    disabled,
    key: `update:${update.id}`,
    // A disabled button's title is only the reason, and the manager shows that on screen as well.
    // Without one it has no title: "Update a to 1.0" would say what the button cannot do.
    title: disabled
      ? update.readOnlyReason
      : `Update ${update.id} to ${update.version ?? 'the latest version'}`,
  });
}
