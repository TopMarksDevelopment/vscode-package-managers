import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { highestSeverity as severityOf } from '../../../../src/family/severity';
import type {
  DependencyReference,
  InstalledPackage,
  LookupStatus,
  PackageInstall,
  PackageVulnerability,
  ProjectSummary,
} from '../shared/model';
import { declarationBlockReason } from './changeGuards';
import { assessConsolidation } from './consolidation';
import { isPubDev } from './hostedUrl';
import { lookupKeyOf, repositoryAuditKey } from './packageChecks';
import type { Discovery, RepositoryRoute } from './projects';
import { declarationKey } from './projects';
import type { Listing } from './repository';
import type { InstalledSdks } from './updates';
import { findUpdate } from './updates';
import { compareVersionText } from './versions';

/**
 * What asking a repository about a package found. A package is asked about in the background and
 * when it is opened; one with no answer yet is `notAsked`, which says nothing about it.
 */
export type PackageLookup =
  | { readonly listing: Listing; readonly status: 'found' }
  | { readonly message: string; readonly status: 'failed' }
  | { readonly message: string; readonly status: 'notFound' }
  | { readonly status: 'pending' }
  | { readonly message: string; readonly status: 'skipped' };

const NO_VERSION = 'No version is locked, so there is nothing to compare.';
const NOT_LOOKED_UP =
  'It is looked up nowhere, so no repository and no advisory database is asked.';
const UNTRUSTED = 'The workspace is not trusted, so no package is sent to the advisory database.';
const UNTRUSTED_REPOSITORY =
  'The workspace is not trusted, so the repository’s own advisories are not asked.';
const INCOMPLETE =
  'The advisory answer has more records than one answer holds, or one that could not be read, so it was not fully checked.';
const THIRD_PARTY =
  'It is not hosted on pub.dev, so its name is not sent to the advisory database.';

/** What the list is built from besides the projects and what the repositories said. */
export interface ListOptions {
  /** What OSV and the repositories' own advisories found, by package and version. */
  readonly audits?: ReadonlyMap<string, AuditResult>;
  /** Where each declaration is looked up, from discovery; without it nothing is looked up. */
  readonly declarations?: Discovery['declarations'];
  /** The repository each hosted declaration names; without it no declaration can be changed. */
  readonly hostedSources?: Discovery['hostedSources'];
  readonly includePrerelease?: boolean;
  /**
   * The Dart and Flutter that run a project's changes, once asked (a trusted workspace with Dart
   * found). Known, they hold an update back instead of the project's declared lower bound.
   */
  readonly installedSdks?: (project: ProjectSummary) => InstalledSdks | undefined;
  /** Advisories are asked only in a trusted workspace; an unasked package says so, not nothing. */
  readonly trusted?: boolean;
}

/**
 * The Installed list: every declaration of every project, grouped by the package's name (pub's
 * names are compared as written). A retracted mark, an update and an advisory are given only to a
 * locked version of a declaration whose repository was asked, since a skipped one may come from
 * elsewhere, and a package that has not been answered yet has none of them and no gap.
 */
