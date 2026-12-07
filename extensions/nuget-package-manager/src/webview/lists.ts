import { button } from '../../../../src/family/webview/dom';
import type { PackageListKind } from '../../../../src/family/webview/packageList';
import {
  listedInstalls,
  listLabel,
  renderRowList,
  renderUpdateAction,
  uniqueProjectNames,
} from '../../../../src/family/webview/packageList';
import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { openFileButton, renderSourceList } from '../../../../src/family/webview/sourceList';
import type { PackageRow } from '../../../../src/family/webview/packageRow';
import { renderPackageRow } from '../../../../src/family/webview/packageRow';
import { allHeld, heldReason } from '../../../../src/family/webview/selection';
import type {
  InstalledPackage,
  NugetSourceView,
  PackageDeprecation,
  PackageInstall,
  PackagePublisher,
  SearchResultItem,
  VulnerabilitySeverity,
} from '../shared/model';
import { countAdvisories } from '../shared/vulnerabilities';
import { describeDeprecation } from './format';

export interface ListActions {
  readonly iconFor: (key: string | undefined) => string | undefined;
  readonly openPackage: (id: string, kind: PackageListKind | 'browse') => void;
  readonly updatePackages: (ids: string[]) => void;
}

export interface SourceActions {
  readonly openConfig: (source: NugetSourceView) => void;
  readonly remove: (source: NugetSourceView) => void;
  readonly toggle: (source: NugetSourceView) => void;
}

/** What the NuGet lists know about a row, before it is phrased for the shared row layout. */
interface NugetRow {
  readonly deprecation?: PackageDeprecation | undefined;
  readonly description?: string | undefined;
  readonly downloads?: number | undefined;
  readonly feedName?: string | undefined;
  readonly highestSeverity?: VulnerabilitySeverity | undefined;
  readonly iconKey?: string | undefined;
  readonly id: string;
  readonly issue?: string | undefined;
  readonly key: string;
  readonly projects: readonly string[];
  readonly publisher?: PackagePublisher | undefined;
  readonly target?: string | undefined;
  /** The feed that supplies the installed version but reports no vulnerability data. */
  readonly uncheckedFeed?: string | undefined;
  readonly versions: readonly string[];
  readonly vulnerabilityCount?: number | undefined;
}

function renderNugetRow(
  row: NugetRow,
  open: () => void,
  actions: Pick<ListActions, 'iconFor'>,
  action?: HTMLElement,
  select?: HTMLElement,
): HTMLElement {
  const { deprecation, iconKey, publisher, uncheckedFeed, ...shared } = row;
  const publisherTitle = publisher?.ownersFrom
    ? `Owners on ${publisher.ownersFrom}`
    : 'Authors named by the package; its source does not report owners';
  const phrased: PackageRow = {
    ...shared,
    deprecation: deprecation ? describeDeprecation(deprecation) : undefined,
    iconUri: actions.iconFor(iconKey),
    placeholder: 'Nu',
    publisher: publisher
      ? {
          name: publisher.name,
          title: publisherTitle,
          verified: publisher.verified,
          verifiedTitle: 'The package ID prefix is reserved for this owner.',
        }
      : undefined,
    uncheckedReason: uncheckedFeed
      ? `Not checked for vulnerabilities: ${uncheckedFeed} reports no vulnerability data.`
      : undefined,
  };

  return renderPackageRow(phrased, open, action, select);
}

/** Rows for the installed, updates and consolidate lists, scoped to the chosen projects. */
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
      const held = allHeld(installs);
      const action = renderUpdateAction(kind, {
        allBlocked: installs.every(
          (install) => install.reference.updateBlockedReason || install.held,
        ),
        id: installedPackage.id,
        onUpdate: () => actions.updatePackages([installedPackage.id]),
        version: updateVersion,
        writable,
      });

      return renderNugetRow(
        {
          ...installedRowDetails(installedPackage, installs),
          iconKey: installedPackage.iconKey,
          id: installedPackage.id,
          key: `${kind}:${installedPackage.id}`,
          publisher: installedPackage.publisher,
          target: kind === 'consolidate' ? installedPackage.consolidationVersion : updateVersion,
          ...(held ? { held, note: heldReason(installs[0]?.held) } : {}),
        },
        () => actions.openPackage(installedPackage.id, kind),
        actions,
        action,
        choice?.(installedPackage),
      );
    }),
  );
}

