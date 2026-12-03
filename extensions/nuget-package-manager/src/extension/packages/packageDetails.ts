import type { PackageDetails, PackageVersionDetails } from '../../shared/model';
import type { AggregatedPackage, AggregatedVersion } from '../feeds/packageFeedService';
import { formatVersionRangeText, isPrerelease, parseVersion, versionsEqual } from './nugetVersion';
import { latestListed } from './installedPackages';
import type { FeedOwnership } from './publisher';
import { describePublisher } from './publisher';

export interface DetailsRequest {
  readonly id: string;
  readonly includePrerelease: boolean;
  readonly totalDownloads?: number;
  /** The version to describe; defaults to the latest listed version. */
  readonly version?: string;
}

/** The requested version, or else the latest listed version the prerelease setting allows. */
export function selectDetailsVersion(
  request: DetailsRequest,
  aggregated: AggregatedPackage,
): AggregatedVersion | undefined {
  const requested = request.version ? parseVersion(request.version) : undefined;
  return (
    (requested &&
      aggregated.versions.find((version) => versionsEqual(version.parsed, requested))) ??
    latestListed(aggregated.versions, request.includePrerelease) ??
    aggregated.versions.find((version) => version.listed)
  );
}

/** `ownership` describes the feed that supplies the selected version. */
export function buildPackageDetails(
  request: DetailsRequest,
  aggregated: AggregatedPackage,
  ownership?: FeedOwnership,
): PackageDetails {
  const listed = aggregated.versions.filter((version) => version.listed);
  const selected = selectDetailsVersion(request, aggregated);
  const id = selected?.metadata?.id ?? listed[0]?.metadata?.id ?? request.id;

  return {
    id,
    versions: listed.map((version) => ({
      deprecated: version.metadata?.deprecation !== undefined,
      feedName: version.feedName,
      prerelease: isPrerelease(version.parsed),
      version: version.version,
      vulnerable: (version.metadata?.vulnerabilities.length ?? 0) > 0,
    })),
    ...(selected ? { selected: describeVersion(selected, request.totalDownloads, ownership) } : {}),
  };
}

function describeVersion(
  version: AggregatedVersion,
  totalDownloads: number | undefined,
  ownership: FeedOwnership | undefined,
): PackageVersionDetails {
  const metadata = version.metadata;
  const publisher = describePublisher(ownership, metadata?.authors);
  const license =
    metadata?.licenseExpression || metadata?.licenseUrl
      ? {
          ...(metadata.licenseExpression ? { expression: metadata.licenseExpression } : {}),
          ...(metadata.licenseUrl ? { url: metadata.licenseUrl } : {}),
        }
      : undefined;

  return {
    dependencyGroups: (metadata?.dependencyGroups ?? []).map((group) => ({
      dependencies: group.dependencies.map((dependency) => ({
        id: dependency.id,
        range: dependency.range ? formatVersionRangeText(dependency.range) : 'any version',
      })),
      ...(group.targetFramework ? { targetFramework: group.targetFramework } : {}),
    })),
    feedName: version.feedName,
    reportsAdvisories: version.reportsAdvisories,
    requireLicenseAcceptance: metadata?.requireLicenseAcceptance ?? false,
    tags: metadata?.tags ?? [],
    version: version.version,
    vulnerabilities: metadata?.vulnerabilities ?? [],
    ...(metadata?.authors ? { authors: metadata.authors } : {}),
    ...(metadata?.deprecation ? { deprecation: metadata.deprecation } : {}),
    ...((metadata?.description ?? metadata?.summary)
      ? { description: metadata.description ?? metadata.summary }
      : {}),
    ...(metadata?.iconSource ? { iconKey: metadata.iconSource.key } : {}),
    ...(license ? { license } : {}),
    ...(metadata?.projectUrl ? { projectUrl: metadata.projectUrl } : {}),
    ...(publisher ? { publisher } : {}),
    ...(metadata?.published ? { published: metadata.published } : {}),
    ...(metadata?.title && metadata.title !== metadata.id ? { title: metadata.title } : {}),
    ...(totalDownloads === undefined ? {} : { totalDownloads }),
  };
}
