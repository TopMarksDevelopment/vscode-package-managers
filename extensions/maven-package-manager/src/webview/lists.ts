import type { NamedText } from '../../../../src/family/webview/nameList';
import { namedSentence } from '../../../../src/family/webview/nameList';
import { distinctVulnerabilities, highestSeverity } from '../../../../src/family/severity';
import { formatCount } from '../../../../src/family/text';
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
import type {
  InstalledPackage,
  OriginKind,
  PackageInstall,
  SearchResultItem,
} from '../shared/model';
import { distinct, uncheckedText } from './checks';

export type ListKind = Extract<
  PackageListKind,
  'consolidate' | 'installed' | 'updates' | 'vulnerable'
>;

export interface ListActions {
  /** One artifact brought to the version its row names, in the projects given. */
  readonly consolidatePackages: (ids: string[], projectUris: string[]) => void;
  readonly openPackage: (id: string) => void;
  /** One artifact moved to its update, in the projects given; the host decides what to leave. */
  readonly updatePackages: (ids: string[], projectUris: string[]) => void;
}

/**
 * What a version change of this declaration also changes, or why it cannot be made, phrased for a
 * row or a project: the host decided both.
 */
export function changeNote(install: PackageInstall): string | undefined {
  const shared = sharedNote(install);

  return install.changeBlockedReason ?? (shared ? namedSentence(shared) : undefined);
}

/** The projects a version change here also changes, for a place that can show them all. */
export function sharedNote(install: PackageInstall): NamedText | undefined {
  const shared = install.sharedWith ?? [];

  return shared.length > 0
    ? {
        after: ' too.',
        before: `Its version is shared: changing it in ${install.projectName} changes `,
        key: `shared-with:${install.projectUri}`,
        names: shared,
      }
    : undefined;
}

/** The declarations Consolidate would move: those not on the version the host chose. */
export function consolidating(
  entry: InstalledPackage,
  installs: readonly PackageInstall[],
): PackageInstall[] {
  const target = entry.consolidation?.kind === 'needed' ? entry.consolidation.version : undefined;

  return target === undefined
    ? []
    : installs.filter((install) => install.version !== undefined && install.version !== target);
}

const ORIGIN_WORDS: Readonly<Record<OriginKind, string>> = {
  bom: 'from a BOM',
  literal: 'written in the POM',
  managed: 'managed',
  property: 'set by a property',
  unknown: 'version not worked out',
};

/** The letters drawn where an artifact would have an icon: Central's search has none to give. */
export function placeholderOf(artifactId: string): string {
  return artifactId.slice(0, 2).toUpperCase();
}

/**
 * The Installed, Vulnerable, Updates and Consolidate lists, scoped to the chosen projects. The row
 * says each artifact's versions in use, and in Updates the version it could move to; an artifact
 * that could not be checked says so on its row, and is never shown as up to date or as free of
 * advisories. Update and Consolidate say on the row why they cannot be made, and which other
 * projects a shared version moves with it.
 */
