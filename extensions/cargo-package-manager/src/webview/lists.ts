import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';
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
import type { InstalledPackage, PackageInstall, SearchResultItem } from '../shared/model';
import { button } from '../../../../src/family/webview/dom';
import { distinctVulnerabilities, highestSeverity } from '../../../../src/family/severity';
import { distinct, uncheckedText } from './checks';

/** The letter drawn where a crate would have an icon; crates.io has none. */
export const PLACEHOLDER = 'R';

export interface ListActions {
  /** Aligns one crate's requirement in the projects its install is marked to move in. */
  readonly consolidatePackages: (ids: string[], projectUris: string[]) => void;
  readonly openPackage: (
    id: string,
    origin: 'browse' | 'consolidate' | 'installed' | 'updates' | 'vulnerable',
  ) => void;
  /** One crate in the projects its update is for; the host decides how, and what it leaves. */
  readonly updatePackages: (ids: string[], projectUris: string[]) => void;
}

/** What a row shows for one declaration: the locked version, else the requirement, else where. */
export function shownVersion(install: PackageInstall): string {
  return install.baseline ?? install.requirement ?? install.source;
}

/** The parts of a declaration that are true of it but are not its version, in a few words. */
export function describeDeclaration(install: PackageInstall): string[] {
  return [
    install.kind === 'workspace' ? 'workspace dependency' : undefined,
    install.kind === 'development' ? 'dev' : install.kind === 'build' ? 'build' : undefined,
    install.inherited ? 'from the workspace' : undefined,
    install.optional ? 'optional' : undefined,
    install.source === 'registry' ? undefined : install.source,
    install.target,
  ].filter((part): part is string => part !== undefined);
}

/**
 * The Installed, Vulnerable and Updates lists, scoped to the chosen projects. A row's Update is
 * disabled, with the reason as its tooltip, while changes are unavailable and for a crate that
 * cannot be changed in any of the projects it would move in. An update says how it would be made,
 * and what was left out.
 */
export function renderInstalledList(
  packages: readonly InstalledPackage[],
  kind: Extract<PackageListKind, 'consolidate' | 'installed' | 'updates' | 'vulnerable'>,
  inScope: (install: PackageInstall) => boolean,
  actions: ListActions,
  change: ChangeState,
  /** Why one install cannot be updated, or undefined: its project, or a requirement Cargo cannot write. */
  updateBlock: (install: PackageInstall) => string | undefined,
  /** Why one marked install cannot be moved to the target requirement, or undefined. */
  consolidateBlock: (install: PackageInstall) => string | undefined,
  /** The row's tick box on Updates, when the crate can be chosen. */
  choice?: (entry: InstalledPackage) => HTMLElement | undefined,
): HTMLElement {
  return renderRowList(
    listLabel(kind),
    packages.map((entry) => {
      const { installs, updateVersion } = listedInstalls(entry.installs, kind, inScope);

      if (kind === 'consolidate') {
        return renderConsolidateRow(entry, installs, actions, change, consolidateBlock);
      }

      const declared = distinct(installs.flatMap(describeDeclaration)).join(' · ');
      const movers = installs.filter((install) => install.updateVersion);
      const allBlocked = movers.length > 0 && movers.every((install) => updateBlock(install));
      const updating = distinct([
        ...installs.map((install) => (install.updateVersion ? install.updateNote : undefined)),
        ...installs.map((install) => install.heldBack),
        ...movers.map(updateBlock),
      ]).join(' ');
      const note = kind === 'updates' ? updating : declared;
      // Counted from the installs in scope, so a filtered view never speaks for another project.
      const vulnerabilities = distinctVulnerabilities(
        installs.flatMap((install) => install.vulnerabilities),
      );
      const severity = highestSeverity(vulnerabilities);
      // A yanked version and an unmaintained or unsound crate share the one mark; both are said.
      const deprecation = [
        entry.yanked && installs.some((install) => install.yanked) ? entry.yanked : undefined,
        entry.informational && installs.some((install) => install.informational.length > 0)
          ? entry.informational
          : undefined,
      ]
        .filter((text) => text !== undefined)
        .join(' ');
      const unchecked = distinct(installs.map(uncheckedText));
      const row: PackageRow = {
        description: entry.description,
        held: allHeld(installs),
        id: entry.id,
        key: `${kind}:${entry.id}`,
        placeholder: PLACEHOLDER,
        projects: uniqueProjectNames(installs),
        target: kind === 'updates' ? updateVersion : undefined,
        versions: [...new Set(installs.map(shownVersion))],
        ...(entry.lookup === 'failed' || entry.lookup === 'notFound'
          ? { issue: entry.lookupMessage }
          : {}),
        ...(note ? { note } : {}),
        ...(severity
          ? { highestSeverity: severity, vulnerabilityCount: vulnerabilities.length }
          : {}),
        ...(deprecation ? { deprecation } : {}),
        ...(unchecked.length > 0 ? { uncheckedReason: unchecked.join(' ') } : {}),
      };

      return renderPackageRow(
        row,
        () => actions.openPackage(entry.id, kind),
        renderUpdateAction(kind, {
          allBlocked,
          id: entry.id,
          onUpdate: () =>
            actions.updatePackages(
              [entry.id],
              distinct(movers.map((install) => install.projectUri)),
            ),
          readOnlyReason:
            titleReason(change) ?? (allBlocked ? movers.map(updateBlock).find(Boolean) : undefined),
          version: updateVersion,
          writable: change.writable,
        }),
        choice?.(entry),
      );
    }),
  );
}

