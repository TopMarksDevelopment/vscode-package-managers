import type { PackageDetails, PackageScore } from '../shared/model';
import type { Listing, RepositoryVersion } from './repository';
import { isPrerelease, parseVersion } from './versions';

export interface DetailsSource {
  readonly id: string;
  readonly listing: Listing;
  readonly name: string;
  readonly notes: readonly string[];
  /** The host of the repository that answered. */
  readonly repository: string;
  /** pub.dev's score, for a package of pub.dev only. */
  readonly score?: PackageScore;
}

/**
 * A package's details from its listing. The version shown is the one asked for when the listing has
 * it, else the newest that is not retracted (a pre-release only with `includePrerelease`, or when
 * there is nothing else). The description is the shown version's, else the latest's.
 */
export function describePackage(
  source: DetailsSource,
  chosen?: string,
  includePrerelease = false,
): PackageDetails {
  const { listing } = source;
  const selected =
    listing.versions.find((entry) => entry.version === chosen) ??
    listing.versions.find(
      (entry) => !entry.retracted && (includePrerelease || !prerelease(entry.version)),
    ) ??
    listing.versions.find((entry) => !entry.retracted) ??
    listing.versions[0];
  const description =
    selected?.description ??
    listing.versions.find((entry) => entry.version === listing.latest)?.description;
  const pubDev = source.repository === 'pub.dev';

  return {
    id: source.id,
    links: pubDev
      ? [{ label: 'pub.dev', url: `https://pub.dev/packages/${encodeURIComponent(source.name)}` }]
      : [],
    name: source.name,
    notes: source.notes,
    repository: source.repository,
    versions: listing.versions.map((entry) => ({
      prerelease: prerelease(entry.version),
      retracted: entry.retracted,
      version: entry.version,
    })),
    ...(description ? { description } : {}),
    ...(listing.discontinued ? { discontinued: listing.discontinued } : {}),
    ...(source.score ? { score: source.score } : {}),
    ...(selected ? { selected: versionDetails(selected) } : {}),
  };
}

function prerelease(text: string): boolean {
  const version = parseVersion(text);
  return version !== undefined && isPrerelease(version);
}

function versionDetails(entry: RepositoryVersion): NonNullable<PackageDetails['selected']> {
  return {
    retracted: entry.retracted,
    version: entry.version,
    ...(entry.flutter ? { flutter: entry.flutter } : {}),
    ...(entry.published ? { published: entry.published } : {}),
    ...(entry.sdk ? { sdk: entry.sdk } : {}),
  };
}
