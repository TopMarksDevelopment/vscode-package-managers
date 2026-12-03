import type {
  FeedLookupStatus,
  InstalledPackage,
  PackageInstall,
  PackageVulnerability,
  ProjectSummary,
  VulnerabilitySeverity,
} from '../../shared/model';
import { SEVERITY_ORDER } from '../feeds/feedData';
import type { AggregatedVersion } from '../feeds/packageFeedService';
import {
  compareVersions,
  compareVersionText,
  isPrerelease,
  normalizeVersion,
  parseVersion,
  requestedBaselineVersion,
  versionsEqual,
} from './nugetVersion';
import type { FeedOwnership } from './publisher';
import { describePublisher } from './publisher';

export interface PackageLookup {
  readonly message?: string;
  /** Owners reported by the feed that supplies the package, when that feed reports them. */
  readonly ownership?: FeedOwnership;
  readonly status: FeedLookupStatus;
  readonly versions: readonly AggregatedVersion[];
}

export const PENDING_LOOKUP: PackageLookup = { status: 'pending', versions: [] };

/**
 * Groups every project reference by package and derives update, consolidation, deprecation and
 * vulnerability state from the feed versions known for it.
 */
export function buildInstalledPackages(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, PackageLookup>,
  includePrerelease: boolean,
): InstalledPackage[] {
  const installsById = new Map<string, { id: string; installs: PackageInstall[] }>();

  for (const project of projects) {
    for (const reference of project.packages) {
      const key = reference.id.toLowerCase();
      const lookup = lookups.get(key) ?? PENDING_LOOKUP;
      const installed = findInstalledVersion(reference.version, lookup.versions);
      const updateVersion = findUpdate(reference.version, lookup.versions, includePrerelease);
      const deprecation = installed?.metadata?.deprecation;
      const group = installsById.get(key) ?? { id: reference.id, installs: [] };

      group.installs.push({
        projectName: project.name,
        projectUri: project.uri,
        reference,
        vulnerabilities: installed?.metadata?.vulnerabilities ?? [],
        ...(installed && !installed.reportsAdvisories
          ? { advisoriesUnavailableFrom: installed.feedName }
          : {}),
        ...(deprecation ? { deprecation } : {}),
        ...(updateVersion ? { updateVersion } : {}),
      });
      installsById.set(key, group);
    }
  }

  return [...installsById.entries()]
    .map(([key, group]) =>
      summarizePackage(
        group.id,
        group.installs,
        lookups.get(key) ?? PENDING_LOOKUP,
        includePrerelease,
      ),
    )
    .sort((left, right) => left.id.localeCompare(right.id, undefined, { sensitivity: 'base' }));
}

/** The newest listed version that a request can move to, honouring the prerelease setting. */
export function findUpdate(
  requested: string | undefined,
  versions: readonly AggregatedVersion[],
  includePrerelease: boolean,
): string | undefined {
  const baseline = requested ? requestedBaselineVersion(requested) : undefined;
  const latest = latestListed(versions, includePrerelease);
  return baseline && latest && compareVersions(latest.parsed, baseline) > 0
    ? latest.version
    : undefined;
}

export function latestListed(
  versions: readonly AggregatedVersion[],
  includePrerelease: boolean,
): AggregatedVersion | undefined {
  return versions.find(
    (version) => version.listed && (includePrerelease || !isPrerelease(version.parsed)),
  );
}

export function findInstalledVersion(
  requested: string | undefined,
  versions: readonly AggregatedVersion[],
): AggregatedVersion | undefined {
  const baseline = requested ? requestedBaselineVersion(requested) : undefined;
  return baseline ? versions.find((version) => versionsEqual(version.parsed, baseline)) : undefined;
}

function summarizePackage(
  id: string,
  installs: readonly PackageInstall[],
  lookup: PackageLookup,
  includePrerelease: boolean,
): InstalledPackage {
  const latest = latestListed(lookup.versions, includePrerelease);
  const metadata = latest?.metadata ?? lookup.versions[0]?.metadata;
  const updateVersion = installs
    .map((install) => install.updateVersion)
    .filter((version): version is string => version !== undefined)
    .sort(compareVersionText)
    .at(-1);
  const vulnerabilities = installs.flatMap((install) => install.vulnerabilities);
  const highestSeverity = highestVulnerabilitySeverity(vulnerabilities);
  const advisoriesUnavailableFrom = installs.find(
    (install) => install.advisoriesUnavailableFrom,
  )?.advisoriesUnavailableFrom;
  const description = metadata?.description ?? metadata?.summary;
  const consolidationVersion = highestInstalledVersion(installs);
  const publisher = describePublisher(lookup.ownership, metadata?.authors);

  return {
    consolidationNeeded: distinctVersionKeys(installs).size > 1,
    ...(consolidationVersion ? { consolidationVersion } : {}),
    deprecated: installs.some((install) => install.deprecation !== undefined),
    id: metadata?.id ?? id,
    installs,
    lookup: lookup.status,
    versions: [
      ...new Set(installs.map((install) => install.reference.version).filter(isDefined)),
    ].sort(compareVersionText),
    ...(advisoriesUnavailableFrom ? { advisoriesUnavailableFrom } : {}),
    ...(description ? { description } : {}),
    ...(highestSeverity ? { highestSeverity } : {}),
    ...(metadata?.iconSource ? { iconKey: metadata.iconSource.key } : {}),
    ...(latest ? { latestVersion: latest.version } : {}),
    ...(lookup.message ? { lookupMessage: lookup.message } : {}),
    ...(publisher ? { publisher } : {}),
    ...(updateVersion ? { updateVersion } : {}),
  };
}

/** Ranges and floating versions are skipped: only an exact version can be applied elsewhere. */
function highestInstalledVersion(installs: readonly PackageInstall[]): string | undefined {
  return installs
    .map((install) =>
      install.reference.version ? parseVersion(install.reference.version) : undefined,
    )
    .filter(isDefined)
    .sort(compareVersions)
    .at(-1)?.original;
}

function distinctVersionKeys(installs: readonly PackageInstall[]): Set<string> {
  return new Set(
    installs
      .map((install) => install.reference.version)
      .filter(isDefined)
      .map((version) => {
        const parsed = parseVersion(version);
        return parsed ? normalizeVersion(parsed).toLowerCase() : version;
      }),
  );
}

export function highestVulnerabilitySeverity(
  vulnerabilities: readonly PackageVulnerability[],
): VulnerabilitySeverity | undefined {
  return vulnerabilities
    .map((vulnerability) => vulnerability.severity)
    .sort((left, right) => SEVERITY_ORDER[right] - SEVERITY_ORDER[left])[0];
}

function isDefined<Value>(value: Value | undefined): value is Value {
  return value !== undefined;
}