/** The installs Consolidate acts on: those the host marked, whether they would move or are held. */
export function consolidating(installs: readonly PackageInstall[]): PackageInstall[] {
  return installs.filter((install) => install.consolidation);
}

/** Whether one marked install is held back, and why, or can be moved. */
export function consolidationBlock(
  install: PackageInstall,
  projectReason: string | undefined,
): string | undefined {
  return (
    projectReason ??
    (install.consolidation?.kind === 'hold' ? install.consolidation.reason : undefined) ??
    install.requirementBlockedReason
  );
}

function renderConsolidateRow(
  entry: InstalledPackage,
  installs: readonly PackageInstall[],
  actions: ListActions,
  change: ChangeState,
  block: (install: PackageInstall) => string | undefined,
): HTMLElement {
  const marked = consolidating(installs);
  const allBlocked = marked.length > 0 && marked.every((install) => block(install));
  const target =
    entry.consolidation?.kind === 'needed' ? entry.consolidation.requirement : undefined;
  const reasons = distinct(marked.map(block));
  const disabled = !change.writable || allBlocked;
  const row: PackageRow = {
    description: entry.description,
    id: entry.id,
    key: `consolidate:${entry.id}`,
    placeholder: PLACEHOLDER,
    projects: uniqueProjectNames(installs),
    target,
    versions: [...new Set(installs.map((install) => install.requirement ?? shownVersion(install)))],
    ...(reasons.length > 0 ? { note: reasons.join(' ') } : {}),
  };

  return renderPackageRow(
    row,
    () => actions.openPackage(entry.id, 'consolidate'),
    button(
      'Consolidate',
      () =>
        actions.consolidatePackages(
          [entry.id],
          distinct(
            marked.filter((install) => !block(install)).map((install) => install.projectUri),
          ),
        ),
      {
        className: 'row-action',
        disabled,
        key: `consolidate-package:${entry.id}`,
        // A disabled button says only a reason that is on screen as well: the row's note has the
        // held one, and the notices have the others.
        title: disabled
          ? (titleReason(change) ?? (allBlocked ? reasons[0] : undefined))
          : `Use ${target ?? 'one requirement'} for ${entry.id} in every project that differs`,
      },
    ),
  );
}

/** Search results share the installed rows' layout, adding where each result is declared. */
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
          ...(result.latest ? { note: `latest ${result.latest}` } : {}),
        },
        () => actions.openPackage(result.id, 'browse'),
      ),
    ),
  );
}