export function buildInstalledPackages(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, PackageLookup>,
  options: ListOptions = {},
): InstalledPackage[] {
  const declarations = new Map<
    string,
    { project: ProjectSummary; reference: DependencyReference }[]
  >();

  for (const project of projects) {
    for (const reference of project.packages) {
      declarations.set(reference.name, [
        ...(declarations.get(reference.name) ?? []),
        { project, reference },
      ]);
    }
  }

  const routeOf = (project: ProjectSummary, reference: DependencyReference) =>
    options.declarations?.get(declarationKey(project.uri, reference.section, reference.name));

  return [...declarations.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([id, entries]) => {
      const built = entries.map(({ project, reference }) => {
        const route = routeOf(project, reference);
        const lookup = route ? lookups.get(lookupKeyOf(route)) : undefined;
        const blocked = declarationBlockReason(
          reference,
          options.hostedSources?.get(
            declarationKey(project.uri, reference.section, reference.name),
          ),
          project.packages.filter((other) => other.name === reference.name).length > 1,
        );
        const install = buildInstall(project, reference, route, lookup, options);

        return {
          install: blocked === undefined ? install : { ...install, changeBlockedReason: blocked },
          project,
          ...(lookup?.status === 'found' ? { listing: lookup.listing } : {}),
          ...(route ? { routeUrl: route.url } : {}),
        };
      });
      const { consolidation, installs } = assessConsolidation(built, {
        ...(options.includePrerelease === undefined
          ? {}
          : { includePrerelease: options.includePrerelease }),
        ...(options.installedSdks ? { installedSdks: options.installedSdks } : {}),
      });
      // The row speaks with the answer for the first declaration that is asked about.
      const speaker = entries.find(({ project, reference }) => routeOf(project, reference));
      const speakerRoute = speaker && routeOf(speaker.project, speaker.reference);
      const lookup = speakerRoute ? lookups.get(lookupKeyOf(speakerRoute)) : undefined;
      const listing = lookup?.status === 'found' ? lookup.listing : undefined;
      const skipped = entries.every(({ reference }) => reference.skippedReason !== undefined);
      const status: LookupStatus = skipped ? 'skipped' : (lookup?.status ?? 'notAsked');
      const message = skipped
        ? entries[0]?.reference.skippedReason
        : lookup?.status === 'failed' ||
            lookup?.status === 'notFound' ||
            lookup?.status === 'skipped'
          ? lookup.message
          : undefined;
      const retracted = retractedNotice(installs);
      const description = listing?.versions.find(
        (version) => version.version === listing.latest,
      )?.description;
      const highestSeverity = severityOf(installs.flatMap((install) => install.vulnerabilities));
      const updateVersion = installs
        .flatMap((install) => (install.updateVersion ? [install.updateVersion] : []))
        .sort((left, right) => compareVersionText(right, left))[0];

      return {
        id,
        installs,
        lookup: status,
        name: id,
        ...(consolidation ? { consolidation } : {}),
        ...(description ? { description } : {}),
        ...(listing?.discontinued ? { discontinued: listing.discontinued } : {}),
        ...(highestSeverity === undefined ? {} : { highestSeverity }),
        ...(message === undefined ? {} : { lookupMessage: message }),
        ...(retracted === undefined ? {} : { retracted }),
        ...(updateVersion === undefined ? {} : { updateVersion }),
      };
    });
}

function buildInstall(
  project: ProjectSummary,
  reference: DependencyReference,
  route: RepositoryRoute | undefined,
  lookup: PackageLookup | undefined,
  options: ListOptions,
): PackageInstall {
  const listing = lookup?.status === 'found' ? lookup.listing : undefined;
  const base: PackageInstall = {
    ...vulnerabilitiesOf(reference, route, lookup, options, project.ignoredAdvisories),
    notes: reference.notes,
    overridden: reference.overridden,
    projectName: project.name,
    projectUri: project.uri,
    retracted:
      route !== undefined &&
      reference.locked !== undefined &&
      listing?.versions.some((entry) => entry.retracted && entry.version === reference.locked) ===
        true,
    section: reference.section,
    source: reference.source,
    ...(reference.constraint === undefined ? {} : { constraint: reference.constraint }),
    ...(reference.locked === undefined ? {} : { locked: reference.locked }),
    ...(reference.repository === undefined ? {} : { repository: reference.repository }),
    ...(reference.sdk === undefined ? {} : { sdk: reference.sdk }),
    ...(reference.skippedReason === undefined ? {} : { skippedReason: reference.skippedReason }),
  };
  const gap = updateGap(reference, route, lookup);

  if (gap) {
    return { ...base, updateGap: gap };
  }

  if (!listing || reference.locked === undefined || route === undefined) {
    return base;
  }

  const installed = options.installedSdks?.(project);
  const update = findUpdate({
    baseline: reference.locked,
    environment: project.environment,
    ...(installed ? { installed } : {}),
    releases: listing.versions,
    ...(options.includePrerelease === undefined
      ? {}
      : { includePrerelease: options.includePrerelease }),
    ...(reference.constraint === undefined ? {} : { constraint: reference.constraint }),
  });

  if (!update) {
    return base;
  }

  const truncated =
    listing.truncated && update.version
      ? 'The repository lists more versions than are read, so a newer version may exist.'
      : undefined;
  const note = [update.note, truncated].filter((part) => part !== undefined).join(' ');

  return {
    ...base,
    ...(update.heldBack ? { heldBack: update.heldBack } : {}),
    ...(update.lockVersion ? { lockUpdateVersion: update.lockVersion } : {}),
    ...(note ? { updateNote: note } : {}),
    ...(update.route ? { updateRoute: update.route } : {}),
    ...(update.version ? { updateVersion: update.version } : {}),
  };
}

