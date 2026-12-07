import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';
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
import { distinctVulnerabilities, highestSeverity } from '../../../../src/family/severity';
import type {
  DependencySection,
  InstalledPackage,
  PackageInstall,
  SearchResultItem,
} from '../shared/model';
import { distinct, uncheckedText } from './checks';

/** The letter drawn where a package would have an icon; an index has none. */
export const PLACEHOLDER = 'P';

export interface ListActions {
  /** Brings one package to one version in the projects its install is marked to move in. */
  readonly consolidatePackages: (ids: string[], projectUris: string[]) => void;
  readonly openPackage: (
    id: string,
    origin: 'browse' | 'consolidate' | 'installed' | 'updates' | 'vulnerable',
  ) => void;
  /** One package in the projects its update is for; the host decides how, and what it leaves. */
  readonly updatePackages: (ids: string[], projectUris: string[]) => void;
}

/** What a row shows for one declaration: the baseline, else the requirement, else that it is local. */
export function shownVersion(install: PackageInstall): string {
  return install.baseline ?? install.requirement ?? (install.source === 'local' ? 'local' : 'any');
}

/** A group or an extra in a few words; nothing for a runtime dependency. */
export function describeSection(section: DependencySection): string | undefined {
  return section.kind === 'group'
    ? `group ${section.name ?? ''}`
    : section.kind === 'optional'
      ? `extra ${section.name ?? ''}`
      : undefined;
}

/** The parts of a declaration that are true of it but are not its version, in a few words. */
export function describeDeclaration(install: PackageInstall): string[] {
  return [
    describeSection(install.section),
    install.source === 'local' ? 'local' : undefined,
    install.index === undefined ? undefined : `index ${install.index}`,
  ].filter((part): part is string => part !== undefined);
}

/**
 * The Installed, Vulnerable and Updates lists, scoped to the chosen projects. A row's Update is
 * disabled, with the reason as its tooltip, while changes are unavailable and for a package that
 * cannot be changed in any of the projects it would move in. An update says how it would be made,
 * and what was left out.
 */
export function renderInstalledList(
  packages: readonly InstalledPackage[],
  kind: Extract<PackageListKind, 'consolidate' | 'installed' | 'updates' | 'vulnerable'>,
  inScope: (install: PackageInstall) => boolean,
  actions: ListActions,
  change: ChangeState,
  /** Why one install cannot be updated, or undefined: its project, or a requirement no tool rewrites. */
  updateBlock: (install: PackageInstall) => string | undefined,
  /** Why one marked install cannot be moved to the target version, or undefined. */
  consolidateBlock: (install: PackageInstall) => string | undefined,
  /** The row's tick box on Updates, when the package can be chosen. */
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
      const deprecation =
        entry.yanked && installs.some((install) => install.yanked) ? entry.yanked : undefined;
      const unchecked = distinct(installs.map(uncheckedText));
      const row: PackageRow = {
        description: entry.description,
        held: allHeld(installs),
        id: entry.name,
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
          id: entry.name,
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
    (install.consolidation?.kind === 'hold' ? install.consolidation.reason : undefined)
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
  const target = entry.consolidation?.kind === 'needed' ? entry.consolidation.version : undefined;
  const reasons = distinct(marked.map(block));
  const disabled = !change.writable || allBlocked;
  const row: PackageRow = {
    description: entry.description,
    id: entry.name,
    key: `consolidate:${entry.id}`,
    placeholder: PLACEHOLDER,
    projects: uniqueProjectNames(installs),
    target,
    versions: [...new Set(installs.map(shownVersion))],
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
          : `Use ${target ?? 'one version'} of ${entry.name} in every project that is on a lower one`,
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