/** Search results share the installed rows' layout, adding where each result is installed. */
export function renderSearchResults(
  results: readonly SearchResultItem[],
  installed: ReadonlyMap<string, InstalledPackage>,
  actions: Pick<ListActions, 'iconFor' | 'openPackage'>,
): HTMLElement {
  return renderRowList(
    'Search results',
    results.map((result) => {
      const installedPackage = installed.get(result.id.toLowerCase());
      const installs = installedPackage?.installs ?? [];

      return renderNugetRow(
        {
          deprecation: result.deprecation,
          description: result.description,
          downloads: result.totalDownloads,
          feedName: result.feedName,
          highestSeverity: result.highestSeverity,
          iconKey: result.iconKey,
          id: result.id,
          key: `browse:${result.id}`,
          projects: uniqueProjectNames(installs),
          publisher: result.publisher,
          target: installedPackage?.updateVersion,
          versions: installedPackage ? installedVersions(installs) : [result.version],
        },
        () => actions.openPackage(result.id, 'browse'),
        actions,
      );
    }),
  );
}

/** Whether a source has a file to open, and so an Open button, which the Sources note describes. */
export function hasOpenButton(source: NugetSourceView): boolean {
  return Boolean(source.declaredIn);
}

export function renderSources(
  sources: readonly NugetSourceView[],
  trusted: boolean,
  busy: boolean,
  actions: SourceActions,
): HTMLElement {
  return renderSourceList(
    'Package sources',
    sources.map((source): SourceRowModel => {
      const blocked = source.actionBlockedReason;
      const identity = `${source.workspaceFolderUri}:${source.name}`;
      // The reasons Disable and Remove are unavailable, and which file disables the source, are said
      // in the row: a tooltip on a disabled button cannot be reached from the keyboard.
      const origin = [
        source.provenance === 'workspace'
          ? `${source.workspaceFolder} · workspace NuGet.Config`
          : source.declaredIn
            ? `Inherited from ${source.declaredIn}`
            : 'Origin unknown',
        ...(blocked ? [blocked] : []),
        ...(!source.enabled && source.disabledIn && !blocked?.includes(source.disabledIn)
          ? [`Disabled by ${source.disabledIn}`]
          : []),
      ].join(' · ');

      return {
        actions: [
          hasOpenButton(source)
            ? openFileButton({
                key: `source-open:${identity}`,
                name: `Open ${source.declaredIn}`,
                onOpen: () => actions.openConfig(source),
              })
            : undefined,
          button(source.enabled ? 'Disable' : 'Enable', () => actions.toggle(source), {
            disabled: !trusted || busy || !source.canToggle,
            key: `source-toggle:${identity}`,
            title: source.canToggle ? undefined : blocked,
          }),
          button('Remove', () => actions.remove(source), {
            className: 'danger',
            disabled: !trusted || busy || !source.canRemove,
            key: `source-remove:${identity}`,
            title: source.canRemove ? undefined : blocked,
          }),
        ],
        location: source.place,
        name: source.name,
        origin,
        status: { enabled: source.enabled },
      };
    }),
  );
}

function installedRowDetails(
  installedPackage: InstalledPackage,
  installs: readonly PackageInstall[],
): Omit<NugetRow, 'iconKey' | 'id' | 'key' | 'publisher' | 'target'> {
  const lookupFailed =
    installedPackage.lookup === 'failed' ||
    installedPackage.lookup === 'notFound' ||
    installedPackage.lookup === 'skipped';
  const vulnerabilities = installs.flatMap((install) => install.vulnerabilities);

  return {
    deprecation: installs.find((install) => install.deprecation)?.deprecation,
    description: lookupFailed
      ? (installedPackage.lookupMessage ?? 'Package source information is unavailable.')
      : installedPackage.description,
    highestSeverity: vulnerabilities.length > 0 ? installedPackage.highestSeverity : undefined,
    issue: installs.find((install) => install.reference.issue)?.reference.issue,
    projects: uniqueProjectNames(installs),
    uncheckedFeed: installedPackage.advisoriesUnavailableFrom,
    versions: installedVersions(installs),
    vulnerabilityCount: countAdvisories(vulnerabilities),
  };
}

function installedVersions(installs: readonly PackageInstall[]): string[] {
  return [...new Set(installs.map((install) => install.reference.version ?? 'no version'))];
}
