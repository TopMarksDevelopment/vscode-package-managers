import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';
import type { PackageListKind } from '../../../../src/family/webview/packageList';
import { button } from '../../../../src/family/webview/dom';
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
import type { InstalledPackage, PackageInstall, SearchResultItem } from '../shared/model';
import { distinctVulnerabilities, highestSeverity } from '../../../../src/family/severity';
import { distinct, issueText, uncheckedText } from './checks';

export interface ListActions {
  /** One package's Consolidate, in the projects the host marked, held ones included so each is named. */
  readonly consolidatePackages: (ids: string[], projectUris: string[]) => void;
  readonly openPackage: (id: string, kind: PackageListKind | 'browse') => void;
  /** One package's Update, which may change its constraint, in the projects it would move in. */
  readonly updatePackages: (ids: string[], projectUris: string[]) => void;
}

const PLACEHOLDER = 'C';

/** What a row shows for one install: the locked version, or the constraint when nothing is locked. */
export function shownVersion(install: PackageInstall): string {
  return install.locked ?? install.constraint;
}

/**
 * Rows for the installed, vulnerable and updates lists, scoped to the chosen projects. A row's
 * Update is disabled, with the reason as its tooltip, while changes are unavailable, and for a
 * package that cannot be changed in any of the projects it would move in.
 */
export function renderPackageList(
  packages: readonly InstalledPackage[],
  kind: PackageListKind,
  scope: (install: PackageInstall) => boolean,
  actions: ListActions,
  change: ChangeState,
  /** The row's tick box on Updates, when the package can be chosen. */
  choice?: (entry: InstalledPackage) => HTMLElement | undefined,
): HTMLElement {
  return renderRowList(
    listLabel(kind),
    packages.map((installedPackage) => {
      const { installs, updateVersion } = listedInstalls(installedPackage.installs, kind, scope);
      const updating = installs.filter((install) => install.updateVersion);
      const allBlocked =
        updating.length > 0 && updating.every((install) => install.changeBlockedReason);
      const target = kind === 'consolidate' ? consolidationTarget(installedPackage) : updateVersion;

      return renderPackageRow(
        { ...installedRow(installedPackage, installs, kind, target), held: allHeld(installs) },
        () => actions.openPackage(installedPackage.id, kind),
        kind === 'consolidate'
          ? consolidateAction(installedPackage.id, installs, target, actions, change)
          : renderUpdateAction(kind, {
              allBlocked,
              id: installedPackage.id,
              onUpdate: () =>
                actions.updatePackages(
                  [installedPackage.id],
                  distinct(updating.map((install) => install.projectUri)),
                ),
              readOnlyReason:
                titleReason(change) ?? (allBlocked ? updating[0]?.changeBlockedReason : undefined),
              version: updateVersion,
              writable: change.writable,
            }),
        choice?.(installedPackage),
      );
    }),
  );
}

/** The constraint every project would move to; absent for a package that is left out. */
function consolidationTarget(entry: InstalledPackage): string | undefined {
  return entry.consolidation?.kind === 'needed' ? entry.consolidation.constraint : undefined;
}

/** The installs Consolidate acts on: those the host marked, whether they would move or are held. */
export function consolidating(installs: readonly PackageInstall[]): PackageInstall[] {
  return installs.filter((install) => install.consolidation);
}

/** The reason one install cannot be consolidated, when it cannot. */
export function consolidationBlock(install: PackageInstall): string | undefined {
  return (
    install.changeBlockedReason ??
    (install.consolidation?.kind === 'hold' ? install.consolidation.reason : undefined)
  );
}

function consolidateAction(
  id: string,
  installs: readonly PackageInstall[],
  target: string | undefined,
  actions: ListActions,
  change: ChangeState,
): HTMLElement {
  const marked = consolidating(installs);
  const allBlocked = marked.length > 0 && marked.every((install) => consolidationBlock(install));
  const disabled = !change.writable || allBlocked;

  return button(
    'Consolidate',
    () => actions.consolidatePackages([id], distinct(marked.map((install) => install.projectUri))),
    {
      className: 'row-action',
      disabled,
      key: `consolidate-package:${id}`,
      // A disabled button says only a reason that is on screen as well: the row's note has the held
      // one, and the notices have the others.
      title: disabled
        ? (titleReason(change) ??
          (allBlocked ? marked.map(consolidationBlock).find((reason) => reason) : undefined))
        : `Use ${target ?? 'one constraint'} for ${id} in every project that differs`,
    },
  );
}

/** Search results share the installed rows' layout, adding where each result is installed. */
export function renderSearchResults(
  results: readonly SearchResultItem[],
  actions: Pick<ListActions, 'openPackage'>,
): HTMLElement {
  return renderRowList(
    'Search results',
    results.map((result) =>
      renderPackageRow(
        {
          description: result.description,
          downloads: result.downloads,
          id: result.id,
          key: `browse:${result.id}`,
          placeholder: PLACEHOLDER,
          projects: result.installedProjects,
          versions: result.installedVersions,
          ...(result.abandoned ? { deprecation: result.abandoned } : {}),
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
  const issue = distinct(installs.map(issueText));
  // What stands between the update shown and its being made, so a disabled Update says why.
  const notes = distinct([
    ...installs.map((install) =>
      kind === 'consolidate'
        ? install.consolidation?.kind === 'hold'
          ? install.consolidation.reason
          : undefined
        : install.updateNote,
    ),
    ...installs.map((install) => install.changeBlockedReason),
  ]);
  // What could not be checked is about updates and advisories, which this list is not about.
  const unchecked = kind === 'consolidate' ? [] : distinct(installs.map(uncheckedText));
  // Counted from the installs in scope, so a filtered view never speaks for another project.
  const vulnerabilities = distinctVulnerabilities(
    installs.flatMap((install) => install.vulnerabilities),
  );
  const severity = highestSeverity(vulnerabilities);

  return {
    description: installedPackage.description,
    id: installedPackage.id,
    key: `${kind}:${installedPackage.id}`,
    placeholder: PLACEHOLDER,
    projects: uniqueProjectNames(installs),
    target,
    // Consolidating aligns what is declared, so that is what this list shows, not what is locked.
    versions: [
      ...new Set(
        installs.map((install) =>
          kind === 'consolidate' ? install.constraint : shownVersion(install),
        ),
      ),
    ],
    ...(installedPackage.abandoned ? { deprecation: installedPackage.abandoned } : {}),
    ...(issue.length > 0 ? { issue: issue.join(' ') } : {}),
    // The note belongs to the update shown beside it, so it appears only with one.
    ...(target && notes.length > 0 ? { note: notes.join(' ') } : {}),
    ...(severity ? { highestSeverity: severity, vulnerabilityCount: vulnerabilities.length } : {}),
    ...(unchecked.length > 0 ? { uncheckedReason: unchecked.join(' ') } : {}),
  };
}