export function renderInstalledList(
  packages: readonly InstalledPackage[],
  kind: ListKind,
  inScope: (install: PackageInstall) => boolean,
  actions: ListActions,
  change: ChangeState,
  /** The row's tick box on Updates, when the artifact can be chosen. */
  choice?: (entry: InstalledPackage) => HTMLElement | undefined,
): HTMLElement {
  return renderRowList(
    listLabel(kind),
    packages.map((entry) => {
      const { installs, updateVersion } = listedInstalls(entry.installs, kind, inScope);

      if (kind === 'consolidate') {
        return renderConsolidateRow(entry, installs, actions, change);
      }

      const movers = installs.filter((install) => install.updateVersion);
      const allBlocked =
        movers.length > 0 && movers.every((install) => install.changeBlockedReason);
      const moving = distinct(movers.map(changeNote));
      // Counted from the installs in scope, so a filtered view never speaks for another project.
      const vulnerabilities = distinctVulnerabilities(
        installs.flatMap((install) => install.vulnerabilities),
      );
      const severity = highestSeverity(vulnerabilities);
      const unchecked = distinct(installs.map(uncheckedText));
      const versions = [
        ...new Set(installs.flatMap((install) => (install.version ? [install.version] : []))),
      ];
      const unknown = installs.filter((install) => install.version === undefined).length;
      const origins = distinct(installs.map((install) => ORIGIN_WORDS[install.origin.kind]));
      const row: PackageRow = {
        description: entry.groupId,
        held: allHeld(installs),
        id: entry.artifactId,
        key: `${kind}:${entry.id}`,
        placeholder: placeholderOf(entry.artifactId),
        projects: uniqueProjectNames(installs),
        target: kind === 'updates' ? updateVersion : undefined,
        versions,
        ...(kind === 'installed' && origins.length > 0 ? { note: origins.join(', ') } : {}),
        ...(kind !== 'installed' && moving.length > 0 ? { note: moving.join(' ') } : {}),
        ...(unknown > 0
          ? {
              issue: `${formatCount(unknown, 'version')} could not be worked out; open the package to see why.`,
            }
          : entry.lookup === 'failed' || entry.lookup === 'notFound'
            ? { issue: entry.lookupMessage }
            : {}),
        ...(severity
          ? { highestSeverity: severity, vulnerabilityCount: vulnerabilities.length }
          : {}),
        ...(unchecked.length > 0 ? { uncheckedReason: unchecked.join(' ') } : {}),
      };

      return renderPackageRow(
        row,
        () => actions.openPackage(entry.id),
        renderUpdateAction(kind, {
          allBlocked,
          id: entry.id,
          onUpdate: () =>
            actions.updatePackages(
              [entry.id],
              distinct(
                movers
                  .filter((install) => !install.changeBlockedReason)
                  .map((install) => install.projectUri),
              ),
            ),
          readOnlyReason:
            titleReason(change) ??
            (allBlocked
              ? movers.map((install) => install.changeBlockedReason).find(Boolean)
              : undefined),
          version: updateVersion,
          writable: change.writable,
        }),
        choice?.(entry),
      );
    }),
  );
}

function renderConsolidateRow(
  entry: InstalledPackage,
  installs: readonly PackageInstall[],
  actions: ListActions,
  change: ChangeState,
): HTMLElement {
  const marked = consolidating(entry, installs);
  const movable = marked.filter((install) => !install.changeBlockedReason);
  const target = entry.consolidation?.kind === 'needed' ? entry.consolidation.version : undefined;
  const reasons = distinct(marked.map(changeNote));
  const disabled = !change.writable || movable.length === 0;
  const row: PackageRow = {
    description: entry.groupId,
    id: entry.artifactId,
    key: `consolidate:${entry.id}`,
    placeholder: placeholderOf(entry.artifactId),
    projects: uniqueProjectNames(installs),
    target,
    versions: [
      ...new Set(installs.flatMap((install) => (install.version ? [install.version] : []))),
    ],
    ...(reasons.length > 0 ? { note: reasons.join(' ') } : {}),
  };

  return renderPackageRow(
    row,
    () => actions.openPackage(entry.id),
    button(
      'Consolidate',
      () =>
        actions.consolidatePackages(
          [entry.id],
          distinct(movable.map((install) => install.projectUri)),
        ),
      {
        className: 'row-action',
        disabled,
        key: `consolidate-package:${entry.id}`,
        // A disabled button says only a reason that is on screen as well: the row's note has it.
        title: disabled
          ? (titleReason(change) ??
            marked.map((install) => install.changeBlockedReason).find(Boolean))
          : `Use ${target ?? 'one version'} of ${entry.id} in every project that differs`,
      },
    ),
  );
}

/** An artifact Browse found shares the installed rows' layout, adding where it is declared. */
export function renderSearchResults(
  results: readonly SearchResultItem[],
  openPackage: (id: string) => void,
): HTMLElement {
  return renderRowList(
    'Search results',
    results.map((result) =>
      renderPackageRow(
        {
          description: result.groupId,
          id: result.artifactId,
          key: `browse:${result.id}`,
          placeholder: placeholderOf(result.artifactId),
          projects: result.installedProjects,
          versions: result.installedVersions,
          ...(result.latest ? { note: `latest ${result.latest}` } : {}),
        },
        () => openPackage(result.id),
      ),
    ),
  );
}
