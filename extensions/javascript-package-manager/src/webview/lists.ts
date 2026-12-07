import { button } from '../../../../src/family/webview/dom';
import type { PackageListKind } from '../../../../src/family/webview/packageList';
import {
  listedInstalls,
  listLabel,
  renderRowList,
  renderUpdateAction,
  uniqueProjectNames,
} from '../../../../src/family/webview/packageList';
import type { PackageRow } from '../../../../src/family/webview/packageRow';
import { renderPackageRow } from '../../../../src/family/webview/packageRow';
import { allHeld } from '../../../../src/family/webview/selection';
import type {
  InstalledPackage,
  PackageInstall,
  SearchResultItem,
  VulnerabilitySeverity,
} from '../shared/model';
import { consolidationBlock } from '../shared/consolidation';

export interface ListActions {
  readonly consolidatePackages: (ids: string[]) => void;
  readonly openPackage: (id: string, kind: PackageListKind | 'browse') => void;
  readonly updatePackages: (ids: string[]) => void;
}

const PLACEHOLDER = 'JS';

/** Rows for the installed, updates, vulnerable and consolidate lists, scoped to the chosen projects. */
export function renderPackageList(
  packages: readonly InstalledPackage[],
  kind: PackageListKind,
  scope: (install: PackageInstall) => boolean,
  actions: ListActions,
  writable: boolean,
  /** The row's tick box on Updates, when the package can be chosen. */
  choice?: (entry: InstalledPackage) => HTMLElement | undefined,
): HTMLElement {
  return renderRowList(
    listLabel(kind),
    packages.map((installedPackage) => {
      const { installs, updateVersion } = listedInstalls(installedPackage.installs, kind, scope);
      const target = kind === 'consolidate' ? installedPackage.consolidationVersion : updateVersion;
      // The row is listed because one of these is off the target; if none can be moved, it says why.
      const blocked = kind === 'consolidate' ? consolidationBlock(installs, target) : undefined;
      const action =
        renderUpdateAction(kind, {
          allBlocked: installs.every((install) => install.updateBlockedReason),
          id: installedPackage.id,
          onUpdate: () => actions.updatePackages([installedPackage.id]),
          version: updateVersion,
          writable,
        }) ??
        (kind === 'consolidate'
          ? button('Consolidate', () => actions.consolidatePackages([installedPackage.id]), {
              className: 'row-action',
              disabled: !writable || blocked !== undefined,
              key: `consolidate-package:${installedPackage.id}`,
              // Only while it can be used: a disabled button's reason is the row's note.
              title:
                writable && blocked === undefined
                  ? `Use ${target ?? 'one version'} of ${installedPackage.id} in the chosen projects`
                  : undefined,
            })
          : undefined);

      const held = allHeld(installs);
      // A held row says why its Update is disabled, as text: the hold's own reason.
      const heldNote = held
        ? installs.find((install) => install.held)?.updateBlockedReason
        : undefined;
      const row = installedRow(installedPackage, installs, kind, target);

      return renderPackageRow(
        // Why Consolidate cannot move it, else why it is held, else the row's own note (an
        // @types/vscode cap).
        { ...row, held, note: blocked ?? heldNote ?? row.note },
        () => actions.openPackage(installedPackage.id, kind),
        action,
        choice?.(installedPackage),
      );
    }),
  );
}

/** Search results share the installed rows' layout, adding where each result is installed. */
export function renderSearchResults(
  results: readonly SearchResultItem[],
  actions: ListActions,
): HTMLElement {
  return renderRowList(
    'Search results',
    results.map((result) =>
      renderPackageRow(
        {
          description: result.description,
          id: result.id,
          key: `browse:${result.id}`,
          placeholder: PLACEHOLDER,
          projects: result.installedProjects,
          publisher: result.publisher
            ? { name: result.publisher, title: 'Publisher on the npm registry', verified: false }
            : undefined,
          target: result.updateVersion,
          versions: result.installedRanges.length > 0 ? result.installedRanges : [result.version],
          ...(result.deprecated ? { deprecation: `Deprecated: ${result.deprecated}` } : {}),
        },
        () => actions.openPackage(result.id, 'browse'),
      ),
    ),
  );
}

function installedRow(
  installedPackage: InstalledPackage,
  installs: readonly PackageInstall[],
  kind: PackageListKind,
  target: string | undefined,
): PackageRow {
  const lookupFailed =
    installedPackage.lookup === 'failed' || installedPackage.lookup === 'notFound';
  const vulnerabilities = installs.flatMap((install) => install.vulnerabilities);
  const advisories = new Set(
    vulnerabilities.map((entry) => entry.advisoryUrl ?? entry.title ?? ''),
  );
  const ranges = [...new Set(installs.map((install) => install.range))];

  // Why a newer version is not offered (it needs a later VS Code than engines.vscode allows).
  const capNote = installs.find((install) => install.updateCapNote)?.updateCapNote;

  return {
    ...(capNote ? { note: capNote } : {}),
    description: lookupFailed
      ? (installedPackage.lookupMessage ?? 'Registry information is unavailable.')
      : installedPackage.description,
    id: installedPackage.id,
    key: `${kind}:${installedPackage.id}`,
    placeholder: PLACEHOLDER,
    projects: uniqueProjectNames(installs),
    target,
    uncheckedReason: installedPackage.vulnerabilityCheckGap,
    versions: ranges,
    ...(installedPackage.deprecated
      ? { deprecation: `Deprecated: ${installedPackage.deprecated}` }
      : {}),
    ...(vulnerabilities.length > 0
      ? {
          highestSeverity: installedPackage.highestSeverity as VulnerabilitySeverity,
          vulnerabilityCount: advisories.size,
        }
      : {}),
  };
}