/**
 * What the advisory check found for the locked version, and why it could not be asked or fully
 * read. A package that is not looked up, one with no lock entry and one that is not pub.dev's and
 * whose repository does not advertise advisories are named, never "safe"; one that simply has no
 * answer yet says nothing, unless the workspace is not trusted, when none will come.
 */
function vulnerabilitiesOf(
  reference: DependencyReference,
  route: RepositoryRoute | undefined,
  lookup: PackageLookup | undefined,
  options: ListOptions,
  ignored: readonly string[],
): Pick<PackageInstall, 'vulnerabilities' | 'vulnerabilityGap'> {
  const none = { vulnerabilities: [] };
  const gap = (
    vulnerabilityGap: string,
  ): Pick<PackageInstall, 'vulnerabilities' | 'vulnerabilityGap'> => ({
    ...none,
    vulnerabilityGap,
  });

  if (reference.skippedReason !== undefined) {
    return gap(reference.skippedReason);
  }

  if (route === undefined) {
    return gap(NOT_LOOKED_UP);
  }

  if (reference.locked === undefined) {
    return gap(NO_VERSION);
  }

  const pubDev = isPubDev(route.url);
  const trusted = options.trusted !== false;
  let result: AuditResult | undefined;

  if (pubDev) {
    if (!trusted) {
      return gap(UNTRUSTED);
    }

    result = options.audits?.get(auditKey(route.name, reference.locked));
  } else {
    if (!trusted) {
      return gap(`${THIRD_PARTY} ${UNTRUSTED_REPOSITORY}`);
    }

    if (lookup?.status === 'found' && !lookup.listing.advisoriesUpdated) {
      return gap(
        `${route.host} does not say it serves advisories, so ${route.name} was not checked.`,
      );
    }

    result = options.audits?.get(repositoryAuditKey(route, reference.locked));
  }

  switch (result?.status) {
    case 'failed':
      return gap(`Advisories could not be fetched: ${result.message}`);
    case 'incomplete':
      return gap(INCOMPLETE);
    case 'checked':
      return {
        vulnerabilities: result.findings.map((finding): PackageVulnerability => ({
          aliases: finding.aliases,
          id: finding.id,
          severity: finding.severity,
          // The project's `ignored_advisories` silences pub, not this view: it is still listed.
          title: [finding.id, ...finding.aliases].some((id) => ignored.includes(id))
            ? `${finding.title} (ignored by this project)`
            : finding.title,
          ...(finding.url === undefined ? {} : { advisoryUrl: finding.url }),
          ...(finding.cve === undefined ? {} : { cve: finding.cve }),
        })),
        ...(result.unreadable.length > 0
          ? {
              vulnerabilityGap: `Could not read the affected versions of ${result.unreadable.join(', ')}, so ${result.unreadable.length === 1 ? 'it was' : 'they were'} not checked.`,
            }
          : {}),
      };
    default:
      return lookup?.status === 'failed' || lookup?.status === 'notFound'
        ? gap(lookup.message)
        : none;
  }
}

/**
 * Why nothing newer could be looked for for this declaration, or undefined when it can be (or has
 * not been answered yet). A package that is not looked up says why; a lock that does not have it
 * says there is nothing to compare.
 */
function updateGap(
  reference: DependencyReference,
  route: RepositoryRoute | undefined,
  lookup: PackageLookup | undefined,
): string | undefined {
  if (reference.skippedReason !== undefined) {
    return reference.skippedReason;
  }

  if (route === undefined) {
    return NOT_LOOKED_UP;
  }

  if (reference.locked === undefined) {
    return NO_VERSION;
  }

  switch (lookup?.status) {
    case 'failed':
    case 'notFound':
    case 'skipped':
      return lookup.message;
    default:
      return undefined;
  }
}

/** The words that go with the mark: which retracted versions are locked, and where. */
function retractedNotice(installs: readonly PackageInstall[]): string | undefined {
  const where = new Map<string, Set<string>>();

  for (const install of installs) {
    if (install.retracted && install.locked) {
      where.set(install.locked, (where.get(install.locked) ?? new Set()).add(install.projectName));
    }
  }

  if (where.size === 0) {
    return undefined;
  }

  const parts = [...where].map(([version, names]) => `${version} in ${[...names].join(', ')}`);

  return `Retracted: ${parts.join('; ')}. The publisher has withdrawn ${where.size === 1 ? 'this version' : 'these versions'}; the lock still uses it, but pub will not choose it again.`;
}
